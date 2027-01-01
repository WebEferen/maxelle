use super::video::Video;
use super::{
    at_computer, base64, is_closed, is_maxelle, is_sum, say, FIELD_WAIT, MOVED, OWN_INPUT,
    PHONE_KEYS, SUM_WAIT,
};
use core_foundation::array::{CFArray, CFArrayRef};
use core_foundation::base::{CFType, CFTypeID, CFTypeRef, TCFType};
use core_foundation::boolean::CFBoolean;
use core_foundation::dictionary::{CFDictionary, CFDictionaryRef};
use core_foundation::number::CFNumber;
use core_foundation::runloop::{kCFRunLoopDefaultMode, CFRunLoop};
use core_foundation::string::{CFString, CFStringRef};
use core_graphics::event::{
    CGEvent, CGEventFlags, CGEventTapLocation, CGEventType, CGMouseButton, EventField,
    ScrollEventUnit,
};
use core_graphics::event_source::{CGEventSource, CGEventSourceStateID};
use core_graphics::geometry::CGPoint;
use core_graphics::window::{
    copy_window_info, kCGNullWindowID, kCGWindowListExcludeDesktopElements,
    kCGWindowListOptionOnScreenOnly,
};
use objc2_app_kit::{NSRunningApplication, NSWorkspace};
use objc2_foundation::NSString;
use serde_json::{json, Value};
use std::ffi::c_void;
use std::process::Command;
use std::time::{Duration, Instant};

type AxRef = CFTypeRef;
type AxError = i32;

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn AXIsProcessTrusted() -> bool;
    fn AXUIElementCreateApplication(pid: i32) -> AxRef;
    fn AXUIElementCopyMultipleAttributeValues(
        element: AxRef,
        attributes: CFArrayRef,
        options: u32,
        values: *mut CFArrayRef,
    ) -> AxError;
    fn AXUIElementCopyAttributeValue(
        element: AxRef,
        attribute: CFStringRef,
        value: *mut CFTypeRef,
    ) -> AxError;
    fn AXUIElementSetAttributeValue(
        element: AxRef,
        attribute: CFStringRef,
        value: CFTypeRef,
    ) -> AxError;
    fn AXUIElementPerformAction(element: AxRef, action: CFStringRef) -> AxError;
    fn AXUIElementSetMessagingTimeout(element: AxRef, seconds: f32) -> AxError;
    fn AXValueGetValue(value: CFTypeRef, kind: u32, out: *mut c_void) -> bool;
    fn AXUIElementGetTypeID() -> CFTypeID;
    fn AXValueGetTypeID() -> CFTypeID;
    fn CGPreflightScreenCaptureAccess() -> bool;
    fn CGEventSourceKeyState(state: i32, key: u16) -> bool;
    fn CGEventSourceSecondsSinceLastEventType(state: i32, kind: u32) -> f64;
    fn AXUIElementCreateSystemWide() -> AxRef;
    fn AXUIElementCopyElementAtPosition(
        element: AxRef,
        x: f32,
        y: f32,
        found: *mut AxRef,
    ) -> AxError;
    fn AXUIElementGetPid(element: AxRef, pid: *mut i32) -> AxError;
    fn CGMainDisplayID() -> u32;
    fn CGSessionCopyCurrentDictionary() -> CFDictionaryRef;
    fn CGDisplayBounds(display: u32) -> core_graphics::geometry::CGRect;
}

const MAX_ELEMENTS: usize = 420;
const MAX_VISITS: usize = 4000;
const LOOK_BUDGET: Duration = Duration::from_millis(1800);
const ESCAPE: u16 = 53;
const ATTRIBUTES: &[&str] = &[
    "AXRole",
    "AXSubrole",
    "AXTitle",
    "AXDescription",
    "AXValue",
    "AXPlaceholderValue",
    "AXHelp",
    "AXEnabled",
    "AXFocused",
    "AXPosition",
    "AXSize",
    "AXVisibleChildren",
    "AXChildren",
];

struct Element {
    ax: CFType,
    role: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}
pub struct Host {
    elements: Vec<Element>,
    pid: i32,
    scale: f64,
    escape_down: bool,
    quiet_until: Instant,
    phone: Option<Phone>,
    video: Option<Video>,
    looked: Instant,
}
/// While a phone of the person is in control.
struct Phone {
    posted: Instant,
    reported: Instant,
    pointer: CGPoint,
    held: Option<CGPoint>,
    /// Maxelle stepped aside, because its own windows cannot be used from there.
    hidden: Option<i32>,
}

