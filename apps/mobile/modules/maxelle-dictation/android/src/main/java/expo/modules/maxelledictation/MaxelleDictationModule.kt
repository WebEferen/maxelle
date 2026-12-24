package expo.modules.maxelledictation

import android.Manifest
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognitionSupport
import android.speech.RecognitionSupportCallback
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import androidx.annotation.RequiresApi
import expo.modules.interfaces.permissions.PermissionsStatus
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.Locale

private const val REFUSED = "Allow the microphone for Maxelle in the settings of your phone."

class MaxelleDictationModule : Module() {
  private var session: DictationSession? = null
  private val main = Handler(Looper.getMainLooper())

  private val context: Context?
    get() = appContext.reactContext

  private val available: Boolean
    get() = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
      context?.let { SpeechRecognizer.isOnDeviceRecognitionAvailable(it) } == true

  override fun definition() = ModuleDefinition {
    Name("MaxelleDictation")
    Events("onDictation")
    Constant("available") { available }

    AsyncFunction("allow") { _: String, promise: Promise ->
      val permissions = appContext.permissions
      if (permissions == null) {
        promise.resolve(REFUSED)
      } else {
        permissions.askForPermissions({ result ->
          val granted = result.values.all { it.status == PermissionsStatus.GRANTED }
          promise.resolve(if (granted) "" else REFUSED)
        }, Manifest.permission.RECORD_AUDIO)
      }
    }

    // A SpeechRecognizer may only be used on the main thread.
    AsyncFunction("start") { id: Int, language: String ->
      session?.cancel()
      val context = context
      val send = { event: Map<String, Any> -> sendEvent("onDictation", event + ("id" to id)) }
      if (context != null && available && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        session = DictationSession(context, language.ifEmpty { Locale.getDefault().toLanguageTag() }, send)
          .also { it.start() }
      } else {
        send(mapOf("type" to "end", "problem" to "This phone cannot turn speech into text on the device."))
      }
      Unit
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("stop") { ->
      session?.stop()
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("cancel") { ->
      session?.cancel()
      session = null
    }.runOnQueue(Queues.MAIN)

    OnActivityEntersBackground {
      main.post { session?.stop() }
    }

    OnDestroy {
      main.post { session?.cancel() }
    }
  }
}

/** One stretch of listening. The on-device recognizer stops at every pause, so it is started again. */
@RequiresApi(Build.VERSION_CODES.S)
private class DictationSession(
  private val context: Context,
  private val language: String,
  private val send: (Map<String, Any>) -> Unit
) : RecognitionListener {
  private val recognizer = SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
  private val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
    .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
    .putExtra(RecognizerIntent.EXTRA_LANGUAGE, language)
    .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
    .putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
  private var over = false
  private var stopping = false
  private var listening = false
  private var silences = 0
  private var partial = ""

  fun start() {
    recognizer.setRecognitionListener(this)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) check() else listen()
  }

  fun stop() {
    if (over || stopping) return
    stopping = true
    if (!listening) return end()
    recognizer.stopListening()
    // Some recognizers never answer a stop.
    Handler(Looper.getMainLooper()).postDelayed({ end() }, 3000)
  }

  fun cancel() {
    if (over) return
    over = true
    recognizer.cancel()
    recognizer.destroy()
  }

  private fun end(problem: String = "") {
    if (over) return
    // Words that never became final are still the person's words.
    if (partial.isNotEmpty()) words(partial, true)
    send(if (problem.isEmpty()) mapOf("type" to "end") else mapOf("type" to "end", "problem" to problem))
    cancel()
  }

  private fun words(text: String, final: Boolean) {
    partial = if (final) "" else text
    send(mapOf("type" to "words", "text" to text, "final" to final))
  }

  private fun listen() {
    if (over || stopping) return
    listening = true
    recognizer.startListening(intent)
  }

  @RequiresApi(Build.VERSION_CODES.TIRAMISU)
  private fun check() {
    recognizer.checkRecognitionSupport(intent, context.mainExecutor, object : RecognitionSupportCallback {
      override fun onSupportResult(support: RecognitionSupport) {
        if (over || stopping) return
        when {
          has(support.installedOnDeviceLanguages) -> listen()
          has(support.pendingOnDeviceLanguages) || has(support.supportedOnDeviceLanguages) -> {
            recognizer.triggerModelDownload(intent)
            end("Your phone is downloading this language. Try again in a few minutes.")
          }
          else -> end(unsupported())
        }
      }

      // Not every recognizer can tell. Listening then says what is wrong.
      override fun onError(error: Int) = listen()
    })
  }

  private fun has(tags: List<String>): Boolean {
    val wanted = Locale.forLanguageTag(language)
    return tags.map { Locale.forLanguageTag(it) }.any {
      it.language == wanted.language &&
        (it.country.isEmpty() || wanted.country.isEmpty() || it.country == wanted.country)
    }
  }

  private fun unsupported(): String {
    val name = Locale.forLanguageTag(language).getDisplayName(Locale.ENGLISH)
    return "This phone cannot turn $name speech into text on the device."
  }

  private fun first(results: Bundle?): String =
    results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()

  override fun onReadyForSpeech(params: Bundle?) {
    if (!over) send(mapOf("type" to "listening"))
  }

  override fun onRmsChanged(rmsdB: Float) {
    if (!over) send(mapOf("type" to "level", "level" to ((rmsdB + 2) / 12).coerceIn(0f, 1f).toDouble()))
  }

  override fun onPartialResults(partialResults: Bundle?) {
    val text = first(partialResults)
    if (!over && text.isNotEmpty()) words(text, false)
  }

  override fun onResults(results: Bundle?) {
    if (over) return
    val text = first(results).ifEmpty { partial }
    if (text.isNotEmpty()) {
      silences = 0
      words(text, true)
    }
    if (stopping) end() else listen()
  }

  override fun onError(error: Int) {
    if (over) return
    if (stopping) return end()
    val quiet = error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT
    if (quiet && ++silences < 3) {
      if (partial.isNotEmpty()) words(partial, true)
      return listen()
    }
    end(
      when {
        quiet -> ""
        error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> REFUSED
        // ERROR_LANGUAGE_NOT_SUPPORTED and ERROR_LANGUAGE_UNAVAILABLE.
        error == 12 || error == 13 -> unsupported()
        else -> "Dictation stopped. Try again."
      }
    )
  }

  override fun onBeginningOfSpeech() {}
  override fun onBufferReceived(buffer: ByteArray?) {}
  override fun onEndOfSpeech() {}
  override fun onEvent(eventType: Int, params: Bundle?) {}
}
