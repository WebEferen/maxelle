//! Web pages inside the window of the app, drawn by the web view of the operating system.
//! The page gets no access to the app: it is not a Tauri window and has no way to call commands.
use crate::links::web_address;
use serde_json::{json, Value};
use std::cell::{Cell, RefCell};
use std::rc::Rc;
use std::sync::mpsc;
use std::time::Duration;
use tauri::{AppHandle, Manager};
use wry::dpi::{LogicalPosition, LogicalSize};
use wry::{
    BackgroundThrottlingPolicy, NewWindowResponse, PageLoadEvent, PermissionResponse, Rect,
    WebContext, WebView, WebViewBuilder,
};

/// Far enough to the side to be out of sight. A hidden page would slow down.
/// It stays below the title bar, which would push the page down and make clicks miss.
const ASIDE: (f64, f64) = (-20_000.0, 100.0);
/// Wide enough for the layout pages have on a computer.
const FIRST_SIZE: (f64, f64) = (1100.0, 760.0);
const MOST_TABS: usize = 12;
/// Never a tab, so no agent and no other part of the browser reaches it.
const PREVIEW: u32 = u32::MAX;
const NO_PAGE: &str = "No page is open yet. Open an address first.";

type Reply = Box<dyn FnOnce(Result<Value, String>) + Send>;

struct Tab {
    id: u32,
    view: WebView,
    /// How many documents arrived so far.
    pages: Rc<Cell<u32>>,
    loading: Rc<Cell<bool>>,
    title: Rc<RefCell<String>>,
}

#[derive(Default)]
struct Browser {
    tabs: Vec<Tab>,
    last: u32,
    /// The tab on the screen.
    shown: u32,
    /// The tab an agent works in, so that the person can look at another one meanwhile.
    agent: Option<u32>,
    area: Option<Area>,
    size: Option<(f64, f64)>,
    context: Option<WebContext>,
    /// The page of a project that runs on this computer, shown beside its chat.
    preview: Option<Tab>,
    preview_area: Option<Area>,
}

impl Browser {
    fn tab(&self, id: u32) -> Option<&Tab> {
        self.tabs.iter().find(|tab| tab.id == id)
    }

    fn worked(&self) -> Result<&Tab, String> {
        self.tab(self.agent.unwrap_or(self.shown))
            .ok_or_else(|| NO_PAGE.into())
    }

    /// Only the tab on the screen takes the place the window keeps for it.
    fn lay_out(&self) {
        let (width, height) = self.size.unwrap_or(FIRST_SIZE);
        for tab in &self.tabs {
            let bounds = match &self.area {
                Some(area) if tab.id == self.shown => rect(
                    area.x,
                    area.y + system::title_bar(&tab.view),
                    area.width,
                    area.height,
                ),
                _ => rect(ASIDE.0, ASIDE.1, width, height),
            };
            let _ = tab.view.set_bounds(bounds);
        }
        if let Some(tab) = &self.preview {
            let bounds = match &self.preview_area {
                Some(area) => rect(
                    area.x,
                    area.y + system::title_bar(&tab.view),
                    area.width,
                    area.height,
                ),
                None => rect(ASIDE.0, ASIDE.1, width, height),
            };
            let _ = tab.view.set_bounds(bounds);
        }
    }

    fn add(&mut self, app: &AppHandle, url: &str) -> Result<u32, String> {
        if self.tabs.len() >= MOST_TABS {
            return Err("Too many tabs are open. Close one first.".into());
        }
        let id = self.last + 1;
        let tab = self.make(app, url, id)?;
        self.last = id;
        self.tabs.push(tab);
        Ok(id)
    }