fn text(value: &CFType) -> Option<String> {
    if let Some(string) = value.downcast::<CFString>() {
        return Some(string.to_string());
    }
    if let Some(number) = value.downcast::<CFNumber>() {
        return number.to_f64().map(|n| n.to_string());
    }
    value
        .downcast::<CFBoolean>()
        .map(|on| bool::from(on).to_string())
}
fn lines(value: &str) -> String {
    let kept: Vec<_> = value.lines().map(str::trim_end).collect();
    kept.join("\n").chars().take(3000).collect()
}
fn clean(value: &str, most: usize) -> String {
    let joined = value.split_whitespace().collect::<Vec<_>>().join(" ");
    if joined.chars().count() > most {
        joined.chars().take(most - 1).chain(['…']).collect()
    } else {
        joined
    }
}
fn attribute(element: &CFType, name: &str) -> Option<CFType> {
    let mut value: CFTypeRef = std::ptr::null();
    let name = CFString::new(name);
    let code = unsafe {
        AXUIElementCopyAttributeValue(
            element.as_CFTypeRef(),
            name.as_concrete_TypeRef(),
            &mut value,
        )
    };
    (code == 0 && !value.is_null()).then(|| unsafe { CFType::wrap_under_create_rule(value) })
}
fn set(element: &CFType, name: &str, value: &CFType) -> bool {
    let name = CFString::new(name);
    unsafe {
        AXUIElementSetAttributeValue(
            element.as_CFTypeRef(),
            name.as_concrete_TypeRef(),
            value.as_CFTypeRef(),
        ) == 0
    }
}
fn perform(element: &CFType, action: &str) -> bool {
    let action = CFString::new(action);
    unsafe { AXUIElementPerformAction(element.as_CFTypeRef(), action.as_concrete_TypeRef()) == 0 }
}
fn children(value: &CFType) -> Vec<CFType> {
    value
        .downcast::<CFArray>()
        .map(|list| {
            list.iter()
                .map(|item| unsafe { CFType::wrap_under_get_rule(*item) })
                .filter(|item| item.type_of() == unsafe { AXUIElementGetTypeID() })
                .collect()
        })
        .unwrap_or_default()
}
fn application(pid: i32) -> CFType {
    unsafe {
        let app = AXUIElementCreateApplication(pid);
        AXUIElementSetMessagingTimeout(app, 1.0);
        CFType::wrap_under_create_rule(app)
    }
}
struct App {
    pid: i32,
    name: String,
    id: String,
}
fn describe(app: &NSRunningApplication) -> App {
    App {
        pid: app.processIdentifier(),
        name: app
            .localizedName()
            .map(|n| n.to_string())
            .unwrap_or_default(),
        id: app
            .bundleIdentifier()
            .map(|n| n.to_string())
            .unwrap_or_default(),
    }
}
fn front() -> Option<App> {
    NSWorkspace::sharedWorkspace()
        .frontmostApplication()
        .map(|app| describe(&app))
}
/// The identifier of an app that is not running, found without starting it.
fn installed(name: &str) -> Option<String> {
    #[allow(deprecated)]
    let path = NSWorkspace::sharedWorkspace().fullPathForApplication(&NSString::from_str(name))?;
    let output = Command::new("/usr/bin/plutil")
        .args(["-extract", "CFBundleIdentifier", "raw", "-o", "-"])
        .arg(format!("{path}/Contents/Info.plist"))
        .output()
        .ok()
        .filter(|output| output.status.success())?;
    Some(String::from_utf8(output.stdout).ok()?.trim().to_string())
}
fn source() -> Result<CGEventSource, String> {
    CGEventSource::new(CGEventSourceStateID::HIDSystemState)
        .map_err(|_| "Cannot create input events.".into())
}
fn nap(ms: u64) {
    std::thread::sleep(Duration::from_millis(ms));
}
/// Lets AppKit notice which app came to the front.
fn pump(ms: u64) {
    CFRunLoop::run_in_mode(
        unsafe { kCFRunLoopDefaultMode },
        Duration::from_millis(ms),
        false,
    );
}

fn role_name(role: &str, subrole: &str) -> Option<&'static str> {
    if subrole == "AXSecureTextField" {
        return Some("password");
    }
    if subrole == "AXSwitch" || subrole == "AXToggle" {
        return Some("switch");
    }
    Some(match role {
        "AXButton" | "AXMenuButton" | "AXDisclosureTriangle" => "button",
        "AXPopUpButton" => "popup",
        "AXCheckBox" => "checkbox",
        "AXRadioButton" => "radio",
        "AXTextField" | "AXTextArea" | "AXSearchField" => "textbox",
        "AXComboBox" => "combobox",
        "AXLink" => "link",
        "AXMenuItem" | "AXMenuBarItem" => "menuitem",
        "AXSlider" => "slider",
        "AXIncrementor" => "stepper",
        "AXRow" | "AXCell" => "row",
        "AXTabGroup" => return None,
        _ => return None,
    })
}

