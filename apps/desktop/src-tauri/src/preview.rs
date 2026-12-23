//! The preview of a web page with its scripts running. The page is hostile: it gets its own
//! opaque origin and a policy that loads nothing. WebKit lets WebRTC and connections made ahead
//! past every policy, so those are switched off in the window first, and without that nothing is
//! served here.
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::http::Response;

pub const SCHEME: &str = "maxelle-preview";
static CLOSED: AtomicBool = AtomicBool::new(false);

pub fn respond() -> Response<Vec<u8>> {
    let response = Response::builder()
        .header("Content-Type", "text/html; charset=utf-8")
        .header(
            "Content-Security-Policy",
            include_str!("../preview/policy.txt").trim(),
        )
        .header("X-DNS-Prefetch-Control", "off")
        .header("Referrer-Policy", "no-referrer")
        .header("Cache-Control", "no-store");
    let response = if CLOSED.load(Ordering::Relaxed) {
        response.body(include_bytes!("../preview/shell.html").to_vec())
    } else {
        response.status(404).body(Vec::new())
    };
    response.unwrap_or_default()
}

/// Call once for the window that shows previews.
pub fn close_network(window: &tauri::WebviewWindow) {
    #[cfg(target_os = "macos")]
    let _ = window.with_webview(|webview| {
        // SAFETY: on macOS this is the WKWebView of the window, used on its own thread.
        let closed = unsafe {
            let view = &*webview.inner().cast::<objc2_web_kit::WKWebView>();
            webkit::close(&view.configuration().preferences())
        };
        CLOSED.store(closed, Ordering::Relaxed);
    });
    #[cfg(not(target_os = "macos"))]
    let _ = window;
}

#[cfg(target_os = "macos")]
#[path = "preview_webkit.rs"]
mod webkit;