    /// The preview stays on this computer and opens no windows of its own.
    fn make(&mut self, app: &AppHandle, url: &str, id: u32) -> Result<Tab, String> {
        let window = app
            .get_webview_window("main")
            .ok_or("The window is closed.")?;
        if self.context.is_none() {
            let folder = app
                .path()
                .app_data_dir()
                .map_err(|_| "Cannot find app data.")?;
            self.context = Some(WebContext::new(Some(folder.join("web-view"))));
        }
        let context = self
            .context
            .as_mut()
            .ok_or("The page could not be shown.")?;
        let pages = Rc::new(Cell::new(0));
        let loading = Rc::new(Cell::new(true));
        let title = Rc::new(RefCell::new(String::new()));
        let (seen, busy, named) = (pages.clone(), loading.clone(), title.clone());
        let popups = app.clone();
        let size = self.size.unwrap_or(FIRST_SIZE);
        let builder = WebViewBuilder::new_with_web_context(context)
            .with_url(url)
            .with_bounds(rect(ASIDE.0, ASIDE.1, size.0, size.1))
            .with_background_throttling(BackgroundThrottlingPolicy::Disabled)
            .with_focused(false)
            .with_accept_first_mouse(true)
            .with_back_forward_navigation_gestures(true)
            .with_navigation_handler(move |url| {
                if id == PREVIEW {
                    previewed(&url)
                } else {
                    followed(&url)
                }
            })
            .with_permission_handler(|_| PermissionResponse::Deny)
            .with_download_started_handler(|_, _| false)
            .with_new_window_req_handler(move |url, _| {
                if id != PREVIEW && web_address(&url) {
                    let app = popups.clone();
                    let _ = popups.run_on_main_thread(move || {
                        BROWSER.with_borrow_mut(|browser| browser.follow(&app, id, &url));
                    });
                }
                NewWindowResponse::Deny
            })
            .with_document_title_changed_handler(move |title| *named.borrow_mut() = title)
            .with_on_page_load_handler(move |event, _| match event {
                PageLoadEvent::Started => {
                    seen.set(seen.get() + 1);
                    busy.set(true);
                }
                PageLoadEvent::Finished => busy.set(false),
            });
        let view = system::prepared(builder)
            .build_as_child(&window)
            .map_err(|_| "The page could not be shown.")?;
        system::created(&view);
        Ok(Tab {
            id,
            view,
            pages,
            loading,
            title,
        })
    }

    /// A page asked for a window of its own. It becomes a tab, for whoever was on that page.
    fn follow(&mut self, app: &AppHandle, from: u32, url: &str) {
        match self.add(app, url) {
            Ok(id) => {
                if self.agent == Some(from) {
                    self.agent = Some(id);
                }
                if self.shown == from {
                    self.shown = id;
                }
                self.lay_out();
            }
            Err(_) => {
                if let Some(tab) = self.tab(from) {
                    let _ = tab.view.load_url(url);
                }
            }
        }
    }

    fn load(&self, id: u32, url: &str) -> Result<(), String> {
        let tab = self.tab(id).ok_or(NO_PAGE)?;
        tab.loading.set(true);
        tab.view.load_url(url).map_err(|error| error.to_string())
    }

    /// An agent never takes away a page the person has open.
    fn agent_open(&mut self, app: &AppHandle, url: &str, fresh: bool) -> Result<(), String> {
        checked(url)?;
        match self.agent {
            Some(id) if !fresh => self.load(id, url),
            _ => {
                let id = self.add(app, url)?;
                self.agent = Some(id);
                self.shown = id;
                self.lay_out();
                Ok(())
            }
        }
    }

    fn close(&mut self, id: u32) {
        let Some(at) = self.tabs.iter().position(|tab| tab.id == id) else {
            return;
        };
        self.tabs.remove(at);
        let next = self.tabs.get(at).or(self.tabs.last()).map(|tab| tab.id);
        if self.shown == id {
            self.shown = next.unwrap_or(0);
        }
        if self.agent == Some(id) {
            self.agent = next;
        }
        self.lay_out();
    }

    fn state(&self) -> Value {
        let tabs: Vec<Value> = self
            .tabs
            .iter()
            .map(|tab| {
                let (loading, back, forward) =
                    system::progress(&tab.view).unwrap_or((tab.loading.get(), true, true));
                json!({
                    "id": tab.id,
                    "url": tab.view.url().unwrap_or_default(),
                    "title": tab.title.borrow().chars().take(200).collect::<String>(),
                    "loading": loading,
                    "back": back,
                    "forward": forward,
                    "pages": tab.pages.get(),
                })
            })
            .collect();
        json!({
            "tabs": tabs,
            "shown": self.shown,
            "agent": self.agent,
        })
    }
}