impl Host {
    pub fn new() -> Self {
        Self {
            elements: Vec::new(),
            pid: 0,
            scale: 1.0,
            escape_down: false,
            quiet_until: Instant::now(),
            phone: None,
            video: None,
            looked: Instant::now(),
        }
    }
    pub fn tick(&mut self) {
        pump(1);
    }
    /// Why the video of the screen ended by itself, once.
    pub fn film_ended(&mut self) -> Option<&'static str> {
        let video = self.video.as_ref()?;
        let mut why = (!video.tick()).then_some("The picture of the screen stopped.");
        if why.is_none() && self.looked.elapsed() > Duration::from_secs(1) {
            self.looked = Instant::now();
            why = locked().then_some("This computer is locked.");
        }
        if why.is_some() {
            self.video = None;
        }
        why
    }

    /// True once when the person presses Escape anywhere.
    pub fn escaped(&mut self) -> bool {
        let down = unsafe { CGEventSourceKeyState(1, ESCAPE) } && Instant::now() > self.quiet_until;
        let pressed = down && !self.escape_down;
        self.escape_down = down;
        pressed
    }

    /// True when the person at the computer pressed something or moved the pointer while a phone
    /// is in control.
    pub fn touched(&mut self) -> bool {
        let Some(phone) = &mut self.phone else {
            return false;
        };
        if phone.posted.elapsed() < OWN_INPUT {
            return false;
        }
        let since = phone.posted.elapsed().min(phone.reported.elapsed());
        let since = since.saturating_sub(OWN_INPUT / 2);
        // Both buttons going down, a key, a modifier and the wheel.
        let pressed = [1, 3, 10, 12, 22].iter().any(|kind| {
            let ago = unsafe { CGEventSourceSecondsSinceLastEventType(1, *kind) };
            ago >= 0.0 && ago < since.as_secs_f64()
        });
        let moved = pointer()
            .is_some_and(|at| (at.x - phone.pointer.x).hypot(at.y - phone.pointer.y) > MOVED);
        if !pressed && !moved {
            return false;
        }
        phone.reported = Instant::now();
        if let Some(at) = pointer() {
            phone.pointer = at;
        }
        true
    }

    pub fn handle(&mut self, request: &Value) -> Result<Value, String> {
        if request["op"] == "film" {
            return self.film(request["width"].as_f64().unwrap_or(960.0));
        }
        match request["op"].as_str() {
            Some("video_start") => {
                self.video = None;
                self.may_film()?;
                if !Video::available() {
                    return Err("video:none".into());
                }
                let width = request["width"].as_f64().unwrap_or(1280.0);
                self.video = Some(Video::start(width, say)?);
                return Ok(Value::Null);
            }
            Some("video_seen") => {
                if let Some(video) = &self.video {
                    video.seen(request["n"].as_u64().unwrap_or(0));
                }
                return Ok(Value::Null);
            }
            Some("video_renew") => {
                if let Some(video) = &self.video {
                    video.renew();
                }
                return Ok(Value::Null);
            }
            Some("video_stop") => {
                self.video = None;
                return Ok(Value::Null);
            }
            _ => {}
        }
        if !unsafe { AXIsProcessTrusted() } {
            return Err("permission:accessibility".into());
        }
        let reference = request["ref"].as_u64().unwrap_or(0) as usize;
        match request["op"].as_str().unwrap_or("") {
            "look" => self.look(),
            "apps" => Ok(self.apps()),
            "open" => self.open(request["name"].as_str().unwrap_or("")),
            "press" => self.press(reference, request["double"] == true),
            "point" => {
                self.guard()?;
                let at = CGPoint::new(
                    request["x"].as_f64().ok_or("Missing x.")? * self.scale,
                    request["y"].as_f64().ok_or("Missing y.")? * self.scale,
                );
                self.click(at, request["double"] == true)?;
                Ok(Value::Null)
            }
            "type" => self.type_text(
                reference,
                request["text"].as_str().unwrap_or(""),
                request["add"] == true,
            ),
            "key" => self.key(request["key"].as_str().unwrap_or("")),
            "scroll" => self.scroll(reference, request["screens"].as_f64().unwrap_or(1.0)),
            "resume" => self.resume(),
            "screenshot" => self.screenshot(),
            "save_screenshot" => self.save_screenshot(request["path"].as_str().unwrap_or_default()),
            "phone_start" => {
                if locked() {
                    return Err("This computer is locked.".into());
                }
                pump(1);
                let hidden = front().filter(|app| is_maxelle(&app.id)).and_then(|app| {
                    NSRunningApplication::runningApplicationWithProcessIdentifier(app.pid)?
                        .hide()
                        .then_some(app.pid)
                });
                self.phone = Some(Phone {
                    hidden,
                    posted: Instant::now(),
                    reported: Instant::now(),
                    pointer: pointer().ok_or("Cannot move the pointer.")?,
                    held: None,
                });
                Ok(Value::Null)
            }
            "phone_stop" => {
                if let Some(pid) = self.phone.take().and_then(|phone| phone.hidden) {
                    NSRunningApplication::runningApplicationWithProcessIdentifier(pid)
                        .map(|app| app.unhide());
                }
                Ok(Value::Null)
            }
            "phone_at" => Ok(self
                .reached(screen_point(request)?)?
                .map_or(Value::Null, |reached| reached.told())),
            "phone_focused" => Ok(self.focused()?.told()),
            "phone_input" => self.phone_input(&request["input"]),
            _ => Err("Unknown operation.".into()),
        }
    }

    fn element(&self, reference: usize) -> Result<&Element, String> {
        reference
            .checked_sub(1)
            .and_then(|index| self.elements.get(index))
            .ok_or_else(|| format!("There is no element {reference}. Look again."))
    }

    /// Input goes to whatever is in front, so it must still be the app the model saw.
    fn guard(&self) -> Result<(), String> {
        pump(1);
        let app = front().ok_or("No app is in front.")?;
        if is_closed(&app.id) {
            return Err(format!("{} is off limits for agents.", app.name));
        }
        if app.pid != self.pid {
            return Err(format!("{} came to the front. Look again.", app.name));
        }
        Ok(())
    }

    fn apps(&self) -> Value {
        let running = NSWorkspace::sharedWorkspace().runningApplications();
        let names: Vec<_> = running
            .iter()
            .filter(|app| app.activationPolicy().0 == 0)
            .map(|app| describe(&app))
            .filter(|app| !is_closed(&app.id))
            .map(|app| app.name)
            .collect();
        json!(names)
    }

    fn open(&mut self, name: &str) -> Result<Value, String> {
        let name = name.trim();
        if name.is_empty() || name.starts_with('-') || name.contains(['/', '\\', '\0']) {
            return Err("Give the name of an app.".into());
        }
        let running = NSWorkspace::sharedWorkspace().runningApplications();
        let known = running.iter().find(|app| {
            app.localizedName()
                .is_some_and(|n| n.to_string().eq_ignore_ascii_case(name))
        });
        let id = match &known {
            Some(app) => describe(app).id,
            None => installed(name).ok_or_else(|| format!("There is no app called {name}."))?,
        };
        if id.is_empty() || is_closed(&id) {
            return Err(format!("{name} is off limits for agents."));
        }
        let status = Command::new("/usr/bin/open")
            .args(["-b", &id])
            .stderr(std::process::Stdio::null())
            .status()
            .map_err(|_| "Could not open the app.")?;
        if !status.success() {
            return Err(format!("There is no app called {name}."));
        }
        let end = Instant::now() + Duration::from_secs(6);
        while Instant::now() < end {
            pump(60);
            let Some(app) = front() else { continue };
            let same = app.id.eq_ignore_ascii_case(&id);
            if same {
                self.pid = app.pid;
                self.elements.clear();
            }
            if same && attribute(&application(app.pid), "AXFocusedWindow").is_some() {
                break;
            }
        }
        Ok(Value::Null)
    }

    /// Brings back the app the model was working in.
    fn resume(&mut self) -> Result<Value, String> {
        let app = NSRunningApplication::runningApplicationWithProcessIdentifier(self.pid)
            .map(|app| describe(&app))
            .filter(|app| !app.id.is_empty() && !is_closed(&app.id))
            .ok_or("There is no app to go back to.")?;
        let _ = Command::new("/usr/bin/open").args(["-b", &app.id]).status();
        let end = Instant::now() + Duration::from_secs(3);
        while Instant::now() < end && front().is_none_or(|now| now.pid != self.pid) {
            pump(50);
        }
        Ok(Value::Null)
    }

    fn look(&mut self) -> Result<Value, String> {
        pump(5);
        let app = front().ok_or("No app is in front.")?;
        self.elements.clear();
        self.pid = app.pid;
        if is_closed(&app.id) {
            self.pid = 0;
            return Ok(json!({ "app": app.name, "closed": true, "items": [] }));
        }
        let root = application(app.pid);
        // Electron apps build their tree only when asked.
        set(
            &root,
            "AXManualAccessibility",
            &CFBoolean::true_value().as_CFType(),
        );
        let window =
            attribute(&root, "AXFocusedWindow").or_else(|| attribute(&root, "AXMainWindow"));
        let title = window
            .as_ref()
            .and_then(|w| attribute(w, "AXTitle"))
            .and_then(|t| text(&t))
            .unwrap_or_default();
        let bounds = unsafe { CGDisplayBounds(CGMainDisplayID()) };
        let names = CFArray::from_CFTypes(
            &ATTRIBUTES
                .iter()
                .map(|name| CFString::new(name))
                .collect::<Vec<_>>(),
        );
        let mut items: Vec<Value> = Vec::new();
        let mut stack: Vec<(CFType, bool, bool)> = Vec::new();
        if let Some(bar) = attribute(&root, "AXMenuBar") {
            stack.push((bar, true, false));
        }
        if let Some(window) = window {
            stack.push((window, false, false));
        }
        let begun = Instant::now();
        let mut visits = 0;
        let mut cut = false;
        while let Some((ax, in_menu, in_row)) = stack.pop() {
            visits += 1;
            if visits > MAX_VISITS || items.len() >= MAX_ELEMENTS || begun.elapsed() > LOOK_BUDGET {
                cut = true;
                break;
            }
            let mut raw: CFArrayRef = std::ptr::null();
            let code = unsafe {
                AXUIElementCopyMultipleAttributeValues(
                    ax.as_CFTypeRef(),
                    names.as_concrete_TypeRef(),
                    0,
                    &mut raw,
                )
            };
            if code != 0 || raw.is_null() {
                continue;
            }
            let values: Vec<CFType> = unsafe { CFArray::<CFType>::wrap_under_create_rule(raw) }
                .iter()
                .map(|value| value.clone())
                .collect();
            let get = |name: &str| {
                ATTRIBUTES
                    .iter()
                    .position(|entry| *entry == name)
                    .and_then(|index| values.get(index))
            };
            let string = |name: &str| get(name).and_then(text).unwrap_or_default();
            let pair = |name: &str, kind: u32| {
                let mut out = [0f64; 2];
                let value = get(name)?;
                (value.type_of() == unsafe { AXValueGetTypeID() }
                    && unsafe {
                        AXValueGetValue(value.as_CFTypeRef(), kind, out.as_mut_ptr().cast())
                    })
                .then_some(out)
            };
            let role = string("AXRole");
            let subrole = string("AXSubrole");
            let position = pair("AXPosition", 1);
            let size = pair("AXSize", 2);
            let [x, y] = position.unwrap_or_default();
            let [width, height] = size.unwrap_or_default();
            let on_screen = position.is_some()
                && width > 0.0
                && height > 0.0
                && x + width > bounds.origin.x - 4000.0
                && y + height > 0.0;
            // Closed menus report every item without a place on the screen.
            if in_menu && role == "AXMenu" && !on_screen {
                continue;
            }
            let name = [string("AXTitle"), string("AXDescription")]
                .into_iter()
                .find(|value| !value.trim().is_empty())
                .or_else(|| Some(string("AXPlaceholderValue")).filter(|v| !v.is_empty()))
                .or_else(|| Some(string("AXHelp")).filter(|v| !v.is_empty()))
                .unwrap_or_default();
            let secret = subrole == "AXSecureTextField";
            let value = if secret {
                String::new()
            } else {
                string("AXValue")
            };
            let below: Vec<CFType> = {
                let visible = get("AXVisibleChildren").map(children).unwrap_or_default();
                if visible.is_empty() {
                    get("AXChildren").map(children).unwrap_or_default()
                } else {
                    visible
                }
            };
            if on_screen {
                match role_name(&role, &subrole) {
                    // The row already carries the words of its cells.
                    Some("row") if in_row => {}
                    Some(kind) => {
                        let name = if name.trim().is_empty() && (kind == "row" || kind == "button")
                        {
                            inner_text(&below, 3)
                        } else {
                            name
                        };
                        self.elements.push(Element {
                            ax: ax.clone(),
                            role: kind.into(),
                            x,
                            y,
                            width,
                            height,
                        });
                        items.push(json!({
                            "ref": self.elements.len(),
                            "role": kind,
                            "name": clean(&name, 120),
                            "value": if kind == "textbox" { lines(&value) } else { clean(&value, 80) },
                            "off": string("AXEnabled") == "false",
                            "focused": string("AXFocused") == "true",
                        }));
                    }
                    None if in_row => {}
                    None if role == "AXStaticText" || role == "AXHeading" => {
                        let words = if value.trim().is_empty() {
                            &name
                        } else {
                            &value
                        };
                        let words = clean(words, 600);
                        if !words.is_empty() {
                            items.push(json!({ "text": words }));
                        }
                    }
                    None => {}
                }
            }
            for child in below.into_iter().rev() {
                stack.push((child, in_menu, in_row || role == "AXRow"));
            }
        }
        Ok(json!({
            "app": app.name, "window": clean(&title, 160), "items": items, "cut": cut,
        }))
    }

    fn click(&mut self, at: CGPoint, double: bool) -> Result<(), String> {
        let mouse = |kind| {
            CGEvent::new_mouse_event(source()?, kind, at, CGMouseButton::Left)
                .map_err(|_| "Cannot move the pointer.".to_string())
        };
        mouse(CGEventType::MouseMoved)?.post(CGEventTapLocation::HID);
        nap(12);
        for count in 1..=if double { 2 } else { 1 } {
            for kind in [CGEventType::LeftMouseDown, CGEventType::LeftMouseUp] {
                let event = mouse(kind)?;
                event.set_integer_value_field(EventField::MOUSE_EVENT_CLICK_STATE, count);
                event.post(CGEventTapLocation::HID);
                nap(12);
            }
        }
        Ok(())
    }

    fn press(&mut self, reference: usize, double: bool) -> Result<Value, String> {
        self.guard()?;
        let element = self.element(reference)?;
        // Works without moving the pointer, and also for things outside the window.
        let native = matches!(
            element.role.as_str(),
            "button" | "popup" | "checkbox" | "radio" | "switch" | "link" | "menuitem"
        );
        if native && !double && perform(&element.ax, "AXPress") {
            return Ok(Value::Null);
        }
        let _ = perform(&element.ax, "AXScrollToVisible");
        let at = CGPoint::new(
            element.x + element.width / 2.0,
            element.y + element.height / 2.0,
        );
        self.click(at, double)?;
        Ok(Value::Null)
    }

    /// Waits for a place to type, because a new window takes a moment to appear and letters
    /// sent before that are lost. Returns the subrole of the field.
    fn focused_field(&self, wait: Duration) -> Result<String, String> {
        let app = application(self.pid);
        let end = Instant::now() + wait;
        loop {
            if let Some(focused) = attribute(&app, "AXFocusedUIElement") {
                let read = |name| attribute(&focused, name).and_then(|value| text(&value));
                let role = read("AXRole").unwrap_or_default();
                // Editors that draw themselves report only a group or a web area.
                if matches!(
                    role.as_str(),
                    "AXTextArea" | "AXTextField" | "AXComboBox" | "AXWebArea" | "AXGroup"
                ) {
                    return Ok(read("AXSubrole").unwrap_or_default());
                }
            }
            if Instant::now() > end {
                return Err("No text field is active. Click one first.".into());
            }
            nap(40);
        }
    }

    fn type_text(&mut self, reference: usize, value: &str, add: bool) -> Result<Value, String> {
        self.guard()?;
        if reference > 0 {
            let element = self.element(reference)?;
            if element.role == "password" {
                return Err("Only the person fills in this field. Use hand_over.".into());
            }
            let at = CGPoint::new(
                element.x + element.width / 2.0,
                element.y + element.height / 2.0,
            );
            if !set(
                &element.ax,
                "AXFocused",
                &CFBoolean::true_value().as_CFType(),
            ) {
                self.click(at, false)?;
            }
            nap(30);
            self.chord(if add { "cmd+down" } else { "cmd+a" })?;
            nap(20);
        }
        let sum = reference == 0 && is_sum(value);
        let field = self.focused_field(if sum { SUM_WAIT } else { FIELD_WAIT });
        if sum && field.is_err() {
            for letter in value.chars().filter(|c| *c != ' ') {
                write(&[letter])?;
            }
            return Ok(Value::Null);
        }
        if field? == "AXSecureTextField" {
            return Err("Only the person fills in this field. Use hand_over.".into());
        }
        if value.is_empty() {
            self.chord("backspace")?;
        }
        for line in value.split_inclusive('\n') {
            let (words, enter) = match line.strip_suffix('\n') {
                Some(words) => (words, true),
                None => (line, false),
            };
            let letters: Vec<char> = words.chars().collect();
            write(&letters)?;
            if enter {
                self.chord("shift+enter")?;
            }
        }
        nap(30);
        Ok(Value::Null)
    }

    fn chord(&mut self, keys: &str) -> Result<(), String> {
        let mut flags = CGEventFlags::empty();
        let mut code = None;
        for part in keys.to_lowercase().split('+').map(str::trim) {
            match part {
                "cmd" | "meta" | "command" => flags |= CGEventFlags::CGEventFlagCommand,
                "shift" => flags |= CGEventFlags::CGEventFlagShift,
                "alt" | "option" => flags |= CGEventFlags::CGEventFlagAlternate,
                "ctrl" | "control" => flags |= CGEventFlags::CGEventFlagControl,
                key => code = key_code(key),
            }
        }
        let code = code.ok_or_else(|| format!("Unknown key \"{keys}\"."))?;
        if code == ESCAPE {
            self.quiet_until = Instant::now() + Duration::from_millis(400);
        }
        for down in [true, false] {
            let event = CGEvent::new_keyboard_event(source()?, code, down)
                .map_err(|_| "Cannot press keys.")?;
            event.set_flags(flags);
            event.post(CGEventTapLocation::HID);
            nap(8);
        }
        Ok(())
    }
    fn key(&mut self, keys: &str) -> Result<Value, String> {
        self.guard()?;
        // Spotlight and app switching would lead around the guard.
        if keys.to_lowercase().replace(' ', "").contains("cmd+space")
            || keys.to_lowercase().contains("tab") && keys.to_lowercase().contains("cmd")
        {
            return Err("Use open to switch apps.".into());
        }
        let app = application(self.pid);
        let focus = || {
            (
                attribute(&app, "AXFocusedWindow"),
                attribute(&app, "AXFocusedUIElement"),
            )
        };
        let before = focus();
        self.chord(keys)?;
        // These open a window or a field. The next action is meant for it, not for the old one.
        let opens = matches!(
            keys.to_lowercase().replace(' ', "").as_str(),
            "cmd+n" | "cmd+t" | "cmd+o" | "cmd+f" | "cmd+l" | "cmd+k"
        );
        let end = Instant::now() + Duration::from_millis(900);
        while opens && Instant::now() < end && focus() == before {
            nap(30);
        }
        Ok(Value::Null)
    }

    fn scroll(&mut self, reference: usize, screens: f64) -> Result<Value, String> {
        self.guard()?;
        let (at, height) = if reference > 0 {
            let e = self.element(reference)?;
            (
                CGPoint::new(e.x + e.width / 2.0, e.y + e.height / 2.0),
                e.height.max(300.0),
            )
        } else {
            let mut origin = [0f64; 2];
            let mut size = [0f64; 2];
            let window = attribute(&application(self.pid), "AXFocusedWindow")
                .ok_or("There is no window to scroll.")?;
            for (name, kind, out) in [("AXPosition", 1, &mut origin), ("AXSize", 2, &mut size)] {
                if let Some(value) = attribute(&window, name) {
                    unsafe { AXValueGetValue(value.as_CFTypeRef(), kind, out.as_mut_ptr().cast()) };
                }
            }
            (
                CGPoint::new(origin[0] + size[0] * 0.6, origin[1] + size[1] / 2.0),
                size[1].max(300.0),
            )
        };
        CGEvent::new_mouse_event(source()?, CGEventType::MouseMoved, at, CGMouseButton::Left)
            .map_err(|_| "Cannot scroll.")?
            .post(CGEventTapLocation::HID);
        let total = -(screens.clamp(-10.0, 10.0) * height * 0.8) as i32;
        for _ in 0..8 {
            CGEvent::new_scroll_event(source()?, ScrollEventUnit::PIXEL, 1, total / 8, 0, 0)
                .map_err(|_| "Cannot scroll.")?
                .post(CGEventTapLocation::HID);
            nap(10);
        }
        nap(120);
        Ok(Value::Null)
    }

    /// The file stays with the person and the model never sees it, so any app may be in front.
    fn save_screenshot(&self, path: &str) -> Result<Value, String> {
        if !unsafe { CGPreflightScreenCaptureAccess() } {
            return Err("permission:screen".into());
        }
        let saved = Command::new("/usr/sbin/screencapture")
            .args(["-x", "-m", "-t", "png"])
            .arg(path)
            .status()
            .is_ok_and(|status| status.success());
        if saved && std::path::Path::new(path).is_file() {
            Ok(Value::Null)
        } else {
            Err("Could not save a picture of the screen.".into())
        }
    }

    fn screenshot(&mut self) -> Result<Value, String> {
        self.guard()?;
        if !unsafe { CGPreflightScreenCaptureAccess() } {
            return Err("permission:screen".into());
        }
        let bounds = unsafe { CGDisplayBounds(CGMainDisplayID()) };
        let width = bounds.size.width.min(1440.0);
        let image = picture(width, 55, false)?;
        self.scale = bounds.size.width / width;
        Ok(json!({ "image": image }))
    }

    fn may_film(&self) -> Result<(), String> {
        if !unsafe { CGPreflightScreenCaptureAccess() } {
            return Err("permission:film".into());
        }
        if locked() {
            return Err("This computer is locked.".into());
        }
        Ok(())
    }

    /// For the person's own phone, which they let see the whole screen. No model gets it.
    fn film(&self, width: f64) -> Result<Value, String> {
        self.may_film()?;
        Ok(json!({ "image": picture(width.clamp(320.0, 1600.0), 45, true)? }))
    }
}

