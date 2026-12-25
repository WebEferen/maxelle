package expo.modules.maxelleplaces

import android.location.Geocoder
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class MaxellePlacesModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("MaxellePlaces")

    // A typed address needs no location permission, which expo-location would ask for.
    AsyncFunction("find") { address: String ->
      val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      @Suppress("DEPRECATION")
      val found = Geocoder(context).getFromLocationName(address, 1)?.firstOrNull()
      found?.let {
        mapOf(
          "latitude" to it.latitude,
          "longitude" to it.longitude,
          "label" to (it.getAddressLine(0) ?: address)
        )
      }
    }
  }
}