thread_local! {
    static BROWSER: RefCell<Browser> = RefCell::new(Browser::default());
}

fn rect(x: f64, y: f64, width: f64, height: f64) -> Rect {
    Rect {
        position: LogicalPosition::new(x, y).into(),
        size: LogicalSize::new(width, height).into(),
    }
}

fn followed(url: &str) -> bool {
    ["https:", "http:", "about:", "blob:", "data:"]
        .iter()
        .any(|scheme| url.starts_with(scheme))
}

/// An address of this computer, and not of the app itself or of a local model.
fn loopback(url: &str) -> bool {
    let Some(rest) = url
        .strip_prefix("http://")
        .or_else(|| url.strip_prefix("https://"))
    else {
        return false;
    };
    let host = rest.split(['/', '?', '#']).next().unwrap_or_default();
    let (name, port) = match host.strip_prefix("[::1]") {
        Some(rest) => ("[::1]", rest),
        None => host.split_at(host.find(':').unwrap_or(host.len())),
    };
    let port = match port.strip_prefix(':') {
        Some(number) => number.parse::<u16>().ok(),
        None => port.is_empty().then_some(80),
    };
    matches!(name, "localhost" | "127.0.0.1" | "[::1]")
        && port.is_some_and(|port| port != 47831 && port != 11434)
        && web_address(&url.replacen("[::1]", "localhost", 1))
}

fn previewed(url: &str) -> bool {
    loopback(url) || url.starts_with("about:") || url.starts_with("blob:")
}

fn checked(url: &str) -> Result<(), String> {
    if web_address(url) {
        Ok(())
    } else {
        Err("Only web addresses can be opened.".into())
    }
}

/// One request of the bundled service, which carries out the task of an agent.
pub fn serve(app: &AppHandle, request: Value, reply: Reply) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        BROWSER.with_borrow_mut(|browser| {
            let number = request["tab"].as_u64().unwrap_or_default() as u32;
            let done = match request["op"].as_str().unwrap_or_default() {
                "state" => Ok(browser.state()),
                "open" => {
                    let url = request["url"].as_str().unwrap_or_default();
                    let fresh = request["fresh"].as_bool().unwrap_or(false);
                    browser.agent_open(&handle, url, fresh).map(|()| json!({}))
                }
                "choose" if browser.tab(number).is_some() => {
                    browser.agent = Some(number);
                    browser.shown = number;
                    browser.lay_out();
                    Ok(json!({}))
                }
                "close" => {
                    browser.close(number);
                    Ok(json!({}))
                }
                "rest" => {
                    browser.agent = None;
                    Ok(json!({}))
                }
                // The answer to these comes later, from the page.
                op => match browser.worked() {
                    Ok(tab) => return system::act(&tab.view, op, &request, reply),
                    Err(error) => Err(error),
                },
            };
            reply(done);
        });
    });
}