/// What a tap or a key of the phone would reach.
struct Reached {
    role: String,
    name: String,
    app: String,
    closed: bool,
}
impl Reached {
    fn of(element: &CFType) -> Self {
        let owner = |element: &CFType| {
            let mut pid = 0;
            unsafe { AXUIElementGetPid(element.as_CFTypeRef(), &mut pid) };
            NSRunningApplication::runningApplicationWithProcessIdentifier(pid)
                .map(|app| describe(&app))
        };
        // A web page can live in a process of its own that has no name. Its window has one.
        let window = ["AXWindow", "AXTopLevelUIElement"]
            .iter()
            .find_map(|name| attribute(element, name))
            .filter(|window| window.type_of() == unsafe { AXUIElementGetTypeID() });
        let own = owner(element);
        let secret = own.as_ref().is_some_and(|app| is_closed(&app.id));
        let app = window.as_ref().and_then(owner).or(own);
        let read = |element: &CFType, name| {
            attribute(element, name)
                .and_then(|value| text(&value))
                .unwrap_or_default()
        };
        let role_of =
            |element: &CFType| role_name(&read(element, "AXRole"), &read(element, "AXSubrole"));
        // A tap on the words of a button is a tap on the button.
        let mut at = element.clone();
        for _ in 0..4 {
            if role_of(&at).is_some() {
                break;
            }
            match attribute(&at, "AXParent") {
                Some(parent) if parent.type_of() == unsafe { AXUIElementGetTypeID() } => {
                    at = parent
                }
                _ => break,
            }
        }
        let role = role_of(&at).map(String::from);
        let from = if role.is_some() { &at } else { element };
        let name = ["AXTitle", "AXDescription", "AXPlaceholderValue", "AXHelp"]
            .iter()
            .map(|name| read(from, name))
            .find(|name| !name.trim().is_empty())
            .unwrap_or_else(|| {
                let below = attribute(from, "AXChildren")
                    .map(|value| children(&value))
                    .unwrap_or_default();
                if role.as_deref() == Some("textbox") {
                    String::new()
                } else {
                    inner_text(&below, 2)
                }
            });
        Self {
            role: role.unwrap_or_else(|| read(element, "AXRole")),
            name: clean(&name, 120),
            // Whatever cannot be named is not touched.
            closed: secret || app.as_ref().is_none_or(|app| is_closed(&app.id)),
            app: app.map(|app| app.name).unwrap_or_default(),
        }
    }
    fn told(&self) -> Value {
        json!({ "role": self.role, "name": self.name, "app": self.app, "closed": self.closed })
    }
    fn open(self) -> Result<(), String> {
        if self.closed {
            return Err(at_computer(&self.app));
        }
        Ok(())
    }
}

