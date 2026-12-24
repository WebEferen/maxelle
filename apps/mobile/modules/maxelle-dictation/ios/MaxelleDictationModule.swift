import AVFoundation
import ExpoModulesCore
import Speech

public class MaxelleDictationModule: Module {
  @MainActor private var session: DictationSession?

  public func definition() -> ModuleDefinition {
    Name("MaxelleDictation")
    Events("onDictation")
    Constant("available") { true }

    AsyncFunction("allow") { (language: String, promise: Promise) in
      Task { @MainActor in
        promise.resolve(await DictationSession.allow(language))
      }
    }

    AsyncFunction("start") { (id: Int, language: String, promise: Promise) in
      Task { @MainActor in
        self.session?.cancel()
        let session = DictationSession { [weak self] event in
          self?.sendEvent("onDictation", event.merging(["id": id]) { first, _ in first })
        }
        self.session = session
        promise.resolve()
        await session.start(language)
      }
    }

    AsyncFunction("stop") { (promise: Promise) in
      Task { @MainActor in
        self.session?.stop()
        promise.resolve()
      }
    }

    AsyncFunction("cancel") { (promise: Promise) in
      Task { @MainActor in
        self.session?.cancel()
        self.session = nil
        promise.resolve()
      }
    }

    OnAppEntersBackground {
      Task { @MainActor in self.session?.stop() }
    }

    OnDestroy {
      Task { @MainActor in self.session?.cancel() }
    }
  }
}

/// One stretch of listening. Audio is only ever handed to recognition that runs on the device.
@MainActor
final class DictationSession {
  typealias Send = @Sendable ([String: Any]) -> Void

  private let send: Send
  private let engine = AVAudioEngine()
  private var observers: [NSObjectProtocol] = []
  private var previous: (AVAudioSession.Category, AVAudioSession.Mode, AVAudioSession.CategoryOptions)?
  private var finish: (() -> Void)?
  private var abandon: (() -> Void)?
  private var over = false
  private var stopping = false

  init(send: @escaping Send) {
    self.send = send
  }

  private static func requested(_ language: String) -> Locale {
    Locale(identifier: language.isEmpty ? Locale.preferredLanguages.first ?? "en-US" : language)
  }

  private static func name(_ locale: Locale) -> String {
    Locale(identifier: "en").localizedString(forIdentifier: locale.identifier) ?? locale.identifier
  }

  private static func unsupported(_ locale: Locale) -> String {
    "This phone cannot turn \(name(locale)) speech into text on the device."
  }

