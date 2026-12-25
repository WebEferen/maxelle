import CoreLocation
import ExpoModulesCore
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

/// Only these requests are touched here: timed reminders have other identifiers.
private let prefix = "place:"

public class MaxellePlacesModule: Module {
  public func definition() -> ModuleDefinition {
    Name("MaxellePlaces")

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