/// Whose window is on top at this point.
fn window_owner(at: CGPoint) -> Option<App> {
    let windows = copy_window_info(
        kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements,
        kCGNullWindowID,
    )?;
    windows.iter().find_map(|window| {
        let window: CFDictionary<CFString, CFType> =
            unsafe { CFDictionary::wrap_under_get_rule(*window as CFDictionaryRef) };
        let number = |from: &CFDictionary<CFString, CFType>, name: &'static str| {
            from.find(CFString::from_static_string(name))
                .and_then(|value| value.downcast::<CFNumber>())
                .and_then(|value| value.to_f64())
        };
        let area = window.find(CFString::from_static_string("kCGWindowBounds"))?;
        let area: CFDictionary<CFString, CFType> =
            unsafe { CFDictionary::wrap_under_get_rule(area.as_CFTypeRef() as CFDictionaryRef) };
        let (x, y) = (number(&area, "X")?, number(&area, "Y")?);
        let inside = at.x >= x
            && at.y >= y
            && at.x < x + number(&area, "Width")?
            && at.y < y + number(&area, "Height")?;
        if !inside || number(&window, "kCGWindowAlpha")? <= 0.0 {
            return None;
        }
        let pid = number(&window, "kCGWindowOwnerPID")? as i32;
        let app = NSRunningApplication::runningApplicationWithProcessIdentifier(pid)
            .map(|app| describe(&app))?;
        // The light around the screen lies over everything and lets clicks through.
        let light = is_maxelle(&app.id)
            && number(&window, "kCGWindowLayer") == Some(f64::from(crate::edge::LAYER));
        (!light).then_some(app)
    })
}