  static func allow(_ language: String) async -> String {
    if #unavailable(iOS 26.0) {
      let locale = requested(language)
      guard SFSpeechRecognizer(locale: locale)?.supportsOnDeviceRecognition == true else {
        return unsupported(locale)
      }
      let speech = await withCheckedContinuation { done in
        SFSpeechRecognizer.requestAuthorization { done.resume(returning: $0) }
      }
      if speech != .authorized {
        return "Allow speech recognition for Maxelle in the settings of your phone."
      }
    }
    let microphone = await withCheckedContinuation { done in
      AVAudioSession.sharedInstance().requestRecordPermission { done.resume(returning: $0) }
    }
    return microphone ? "" : "Allow the microphone for Maxelle in the settings of your phone."
  }

  func start(_ language: String) async {
    do {
      if #available(iOS 26.0, *) {
        try await analyze(Self.requested(language))
      } else {
        try recognize(Self.requested(language))
      }
    } catch {
      end(error.localizedDescription)
    }
  }

  /// Keeps what was heard: the last words still arrive before the end.
  func stop() {
    if over || stopping { return }
    stopping = true
    guard let finish else { return end() }
    silence()
    finish()
  }

  func cancel() {
    if over { return }
    over = true
    silence()
    abandon?()
  }

  private func end(_ problem: String = "") {
    if over { return }
    send(problem.isEmpty ? ["type": "end"] : ["type": "end", "problem": problem])
    cancel()
  }

  private func words(_ text: String, final: Bool) {
    if !over { send(["type": "words", "text": text, "final": final]) }
  }

  private func listen(_ feed: @escaping (AVAudioPCMBuffer) -> Void) throws {
    let audio = AVAudioSession.sharedInstance()
    previous = (audio.category, audio.mode, audio.categoryOptions)
    try audio.setCategory(.record, mode: .measurement, options: .duckOthers)
    try audio.setActive(true, options: .notifyOthersOnDeactivation)
    let input = engine.inputNode
    let format = input.outputFormat(forBus: 0)
    guard format.sampleRate > 0, format.channelCount > 0 else {
      throw Failure("The microphone is not available right now.")
    }
    let send = self.send
    input.installTap(onBus: 0, bufferSize: 4096, format: format) { buffer, _ in
      feed(buffer)
      send(["type": "level", "level": Self.level(buffer)])
    }
    engine.prepare()
    try engine.start()
    // A call, another app or a new headset takes the microphone away.
    let lost: [(Notification.Name, AnyObject?)] = [
      (AVAudioSession.interruptionNotification, nil), (.AVAudioEngineConfigurationChange, engine),
    ]
    for (name, sender) in lost {
      observers.append(
        NotificationCenter.default.addObserver(forName: name, object: sender, queue: .main) {
          [weak self] _ in
          Task { @MainActor in self?.stop() }
        })
    }
    send(["type": "listening"])
  }

  private func silence() {
    observers.forEach(NotificationCenter.default.removeObserver)
    observers = []
    guard let previous else { return }
    self.previous = nil
    engine.inputNode.removeTap(onBus: 0)
    engine.stop()
    let audio = AVAudioSession.sharedInstance()
    try? audio.setActive(false, options: .notifyOthersOnDeactivation)
    try? audio.setCategory(previous.0, mode: previous.1, options: previous.2)
  }

  private nonisolated static func level(_ buffer: AVAudioPCMBuffer) -> Double {
    guard let samples = buffer.floatChannelData?[0], buffer.frameLength > 0 else { return 0 }
    var sum: Float = 0
    for index in 0..<Int(buffer.frameLength) { sum += samples[index] * samples[index] }
    let decibels = 10 * log10(max(sum / Float(buffer.frameLength), 1e-7))
    return Double(min(1, max(0, (decibels + 50) / 40)))
  }

  @available(iOS 26.0, *)
  private func analyze(_ locale: Locale) async throws {
    guard let supported = await DictationTranscriber.supportedLocale(equivalentTo: locale) else {
      return end(Self.unsupported(locale))
    }
    let transcriber = DictationTranscriber(locale: supported, preset: .progressiveLongDictation)
    if await AssetInventory.status(forModules: [transcriber]) != .installed,
      let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber])
    {
      if over || stopping { return }
      send(["type": "downloading"])
      try await request.downloadAndInstall()
    }
    let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber])
    if over || stopping { return }
    guard let format else { return end(Self.unsupported(locale)) }

    let analyzer = SpeechAnalyzer(modules: [transcriber])
    let (stream, input) = AsyncStream<AnalyzerInput>.makeStream()
    let results = Task { @MainActor [weak self] in
      do {
        for try await result in transcriber.results {
          self?.words(String(result.text.characters), final: result.isFinal)
        }
      } catch {
        self?.end(error.localizedDescription)
      }
    }
    abandon = {
      input.finish()
      results.cancel()
      Task { await analyzer.cancelAndFinishNow() }
    }
    try await analyzer.start(inputSequence: stream)
    if over || stopping { return end() }
    finish = { [weak self] in
      input.finish()
      Task { @MainActor in
        try? await analyzer.finalizeAndFinishThroughEndOfInput()
        await results.value
        self?.end()
      }
    }
    let converter = Converter(to: format)
    try listen { buffer in
      if let converted = converter.convert(buffer) { input.yield(AnalyzerInput(buffer: converted)) }
    }
  }

  private func recognize(_ locale: Locale) throws {
    guard let recognizer = SFSpeechRecognizer(locale: locale),
      recognizer.supportsOnDeviceRecognition
    else { return end(Self.unsupported(locale)) }
    guard recognizer.isAvailable else { return end("Dictation is not available right now.") }
    let request = SFSpeechAudioBufferRecognitionRequest()
    request.requiresOnDeviceRecognition = true
    request.shouldReportPartialResults = true
    if #available(iOS 16.0, *) { request.addsPunctuation = true }

    // After a pause the recognizer may start its text over, so the sentence before is kept here.
    var paused = ""
    let task = recognizer.recognitionTask(with: request) { [weak self] result, error in
      let text = result?.bestTranscription.formattedString
      let final = result?.isFinal == true
      let pause = result?.speechRecognitionMetadata != nil
      let failure = error?.localizedDescription
      Task { @MainActor in
        guard let self, !self.over else { return }
        if let text, !text.isEmpty {
          if !paused.isEmpty, !text.hasPrefix(paused.prefix { $0 != " " }) {
            self.words(paused, final: true)
          }
          paused = pause ? text : ""
          self.words(text, final: final)
        }
        // Ending without a word said is an error to the recognizer, not to the person.
        if final || failure != nil { self.end(self.stopping ? "" : failure ?? "") }
      }
    }
    abandon = { task.cancel() }
    finish = { [weak self] in
      request.endAudio()
      Task { @MainActor in
        try? await Task.sleep(nanoseconds: 3_000_000_000)
        self?.end()
      }
    }
    try listen { request.append($0) }
  }
}

private struct Failure: LocalizedError {
  let errorDescription: String?
  init(_ text: String) { errorDescription = text }
}

/// Used from the audio thread only.
private final class Converter: @unchecked Sendable {
  private let format: AVAudioFormat
  private var converter: AVAudioConverter?

  init(to format: AVAudioFormat) {
    self.format = format
  }

  func convert(_ buffer: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
    if converter == nil {
      converter = AVAudioConverter(from: buffer.format, to: format)
      converter?.primeMethod = .none
    }
    let ratio = format.sampleRate / buffer.format.sampleRate
    let capacity = AVAudioFrameCount((Double(buffer.frameLength) * ratio).rounded(.up))
    guard let converter, let output = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity)
    else { return nil }
    var given = false
    var error: NSError?
    converter.convert(to: output, error: &error) { _, status in
      status.pointee = given ? .noDataNow : .haveData
      defer { given = true }
      return given ? nil : buffer
    }
    return error == nil && output.frameLength > 0 ? output : nil
  }
}
