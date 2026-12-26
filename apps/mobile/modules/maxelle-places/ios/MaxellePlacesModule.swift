import CoreLocation
import ExpoModulesCore
import MapKit
import UserNotifications

struct PlaceAlarm: Record {
  @Field var id: String = ""
  @Field var kind: String = ""
  @Field var recordId: String = ""
  @Field var title: String = ""
  @Field var body: String = ""
  @Field var latitude: Double = 0
  @Field var longitude: Double = 0
  @Field var radius: Double = 200
  @Field var on: String = "arrive"
}

/// Widens once when there is nothing within the first radius, in meters.
private func search(
  _ query: String, around center: CLLocationCoordinate2D, radii: [CLLocationDistance],
  promise: Promise
) {
  let radius = radii[0]
  let request = MKLocalSearch.Request()
  request.naturalLanguageQuery = query
  request.region = MKCoordinateRegion(
    center: center, latitudinalMeters: radius * 2, longitudinalMeters: radius * 2)
  MKLocalSearch(request: request).start { response, error in
    if let error, (error as? MKError)?.code != .placemarkNotFound {
      promise.reject(error)
      return
    }
    // The region is only a hint to the search, which may answer with places far away.
    let here = CLLocation(latitude: center.latitude, longitude: center.longitude)
    let found = (response?.mapItems ?? [])
      .map { item -> (MKMapItem, CLLocationDistance) in
        let at = item.placemark.coordinate
        return (item, here.distance(from: CLLocation(latitude: at.latitude, longitude: at.longitude)))
      }
      .filter { $0.1 <= radius }
      .sorted { $0.1 < $1.1 }
    if found.isEmpty && radii.count > 1 {
      search(query, around: center, radii: Array(radii.dropFirst()), promise: promise)
    } else {
      promise.resolve(found.prefix(10).map { place($0.0) })
    }
  }
}

private func place(_ item: MKMapItem) -> [String: Any] {
  let mark = item.placemark
  let street = [mark.thoroughfare, mark.subThoroughfare].compactMap { $0 }.joined(separator: " ")
  let address = [street, mark.locality ?? ""].filter { !$0.isEmpty }.joined(separator: ", ")
  var result: [String: Any] = [
    "name": item.name ?? "",
    "address": address.isEmpty ? mark.title ?? "" : address,
    "latitude": mark.coordinate.latitude,
    "longitude": mark.coordinate.longitude,
  ]
  if let phone = item.phoneNumber { result["phone"] = phone }
  if let url = item.url { result["url"] = url.absoluteString }
  return result
}

/// Only these requests are touched here: timed reminders have other identifiers.
private let prefix = "place:"

public class MaxellePlacesModule: Module {
  public func definition() -> ModuleDefinition {
    Name("MaxellePlaces")

    AsyncFunction("nearby") {
      (query: String, latitude: Double, longitude: Double, promise: Promise) in
      search(
        query, around: CLLocationCoordinate2D(latitude: latitude, longitude: longitude),
        radii: [3_000, 15_000], promise: promise)
    }.runOnQueue(.main)

    AsyncFunction("pending") { (promise: Promise) in
      UNUserNotificationCenter.current().getPendingNotificationRequests { requests in
        promise.resolve(requests.map(\.identifier).filter { $0.hasPrefix(prefix) })
      }
    }

    // The system watches the region itself, so While Using is enough and the app stays closed.
    AsyncFunction("add") { (alarm: PlaceAlarm, promise: Promise) in
      let region = CLCircularRegion(
        center: CLLocationCoordinate2D(latitude: alarm.latitude, longitude: alarm.longitude),
        radius: alarm.radius, identifier: alarm.id)
      region.notifyOnEntry = alarm.on == "arrive"
      region.notifyOnExit = alarm.on == "leave"
      let content = UNMutableNotificationContent()
      content.title = alarm.title
      content.body = alarm.body
      content.sound = .default
      content.userInfo = ["kind": alarm.kind, "recordId": alarm.recordId]
      let request = UNNotificationRequest(
        identifier: alarm.id, content: content,
        trigger: UNLocationNotificationTrigger(region: region, repeats: false))
      UNUserNotificationCenter.current().add(request) { error in
        if let error {
          promise.reject(error)
        } else {
          promise.resolve()
        }
      }
    }

    AsyncFunction("cancel") { (ids: [String]) in
      let ours = ids.filter { $0.hasPrefix(prefix) }
      UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: ours)
      UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: ours)
    }
  }
}