fn pointer() -> Option<CGPoint> {
    Some(CGEvent::new(source().ok()?).ok()?.location())
}
/// Fractions of the main screen, which is the one the phone sees.
fn screen_point(at: &Value) -> Result<CGPoint, String> {
    let bounds = unsafe { CGDisplayBounds(CGMainDisplayID()) };
    let part = |name: &str| {
        at[name]
            .as_f64()
            .filter(|part| (0.0..=1.0).contains(part))
            .ok_or("This is not a place on the screen.")
    };
    Ok(CGPoint::new(
        bounds.origin.x + part("x")? * (bounds.size.width - 1.0),
        bounds.origin.y + part("y")? * (bounds.size.height - 1.0),
    ))
}

impl Host {
    /// Nothing when the app does not say what is there, but may be used.
    fn reached(&self, at: CGPoint) -> Result<Option<Reached>, String> {
        let mut found: AxRef = std::ptr::null();
        let everything = unsafe { CFType::wrap_under_create_rule(AXUIElementCreateSystemWide()) };
        let code = unsafe {
            AXUIElementSetMessagingTimeout(everything.as_CFTypeRef(), 1.0);
            AXUIElementCopyElementAtPosition(
                everything.as_CFTypeRef(),
                at.x as f32,
                at.y as f32,
                &mut found,
            )
        };
        if code != 0 || found.is_null() {
            let app = window_owner(at)
                .ok_or("This place on the screen cannot be checked, so nothing was done.")?;
            if is_closed(&app.id) {
                return Err(at_computer(&app.name));
            }
            return Ok(None);
        }
        Ok(Some(Reached::of(&unsafe {
            CFType::wrap_under_create_rule(found)
        })))
    }

