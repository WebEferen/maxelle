// Run by run.ts. A stand-in for the window of the app, in the WebKit of this Mac.
import Cocoa
import WebKit

struct Case: Decodable { let name: String, html: String, still: String }
struct Input: Decodable {
  let csp: String, policy: String, shell: String, close: Bool, cases: [Case]
}
let input = try! JSONDecoder().decode(
  Input.self, from: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])))

/// Every request for a file of the app, apart from the window itself.
var asked: [String] = []

final class Scheme: NSObject, WKURLSchemeHandler {
  func webView(_ view: WKWebView, start task: any WKURLSchemeTask) {
    let url = task.request.url!
    let preview = url.scheme == "maxelle-preview"
    if !preview && url.path != "/" { asked.append(url.path) }
    let headers = [
      "Content-Type": "text/html", "X-DNS-Prefetch-Control": "off",
      "Content-Security-Policy": preview ? input.policy : input.csp,
    ]
    task.didReceive(
      HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)!)
    task.didReceive(Data((preview ? input.shell : "<!doctype html><title>app</title>").utf8))
    task.didFinish()
  }
  func webView(_ view: WKWebView, stop task: any WKURLSchemeTask) {}
}

/// The same features, switched off the same way, as in src/preview_webkit.rs.
func close(_ preferences: WKPreferences) {
  let cls: AnyObject = WKPreferences.self
  let list = cls.perform(NSSelectorFromString("_features"))!.takeUnretainedValue() as! [NSObject]
  let wanted = [
    "PeerConnectionEnabled", "LinkPreconnect", "LinkPrefetchEnabled", "WebTransportEnabled",
  ]
  let set = NSSelectorFromString("_setEnabled:forFeature:")
  typealias Set = @convention(c) (AnyObject, Selector, Bool, AnyObject) -> Void
  let call = unsafeBitCast(preferences.method(for: set), to: Set.self)
  for feature in list where wanted.contains(feature.value(forKey: "key") as! String) {
    call(preferences, set, false, feature)
  }
}

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let configuration = WKWebViewConfiguration()
let scheme = Scheme()
configuration.setURLSchemeHandler(scheme, forURLScheme: "maxelle-preview")
configuration.setURLSchemeHandler(scheme, forURLScheme: "maxapp")
// As the app does it: a script for the main frame only, which holds what commands need.
configuration.userContentController.addUserScript(
  WKUserScript(
    source: "window.__TAURI_INTERNALS__ = {}; window.__TAURI__ = {}", injectionTime: .atDocumentStart,
    forMainFrameOnly: true))
let web = WKWebView(
  frame: NSRect(x: 0, y: 0, width: 800, height: 600), configuration: configuration)

let frame = """
  document.querySelector('iframe')?.remove();
  const f = document.createElement('iframe'), heard = [];
  // Frames inside the preview speak too, so every window is heard.
  window.hear && removeEventListener('message', window.hear);
  window.hear = (e) => e.data !== 'maxelle-preview-ready' && heard.push(e.data);
  addEventListener('message', window.hear);
  if (scripts) {
    f.sandbox = 'allow-scripts';
    addEventListener('message', function ready(e) {
      if (e.source !== f.contentWindow || e.data !== 'maxelle-preview-ready') return;
      removeEventListener('message', ready);
      f.contentWindow.postMessage(html, '*');
    });
    f.src = 'maxelle-preview://localhost/';
  } else { f.sandbox = ''; f.srcdoc = html; }
  document.body.append(f);
  await new Promise((done) => setTimeout(done, 1500));
  return JSON.stringify(heard);
  """

final class Window: NSObject, WKNavigationDelegate {
  var started = false
  func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
    if started { return }
    started = true
    Task { @MainActor in
      if input.close { close(view.configuration.preferences) }
      for scripts in [true, false] {
        for test in input.cases {
          asked = []
          let said =
            (try? await view.callAsyncJavaScript(
              frame, arguments: ["html": scripts ? test.html : test.still, "scripts": scripts],
              contentWorld: .page)) as? String ?? "the app is gone"
          let name = (scripts ? "scripts " : "still ") + test.name
          let line = try! JSONSerialization.data(withJSONObject: [
            "name": name, "said": view.url?.scheme == "maxapp" ? said : "the app moved",
            "app": asked,
          ])
          print(String(data: line, encoding: .utf8)!)
          fflush(stdout)
          _ = await Task.detached { readLine() }.value
        }
      }
      exit(0)
    }
  }
}
let window = Window()
web.navigationDelegate = window
web.load(URLRequest(url: URL(string: "maxapp://localhost/")!))
DispatchQueue.main.asyncAfter(deadline: .now() + 120) { exit(2) }
app.run()