#[derive(serde::Deserialize)]
pub struct Area {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

// Commands that are not async run on the main thread, where the web views live.
#[tauri::command]
pub fn web_view_state() -> Value {
    BROWSER.with_borrow(Browser::state)
}

/// Puts the page where the window keeps a place for it. Without a place it waits aside.
#[tauri::command]
pub fn web_view_place(area: Option<Area>) {
    BROWSER.with_borrow_mut(|browser| {
        browser.area = area.filter(|area| area.width >= 80.0 && area.height >= 80.0);
        if let Some(area) = &browser.area {
            browser.size = Some((area.width, area.height));
        }
        browser.lay_out();
    });
}

/// What the person does with the buttons around the page.
#[tauri::command]
pub fn web_view_do(app: AppHandle, action: String, tab: u32, url: String) -> Result<(), String> {
    BROWSER.with_borrow_mut(|browser| match action.as_str() {
        "back" => system::history(&browser.tab(tab).ok_or(NO_PAGE)?.view, -1),
        "forward" => system::history(&browser.tab(tab).ok_or(NO_PAGE)?.view, 1),
        "reload" => browser
            .tab(tab)
            .ok_or(NO_PAGE)?
            .view
            .reload()
            .map_err(|error| error.to_string()),
        "show" => {
            if browser.tab(tab).is_some() {
                browser.shown = tab;
                browser.lay_out();
            }
            Ok(())
        }
        "close" => {
            browser.close(tab);
            Ok(())
        }
        "close-all" => {
            browser.tabs.clear();
            browser.agent = None;
            Ok(())
        }
        "go" => {
            checked(&url)?;
            browser.load(tab, &url)
        }
        "new" => {
            checked(&url)?;
            browser.shown = browser.add(&app, &url)?;
            browser.lay_out();
            Ok(())
        }
        _ => Err("Unknown action.".into()),
    })
}

/// Shows a page of this computer at `area`, or keeps it aside without one.
#[tauri::command]
pub fn web_preview(
    app: AppHandle,
    action: String,
    url: String,
    area: Option<Area>,
) -> Result<Value, String> {
    BROWSER.with_borrow_mut(|browser| {
        if action == "close" {
            browser.preview = None;
            browser.preview_area = None;
            return Ok(Value::Null);
        }
        if !url.is_empty() && !loopback(&url) {
            return Err("The preview shows only pages on this computer.".into());
        }
        match (&browser.preview, url.is_empty()) {
            (None, false) => browser.preview = Some(browser.make(&app, &url, PREVIEW)?),
            (Some(tab), false) if action == "go" => {
                tab.view.load_url(&url).map_err(|error| error.to_string())?;
            }
            (Some(tab), _) if action == "reload" => {
                tab.view.reload().map_err(|error| error.to_string())?;
            }
            _ => {}
        }
        browser.preview_area = area.filter(|area| area.width >= 80.0 && area.height >= 80.0);
        browser.lay_out();
        Ok(json!({ "url": browser.preview.as_ref().and_then(|tab| tab.view.url().ok()) }))
    })
}

/// The tab on the screen as a small picture, for the bubble and while something covers the page.
#[tauri::command]
pub async fn web_view_picture(app: AppHandle, width: f64) -> Result<Value, String> {
    let (send, receive) = mpsc::sync_channel(1);
    app.run_on_main_thread(move || {
        let reply: Reply = Box::new(move |picture| {
            let _ = send.send(picture);
        });
        BROWSER.with_borrow(|browser| match browser.tab(browser.shown) {
            Some(tab) => system::picture(&tab.view, Some(width.clamp(120.0, 2000.0)), reply),
            None => reply(Err(NO_PAGE.into())),
        });
    })
    .map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        receive
            .recv_timeout(Duration::from_secs(5))
            .map_err(|_| "The page did not answer.".to_string())?
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Signs the person out everywhere in the built-in browser.
#[tauri::command]
pub fn web_view_forget(app: AppHandle) -> Result<(), String> {
    BROWSER.with_borrow_mut(|browser| {
        browser.tabs.clear();
        browser.preview = None;
        browser.agent = None;
        let id = browser.add(&app, "about:blank")?;
        let cleared = browser
            .tab(id)
            .ok_or(NO_PAGE)?
            .view
            .clear_all_browsing_data()
            .map_err(|_| "The website data could not be removed.".to_string());
        browser.close(id);
        cleared
    })
}

/// The views go before the window they are part of.
pub fn shut() {
    BROWSER.with_borrow_mut(|browser| {
        browser.tabs.clear();
        browser.preview = None;
    });
}

#[cfg(target_os = "macos")]
mod system {
    use super::{json, Reply, Value};
    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2::{msg_send, AnyThread, MainThreadMarker};
    use objc2_app_kit::{
        NSBitmapImageFileType, NSBitmapImageRep, NSEvent, NSEventModifierFlags, NSEventType,
        NSImage,
    };
    use objc2_foundation::{
        NSDataBase64EncodingOptions, NSDictionary, NSError, NSNumber, NSPoint, NSProcessInfo,
        NSString,
    };
    use objc2_web_kit::{WKContentWorld, WKSnapshotConfiguration, WKWebView};
    use std::cell::{Cell, OnceCell};
    use wry::{WebView, WebViewBuilder, WebViewExtMacOS};

    const UNREADABLE: &str = "The page could not be read.";

    thread_local! {
        /// Everything a script left in the world is gone once nobody holds it.
        static WORLD: OnceCell<Retained<WKContentWorld>> = const { OnceCell::new() };
    }

    /// Pages turn away a browser that does not name one they know, so this one says what it is
    /// built on, and its own name after that.
    pub fn prepared(builder: WebViewBuilder<'_>) -> WebViewBuilder<'_> {
        let system = NSProcessInfo::processInfo().operatingSystemVersion();
        let version = match system.majorVersion {
            ..=13 => "16.6",
            14 => "17.6",
            15 => "18.6",
            _ => "26.0",
        };
        builder.with_user_agent(format!(
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/{version} Safari/605.1.15 Maxelle/{}",
            env!("CARGO_PKG_VERSION")
        ))
    }

    pub fn created(view: &WebView) {
        let view = view.webview();
        unsafe {
            view.setWantsLayer(true);
            let layer: *mut AnyObject = msg_send![&*view, layer];
            if !layer.is_null() {
                let _: () = msg_send![layer, setCornerRadius: 12.0f64];
                let _: () = msg_send![layer, setMasksToBounds: true];
            }
        }
    }

    /// The window counts from its very top, the page of the app from below the title bar.
    pub fn title_bar(view: &WebView) -> f64 {
        let window = view.ns_window();
        let whole = window.contentView().map(|view| view.frame().size.height);
        let free = window.contentLayoutRect().size.height;
        whole.map_or(0.0, |whole| (whole - free).max(0.0))
    }

    pub fn progress(view: &WebView) -> Option<(bool, bool, bool)> {
        let view = view.webview();
        unsafe { Some((view.isLoading(), view.canGoBack(), view.canGoForward())) }
    }

    pub fn history(view: &WebView, step: i32) -> Result<(), String> {
        let view = view.webview();
        unsafe {
            if step < 0 {
                view.goBack();
            } else {
                view.goForward();
            }
        }
        Ok(())
    }

    pub fn act(tab: &WebView, op: &str, request: &Value, reply: Reply) {
        let view = tab.webview();
        match op {
            "eval" => evaluate(&view, request["js"].as_str().unwrap_or_default(), reply),
            "click" => {
                click(
                    &view,
                    request["x"].as_f64().unwrap_or(0.0),
                    request["y"].as_f64().unwrap_or(0.0),
                );
                reply(Ok(json!({})));
            }
            "key" => {
                press(&view, request);
                reply(Ok(json!({})));
            }
            "shot" => picture(tab, None, reply),
            _ => reply(Err("Unknown action.".into())),
        }
    }

    fn evaluate(view: &WKWebView, script: &str, reply: Reply) {
        let Some(main) = MainThreadMarker::new() else {
            return reply(Err(UNREADABLE.into()));
        };
        let reply = Cell::new(Some(reply));
        let done = RcBlock::new(move |value: *mut AnyObject, _error: *mut NSError| {
            let text = unsafe { value.as_ref() }
                .and_then(|value| value.downcast_ref::<NSString>())
                .map(|text| text.to_string());
            if let Some(reply) = reply.take() {
                reply(text.map(Value::String).ok_or_else(|| UNREADABLE.into()));
            }
        });
        let world = WORLD.with(|world| {
            world
                .get_or_init(|| unsafe {
                    WKContentWorld::worldWithName(&NSString::from_str("maxelle"), main)
                })
                .clone()
        });
        unsafe {
            view.callAsyncJavaScript_arguments_inFrame_inContentWorld_completionHandler(
                &NSString::from_str(script),
                None,
                None,
                &world,
                Some(&done),
            );
        }
    }

    fn now() -> f64 {
        NSProcessInfo::processInfo().systemUptime()
    }

    fn click(view: &WKWebView, x: f64, y: f64) {
        let Some(window) = view.window() else { return };
        let at = view.convertPoint_toView(NSPoint::new(x, y), None);
        let event = |kind, count, pressure| {
            NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
                kind,
                at,
                NSEventModifierFlags::empty(),
                now(),
                window.windowNumber(),
                None,
                0,
                count,
                pressure,
            )
        };
        if let Some(event) = event(NSEventType::MouseMoved, 0, 0.0) {
            view.mouseMoved(&event);
        }
        if let Some(event) = event(NSEventType::LeftMouseDown, 1, 1.0) {
            view.mouseDown(&event);
        }
        if let Some(event) = event(NSEventType::LeftMouseUp, 1, 0.0) {
            view.mouseUp(&event);
        }
    }

    fn press(view: &WKWebView, request: &Value) {
        let Some(window) = view.window() else { return };
        let key = request["key"].as_str().unwrap_or_default();
        let held = |name: &str| request["modifiers"][name].as_bool().unwrap_or(false);
        // Pages written for Windows and for Mac mean the same by these two.
        if key == "a" && (held("ctrl") || held("meta")) {
            unsafe {
                let _: () = msg_send![view, selectAll: std::ptr::null::<AnyObject>()];
            }
            return;
        }
        let (code, typed) = match key {
            "Enter" => (36, "\r"),
            "Escape" => (53, "\u{1b}"),
            "Tab" => (48, "\t"),
            "Backspace" => (51, "\u{7f}"),
            "Delete" => (117, "\u{f728}"),
            " " => (49, " "),
            "ArrowUp" => (126, "\u{f700}"),
            "ArrowDown" => (125, "\u{f701}"),
            "ArrowLeft" => (123, "\u{f702}"),
            "ArrowRight" => (124, "\u{f703}"),
            "Home" => (115, "\u{f729}"),
            "End" => (119, "\u{f72b}"),
            "PageUp" => (116, "\u{f72c}"),
            "PageDown" => (121, "\u{f72d}"),
            other => (0, other),
        };
        let mut flags = NSEventModifierFlags::empty();
        for (name, flag) in [
            ("alt", NSEventModifierFlags::Option),
            ("ctrl", NSEventModifierFlags::Control),
            ("meta", NSEventModifierFlags::Command),
            ("shift", NSEventModifierFlags::Shift),
        ] {
            if held(name) {
                flags |= flag;
            }
        }
        let typed = NSString::from_str(typed);
        for kind in [NSEventType::KeyDown, NSEventType::KeyUp] {
            let event = NSEvent::keyEventWithType_location_modifierFlags_timestamp_windowNumber_context_characters_charactersIgnoringModifiers_isARepeat_keyCode(
                kind,
                NSPoint::new(0.0, 0.0),
                flags,
                now(),
                window.windowNumber(),
                None,
                &typed,
                &typed,
                false,
                code,
            );
            if let Some(event) = event {
                if kind == NSEventType::KeyDown {
                    view.keyDown(&event);
                } else {
                    view.keyUp(&event);
                }
            }
        }
    }

    pub fn picture(tab: &WebView, width: Option<f64>, reply: Reply) {
        let Some(main) = MainThreadMarker::new() else {
            return reply(Err(UNREADABLE.into()));
        };
        let options = unsafe { WKSnapshotConfiguration::new(main) };
        if let Some(width) = width {
            unsafe { options.setSnapshotWidth(Some(&NSNumber::new_f64(width))) };
        }
        let reply = Cell::new(Some(reply));
        let done = RcBlock::new(move |image: *mut NSImage, _error: *mut NSError| {
            if let Some(reply) = reply.take() {
                reply(jpeg(unsafe { image.as_ref() }).ok_or_else(|| UNREADABLE.into()));
            }
        });
        unsafe {
            tab.webview()
                .takeSnapshotWithConfiguration_completionHandler(Some(&options), &done)
        };
    }

    fn jpeg(image: Option<&NSImage>) -> Option<Value> {
        let data = image?.TIFFRepresentation()?;
        let bitmap = NSBitmapImageRep::initWithData(NSBitmapImageRep::alloc(), &data)?;
        let quality = NSNumber::new_f32(0.6);
        let key = unsafe { objc2_app_kit::NSImageCompressionFactor };
        let options = NSDictionary::from_slices(&[key], &[&*quality as &AnyObject]);
        let data = unsafe {
            bitmap.representationUsingType_properties(NSBitmapImageFileType::JPEG, &options)
        }?;
        let text = data.base64EncodedStringWithOptions(NSDataBase64EncodingOptions::empty());
        Some(Value::String(text.to_string()))
    }
}

#[cfg(windows)]
mod system {
    use super::{json, Reply, Value};
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows_core::HSTRING;
    use wry::{WebView, WebViewBuilder, WebViewExtWindows};

    const UNREADABLE: &str = "The page could not be read.";

    pub fn prepared(builder: WebViewBuilder<'_>) -> WebViewBuilder<'_> {
        builder
    }

    pub fn created(view: &WebView) {
        // A dialog of the page would hold up the agent. Without them the answer is always no.
        unsafe {
            if let Ok(settings) = view.webview().Settings() {
                let _ = settings.SetAreDefaultScriptDialogsEnabled(false);
            }
        }
    }

    pub fn title_bar(_view: &WebView) -> f64 {
        0.0
    }

    pub fn progress(view: &WebView) -> Option<(bool, bool, bool)> {
        let _ = view;
        None
    }

    pub fn history(view: &WebView, step: i32) -> Result<(), String> {
        let view = view.webview();
        unsafe {
            if step < 0 {
                view.GoBack()
            } else {
                view.GoForward()
            }
        }
        .map_err(|error| error.to_string())
    }

    /// The page of an agent answers over the DevTools protocol, as in any Chromium browser.
    pub fn act(tab: &WebView, op: &str, request: &Value, reply: Reply) {
        if op == "cdp" {
            let method = request["method"].as_str().unwrap_or_default();
            ask(tab, method, &request["params"], reply);
        } else {
            reply(Err("Unknown action.".into()));
        }
    }

    pub fn picture(tab: &WebView, _width: Option<f64>, reply: Reply) {
        let options = json!({ "format": "jpeg", "quality": 50, "optimizeForSpeed": true });
        let take: Reply =
            Box::new(move |answer| reply(answer.map(|mut answer| answer["data"].take())));
        ask(tab, "Page.captureScreenshot", &options, take);
    }

    fn ask(tab: &WebView, method: &str, params: &Value, reply: Reply) {
        let done = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
            move |result: windows_core::Result<()>, answer: String| {
                reply(match result {
                    Ok(()) => serde_json::from_str(&answer).map_err(|_| UNREADABLE.into()),
                    Err(_) => Err(UNREADABLE.into()),
                });
                Ok(())
            },
        ));
        unsafe {
            let _ = tab.webview().CallDevToolsProtocolMethod(
                &HSTRING::from(method),
                &HSTRING::from(params.to_string()),
                &done,
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{followed, loopback, previewed};

    #[test]
    fn the_preview_stays_on_this_computer() {
        for url in [
            "http://localhost:5173",
            "http://127.0.0.1:8080/a?b=1",
            "https://[::1]:3000/",
            "http://localhost",
        ] {
            assert!(loopback(url), "{url}");
        }
        for url in [
            "https://example.com",
            "http://localhost.example.com",
            "http://localhost@example.com",
            "http://127.0.0.1.example.com:80",
            "http://localhost:47831/v1/code/state",
            "http://127.0.0.1:11434",
            "http://192.168.0.1",
            "tauri://localhost",
            "ipc://localhost/load_workspace",
            "file:///etc/passwd",
            "data:text/html,x",
        ] {
            assert!(!previewed(url), "{url}");
        }
    }

    #[test]
    fn a_page_cannot_lead_out_of_the_web() {
        for url in ["https://example.com", "about:blank", "blob:https://a/b"] {
            assert!(followed(url), "{url}");
        }
        for url in [
            "file:///etc/passwd",
            "tauri://localhost",
            "maxelle:x",
            "ipc://localhost",
        ] {
            assert!(!followed(url), "{url}");
        }
    }
}