    fn focused(&self) -> Result<Reached, String> {
        pump(1);
        let app = front().ok_or("No app is in front.")?;
        if let Some(focused) = attribute(&application(app.pid), "AXFocusedUIElement") {
            let mut reached = Reached::of(&focused);
            if reached.app.is_empty() {
                reached.app = app.name;
                reached.closed = false;
            }
            reached.closed |= is_closed(&app.id);
            return Ok(reached);
        }
        Ok(Reached {
            role: String::new(),
            name: String::new(),
            closed: is_closed(&app.id),
            app: app.name,
        })
    }

    /// Taps, scrolling and typing of the person themselves, from their phone.
    fn phone_input(&mut self, input: &Value) -> Result<Value, String> {
        if locked() {
            return Err("This computer is locked.".into());
        }
        let held = self
            .phone
            .as_ref()
            .ok_or("The phone is not in control.")?
            .held;
        let kind = input["kind"].as_str().unwrap_or("");
        match kind {
            "down" | "up" => {
                let at = screen_point(input)?;
                let right = input["button"] == "right";
                let (button, down, up) = if right {
                    (
                        CGMouseButton::Right,
                        CGEventType::RightMouseDown,
                        CGEventType::RightMouseUp,
                    )
                } else {
                    (
                        CGMouseButton::Left,
                        CGEventType::LeftMouseDown,
                        CGEventType::LeftMouseUp,
                    )
                };
                let count = input["count"].as_i64().unwrap_or(1).clamp(1, 3);
                let post = |kind| -> Result<(), String> {
                    let event = CGEvent::new_mouse_event(source()?, kind, at, button)
                        .map_err(|_| "Cannot move the pointer.")?;
                    event.set_integer_value_field(EventField::MOUSE_EVENT_CLICK_STATE, count);
                    event.post(CGEventTapLocation::HID);
                    nap(12);
                    Ok(())
                };
                if kind == "down" {
                    self.reached(at)?.map_or(Ok(()), Reached::open)?;
                    post(CGEventType::MouseMoved)?;
                    post(down)?;
                } else if let Some(from) = held {
                    if !right && (from.x - at.x).hypot(from.y - at.y) > 2.0 {
                        post(CGEventType::LeftMouseDragged)?;
                    }
                    post(up)?;
                }
                self.posted(at, (kind == "down").then_some(at));
            }
            "wheel" => {
                let at = screen_point(input)?;
                self.reached(at)?.map_or(Ok(()), Reached::open)?;
                CGEvent::new_mouse_event(
                    source()?,
                    CGEventType::MouseMoved,
                    at,
                    CGMouseButton::Left,
                )
                .map_err(|_| "Cannot scroll.")?
                .post(CGEventTapLocation::HID);
                let far = |name: &str| input[name].as_f64().unwrap_or(0.0).clamp(-2000.0, 2000.0);
                // A finger sends many short ones, and those must not queue up behind each other.
                let steps = (far("dx").hypot(far("dy")) / 50.0).ceil().clamp(1.0, 8.0);
                let turn = |name: &str| -(far(name) / steps).round() as i32;
                for _ in 0..steps as i32 {
                    CGEvent::new_scroll_event(
                        source()?,
                        ScrollEventUnit::PIXEL,
                        2,
                        turn("dy"),
                        turn("dx"),
                        0,
                    )
                    .map_err(|_| "Cannot scroll.")?
                    .post(CGEventTapLocation::HID);
                    nap(10);
                }
                self.posted(at, held);
            }
            "text" | "key" => {
                self.focused()?.open()?;
                if kind == "text" {
                    let words = input["text"].as_str().unwrap_or("");
                    let letters: Vec<char> = words.chars().filter(|c| !c.is_control()).collect();
                    write(&letters)?;
                } else {
                    let key = PHONE_KEYS
                        .iter()
                        .find(|(name, _)| input["key"] == *name)
                        .ok_or("A phone cannot press this key.")?
                        .1;
                    self.chord(key)?;
                }
                let at = pointer().ok_or("Cannot type.")?;
                self.posted(at, held);
            }
            _ => return Err("Unknown input.".into()),
        }
        Ok(Value::Null)
    }

    fn posted(&mut self, pointer: CGPoint, held: Option<CGPoint>) {
        if let Some(phone) = &mut self.phone {
            phone.posted = Instant::now();
            phone.pointer = pointer;
            phone.held = held;
        }
    }
}

/// Types letters wherever the keyboard is.
fn write(letters: &[char]) -> Result<(), String> {
    for part in letters.chunks(16) {
        for down in [true, false] {
            let event =
                CGEvent::new_keyboard_event(source()?, 0, down).map_err(|_| "Cannot type.")?;
            event.set_flags(CGEventFlags::empty());
            event.set_string(&part.iter().collect::<String>());
            event.post(CGEventTapLocation::HID);
        }
        nap(6);
    }
    Ok(())
}

fn locked() -> bool {
    let session: CFDictionary<CFString, CFType> = unsafe {
        let session = CGSessionCopyCurrentDictionary();
        if session.is_null() {
            return true;
        }
        CFDictionary::wrap_under_create_rule(session)
    };
    session
        .find(CFString::from_static_string("CGSSessionScreenIsLocked"))
        .is_some_and(|value| *value == CFBoolean::true_value().as_CFType())
}

/// The main screen as JPEG in base64.
fn picture(width: f64, quality: u8, pointer: bool) -> Result<String, String> {
    let path = std::env::temp_dir().join(format!("maxelle-{}.jpg", std::process::id()));
    let taken = Command::new("/usr/sbin/screencapture")
        .args([if pointer { "-xC" } else { "-x" }, "-m", "-t", "jpg"])
        .arg(&path)
        .status()
        .is_ok_and(|status| status.success());
    let shrunk = taken
        && Command::new("/usr/bin/sips")
            .args([
                "--resampleWidth",
                &format!("{width:.0}"),
                "-s",
                "formatOptions",
                &quality.to_string(),
            ])
            .arg(&path)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .is_ok_and(|status| status.success());
    let bytes = std::fs::read(&path);
    let _ = std::fs::remove_file(&path);
    let bytes = bytes
        .ok()
        .filter(|_| shrunk)
        .ok_or("Could not take a picture of the screen.")?;
    Ok(base64(&bytes))
}

/// Text inside a control that has no name of its own.
fn inner_text(items: &[CFType], depth: usize) -> String {
    let mut words = Vec::new();
    for item in items.iter().take(12) {
        let own = ["AXValue", "AXTitle", "AXDescription"]
            .iter()
            .find_map(|name| attribute(item, name).and_then(|v| text(&v)))
            .filter(|value| !value.trim().is_empty());
        match own {
            Some(value) => words.push(value),
            None if depth > 0 => {
                let below = attribute(item, "AXChildren")
                    .map(|v| children(&v))
                    .unwrap_or_default();
                words.push(inner_text(&below, depth - 1));
            }
            None => {}
        }
    }
    words.retain(|word| !word.is_empty());
    words.join(" ")
}

fn key_code(name: &str) -> Option<u16> {
    const LETTERS: &[(&str, u16)] = &[
        ("a", 0),
        ("s", 1),
        ("d", 2),
        ("f", 3),
        ("h", 4),
        ("g", 5),
        ("z", 6),
        ("x", 7),
        ("c", 8),
        ("v", 9),
        ("b", 11),
        ("q", 12),
        ("w", 13),
        ("e", 14),
        ("r", 15),
        ("y", 16),
        ("t", 17),
        ("1", 18),
        ("2", 19),
        ("3", 20),
        ("4", 21),
        ("6", 22),
        ("5", 23),
        ("=", 24),
        ("9", 25),
        ("7", 26),
        ("-", 27),
        ("8", 28),
        ("0", 29),
        ("]", 30),
        ("o", 31),
        ("u", 32),
        ("[", 33),
        ("i", 34),
        ("p", 35),
        ("enter", 36),
        ("return", 36),
        ("l", 37),
        ("j", 38),
        ("'", 39),
        ("k", 40),
        (";", 41),
        ("\\", 42),
        (",", 43),
        ("/", 44),
        ("n", 45),
        ("m", 46),
        (".", 47),
        ("tab", 48),
        ("space", 49),
        ("`", 50),
        ("backspace", 51),
        ("escape", 53),
        ("esc", 53),
        ("delete", 117),
        ("home", 115),
        ("end", 119),
        ("pageup", 116),
        ("pagedown", 121),
        ("left", 123),
        ("right", 124),
        ("down", 125),
        ("up", 126),
    ];
    LETTERS
        .iter()
        .find(|(key, _)| *key == name)
        .map(|(_, code)| *code)
}
