//! Focus mode: the main window steps aside and a small head floats above other apps.
//! It opens into a bar for writing and dictating. The conversation itself runs in the main window.
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::menu::{ContextMenu, Menu, MenuItem, PredefinedMenuItem};
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

const LABEL: &str = "focus";
/// The closed window: a glass circle with room for its shadow.
const HEAD: f64 = 72.0;
const WIDTH: f64 = 452.0;
const MOST: f64 = 420.0;

#[derive(Clone, Copy, Default)]
struct Layout {
    open: bool,
    /// The head is at the right edge of the window, and the bar grows to the left.
    right: bool,
    /// The reply is above the head.
    up: bool,
}
#[derive(Default)]
pub struct Focus {
    on: AtomicBool,
    layout: Mutex<Layout>,
    state: Mutex<Value>,
    /// The app the person was in before turning to the head: a process here, a window on Windows.
    before: AtomicI64,
}

pub fn is_on(app: &AppHandle) -> bool {
    app.state::<Focus>().on.load(Ordering::Relaxed)
}

#[cfg(target_os = "macos")]
mod front {
    use objc2::{runtime::NSObjectProtocol, sel};
    use objc2_app_kit::{NSApplicationActivationOptions, NSRunningApplication, NSWorkspace};

    pub fn current() -> Option<i64> {
        let app = NSWorkspace::sharedWorkspace().frontmostApplication()?;
        let pid = app.processIdentifier();
        (pid != std::process::id() as i32).then_some(pid.into())
    }
    /// The app whose window is right behind this one's.
    pub fn next() -> Option<i64> {
        use core_foundation::{
            base::{CFType, TCFType},
            dictionary::CFDictionary,
            number::CFNumber,
            string::CFString,
        };
        use core_graphics::window::{
            copy_window_info, kCGNullWindowID, kCGWindowLayer, kCGWindowListExcludeDesktopElements,
            kCGWindowListOptionOnScreenOnly, kCGWindowOwnerPID,
        };
        let shown = kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements;
        let windows = copy_window_info(shown, kCGNullWindowID)?;
        windows.iter().find_map(|item| {
            let window: CFDictionary<CFString, CFType> =
                unsafe { CFDictionary::wrap_under_get_rule(*item as _) };
            let number = |key| {
                let key = unsafe { CFString::wrap_under_get_rule(key) };
                window.find(&key)?.downcast::<CFNumber>()?.to_i64()
            };
            let owner = number(unsafe { kCGWindowOwnerPID })?;
            let normal = number(unsafe { kCGWindowLayer })? == 0;
            (normal && owner != i64::from(std::process::id())).then_some(owner)
        })
    }
    pub fn activate(app: i64) {
        let Ok(pid) = i32::try_from(app) else { return };
        if let Some(app) = NSRunningApplication::runningApplicationWithProcessIdentifier(pid) {
            // Since macOS 14 an app comes to the front only when the one in front lets it.
            let own = NSRunningApplication::currentApplication();
            if app.respondsToSelector(sel!(activateFromApplication:options:)) {
                app.activateFromApplication_options(&own, NSApplicationActivationOptions::empty());
            } else {
                app.activateWithOptions(NSApplicationActivationOptions::empty());
            }
        }
    }
}
#[cfg(windows)]
mod front {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, GetWindowThreadProcessId, SetForegroundWindow,
    };

    pub fn current() -> Option<i64> {
        let window = unsafe { GetForegroundWindow() };
        let mut process = 0;
        unsafe { GetWindowThreadProcessId(window, Some(&mut process)) };
        (process != 0 && process != std::process::id()).then_some(window.0 as i64)
    }
    pub fn activate(window: i64) {
        let _ = unsafe { SetForegroundWindow(HWND(window as *mut _)) };
    }
}
#[cfg(not(any(target_os = "macos", windows)))]
mod front {
    pub fn current() -> Option<i64> {
        None
    }
    pub fn activate(_app: i64) {}
}

fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

pub fn set(app: &AppHandle, on: bool) {
    let focus = app.state::<Focus>();
    let before = focus.on.swap(on, Ordering::Relaxed);
    #[cfg(any(target_os = "macos", windows))]
    menu::mark(app, on);
    if on && !before {
        if let Err(problem) = open(app) {
            eprintln!("Focus mode: {problem}");
            return set(app, false);
        }
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.hide();
        }
        // A hidden window leaves this app in front on macOS, with nothing to type into.
        #[cfg(target_os = "macos")]
        if front::current().is_none() {
            if let Some(next) = front::next() {
                focus.before.store(next, Ordering::Relaxed);
                let _ = app.run_on_main_thread(move || front::activate(next));
            }
        }
        let watcher = app.clone();
        std::thread::spawn(move || {
            while is_on(&watcher) {
                if let Some(app) = front::current() {
                    let focus = watcher.state::<Focus>();
                    focus.before.store(app, Ordering::Relaxed);
                }
                std::thread::sleep(Duration::from_millis(400));
            }
        });
    } else if !on {
        close(app);
        show_main(app);
    }
    if on != before {
        let _ = app.emit_to("main", "focus-mode", on);
    }
}

fn open(app: &AppHandle) -> tauri::Result<()> {
    if let Ok(mut layout) = app.state::<Focus>().layout.lock() {
        *layout = Layout {
            right: true,
            ..Layout::default()
        };
    }
    let window = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("focus.html".into()))
        .title("Maxelle")
        .inner_size(HEAD, HEAD)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .focused(false)
        .accept_first_mouse(true)
        .build()?;
    window.on_menu_event(|window, event| {
        let app = window.app_handle().clone();
        match event.id().as_ref() {
            // The window that shows the menu goes away with it, so that happens after the event.
            "helper-close" => {
                std::thread::spawn(move || set(&app, false));
            }
            "helper-conversation" => {
                std::thread::spawn(move || focus_act(app, "conversation".into(), None));
            }
            "helper-meeting-stop" => crate::meeting::stop(&app),
            "helper-quit" => app.exit(0),
            _ => {}
        }
    });
    if let Some(screen) = window.primary_monitor()? {
        let area = screen.work_area();
        let scale = screen.scale_factor();
        let edge = ((HEAD + 12.0) * scale) as i32;
        window.set_position(PhysicalPosition::new(
            area.position.x + area.size.width as i32 - edge,
            area.position.y + (f64::from(area.size.height) * 0.62) as i32,
        ))?;
    }
    Ok(())
}

pub fn close(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.destroy();
    }
}

struct Frame {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}
/// Where the window goes so that the head stays where it is on the screen.
fn arrange(head: (i32, i32), layout: Layout, height: f64, scale: f64) -> Frame {
    let px = |value: f64| (value * scale).round() as i32;
    let (width, height) = if layout.open {
        (WIDTH, HEAD + height.clamp(0.0, MOST))
    } else {
        (HEAD, HEAD)
    };
    Frame {
        x: head.0
            - if layout.right {
                px(width) - px(HEAD)
            } else {
                0
            },
        y: head.1 - if layout.up { px(height) - px(HEAD) } else { 0 },
        width: px(width) as u32,
        height: px(height) as u32,
    }
}
fn head_of(window: &WebviewWindow, layout: Layout, scale: f64) -> tauri::Result<(i32, i32)> {
    let at = window.outer_position()?;
    let size = window.outer_size()?;
    let head = (HEAD * scale).round() as i32;
    Ok((
        at.x + if layout.right {
            size.width as i32 - head
        } else {
            0
        },
        at.y + if layout.up {
            size.height as i32 - head
        } else {
            0
        },
    ))
}

/// Opens or closes the bar, with room for a reply of the given height.
#[tauri::command]
pub fn focus_layout(window: WebviewWindow, open: bool, height: f64) -> Result<Value, String> {
    let place = || -> tauri::Result<Layout> {
        let focus = window.state::<Focus>();
        let Ok(mut layout) = focus.layout.lock() else {
            return Ok(Layout::default());
        };
        let scale = window.scale_factor()?;
        let head = head_of(&window, *layout, scale)?;
        // The side is chosen when the bar opens and stays until it closes.
        if open && !layout.open {
            if let Some(screen) = window.current_monitor()? {
                let half = (HEAD * scale / 2.0) as i32;
                let (at, size) = (screen.position(), screen.size());
                layout.right = head.0 + half > at.x + size.width as i32 / 2;
                layout.up = head.1 + half > at.y + size.height as i32 / 2;
            }
        }
        layout.open = open;
        let frame = arrange(head, *layout, height, scale);
        window.set_size(PhysicalSize::new(frame.width, frame.height))?;
        window.set_position(PhysicalPosition::new(frame.x, frame.y))?;
        Ok(*layout)
    };
    let layout = place().map_err(|_| "Could not move the window.")?;
    Ok(json!({ "right": layout.right, "up": layout.up }))
}

/// What the helper shows. The main window sends it on every change.
#[tauri::command]
pub fn focus_state(app: AppHandle, state: Value) -> Result<(), String> {
    if state.to_string().len() > 256 * 1024 {
        return Err("The reply is too long.".into());
    }
    if let Ok(mut current) = app.state::<Focus>().state.lock() {
        *current = state.clone();
    }
    app.emit_to(LABEL, "focus-state", state)
        .map_err(|_| "Could not show the reply.".into())
}
#[tauri::command]
pub fn focus_current(app: AppHandle) -> Value {
    app.state::<Focus>()
        .state
        .lock()
        .map(|state| state.clone())
        .unwrap_or_default()
}

#[derive(serde::Deserialize, serde::Serialize)]
pub struct Pasted {
    name: String,
    data: String,
}
/// 20 MB of files, in base64.
const PASTED: usize = 28 * 1024 * 1024;

#[tauri::command]
pub fn focus_say(app: AppHandle, text: String, files: Vec<Pasted>) -> Result<(), String> {
    if (text.trim().is_empty() && files.is_empty()) || text.len() > 48_000 {
        return Err("Write something shorter.".into());
    }
    let size: usize = files
        .iter()
        .map(|file| file.name.len() + file.data.len())
        .sum();
    if files.len() > 10 || size > PASTED {
        return Err("The files are too large.".into());
    }
    app.emit_to("main", "focus-say", json!({ "text": text, "files": files }))
        .map_err(|_| "Could not pass the message on.".into())
}

/// A button of the helper. All but "seen" end in the main window.
#[tauri::command]
pub fn focus_act(app: AppHandle, action: String, id: Option<String>) -> Result<(), String> {
    if !matches!(
        action.as_str(),
        "open" | "conversation" | "permissions" | "model" | "news" | "seen"
    ) {
        return Err("Unknown action.".into());
    }
    let stays = action == "seen";
    let id = id.filter(|id| id.len() <= 300);
    let _ = app.emit_to("main", "focus-act", json!({ "action": action, "id": id }));
    if !stays {
        set(&app, false);
    }
    Ok(())
}

/// The menu under the right button.
#[tauri::command]
pub fn focus_menu(window: WebviewWindow, conversation: bool) -> Result<(), String> {
    let show = || -> tauri::Result<()> {
        let item = |id, text, on| MenuItem::with_id(&window, id, text, on, None::<&str>);
        let menu = Menu::with_items(
            &window,
            &[
                &item("helper-close", "Close Focus mode", true)?,
                &item("helper-conversation", "Open conversation", conversation)?,
                &PredefinedMenuItem::separator(&window)?,
                &item("helper-quit", "Quit Maxelle", true)?,
            ],
        )?;
        if crate::meeting::recording(window.app_handle()) {
            menu.insert(
                &item("helper-meeting-stop", "Stop recording the meeting", true)?,
                2,
            )?;
        }
        menu.popup(window.as_ref().window())
    };
    show().map_err(|_| "Could not open the menu.".into())
}

/// Hands the keyboard back to the app the person was in.
#[tauri::command]
pub fn focus_rest(app: AppHandle) {
    let before = app.state::<Focus>().before.load(Ordering::Relaxed);
    let active = app
        .get_webview_window(LABEL)
        .is_some_and(|window| window.is_focused().unwrap_or(false));
    if before != 0 && active {
        front::activate(before);
    }
}

/// Keeps the helper out of a screenshot.
#[tauri::command]
pub fn focus_veil(app: AppHandle, on: bool) {
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = if on { window.hide() } else { window.show() };
    }
}

pub fn window_event(app: &AppHandle, event: &tauri::RunEvent) {
    // With the icon in the tray, closing the window leaves reminders and automations running.
    #[cfg(any(target_os = "macos", windows))]
    if let tauri::RunEvent::WindowEvent {
        label,
        event: tauri::WindowEvent::CloseRequested { api, .. },
        ..
    } = event
    {
        if label == "main" && app.tray_by_id(menu::ID).is_some() {
            api.prevent_close();
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.hide();
                // A voice call must not go on behind a closed window.
                let _ = window.eval("dispatchEvent(new Event('maxelle-hidden'))");
            }
        }
    }
    #[cfg(target_os = "macos")]
    if let tauri::RunEvent::Reopen { .. } = event {
        if is_on(app) {
            set(app, false);
        } else {
            show_main(app);
        }
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    let _ = (app, event);
}

/// The mark in the tray for the whole time a meeting is recorded.
pub fn meeting(app: &AppHandle, on: bool) {
    #[cfg(any(target_os = "macos", windows))]
    menu::meeting(app, on);
    #[cfg(not(any(target_os = "macos", windows)))]
    let _ = (app, on);
}

pub fn tray(app: &AppHandle) {
    #[cfg(any(target_os = "macos", windows))]
    if let Err(problem) = menu::build(app) {
        eprintln!("Tray icon: {problem}");
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    let _ = app;
}

#[cfg(any(target_os = "macos", windows))]
mod menu {
    use super::{is_on, set, show_main};
    use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
    use tauri::{AppHandle, Manager, Wry};

    pub const ID: &str = "maxelle";
    struct Mark(CheckMenuItem<Wry>);
    struct Recording(MenuItem<Wry>);

    pub fn meeting(app: &AppHandle, on: bool) {
        if let Some(stop) = app.try_state::<Recording>() {
            let _ = stop.0.set_enabled(on);
        }
        if let Some(tray) = app.tray_by_id(ID) {
            let _ = tray.set_title(Some(if on { "●" } else { "" }));
            let _ = tray.set_tooltip(Some(if on {
                "Maxelle is recording a meeting"
            } else {
                "Maxelle"
            }));
        }
    }

    pub fn mark(app: &AppHandle, on: bool) {
        if let Some(mark) = app.try_state::<Mark>() {
            let _ = mark.0.set_checked(on);
        }
    }

    fn open(app: &AppHandle) {
        if is_on(app) {
            set(app, false);
        } else {
            show_main(app);
        }
    }

    pub fn build(app: &AppHandle) -> tauri::Result<()> {
        let focus = CheckMenuItem::with_id(app, "focus", "Focus mode", true, false, None::<&str>)?;
        let stop = MenuItem::with_id(
            app,
            "meeting-stop",
            "Stop recording the meeting",
            false,
            None::<&str>,
        )?;
        let menu = Menu::with_items(
            app,
            &[
                &MenuItem::with_id(app, "open", "Open Maxelle", true, None::<&str>)?,
                &focus,
                &stop,
                &PredefinedMenuItem::separator(app)?,
                &MenuItem::with_id(app, "quit", "Quit Maxelle", true, None::<&str>)?,
            ],
        )?;
        app.manage(Mark(focus));
        app.manage(Recording(stop));
        let icon = if cfg!(target_os = "macos") {
            Some(tauri::image::Image::from_bytes(include_bytes!(
                "../icons/tray.png"
            ))?)
        } else {
            app.default_window_icon().cloned()
        };
        let mut tray = TrayIconBuilder::with_id(ID)
            .tooltip("Maxelle")
            .menu(&menu)
            .show_menu_on_left_click(false)
            .on_menu_event(|app, event| match event.id().as_ref() {
                "open" => open(app),
                // On Windows a window cannot be made while an event is being handled.
                "focus" => {
                    let app = app.clone();
                    std::thread::spawn(move || set(&app, !is_on(&app)));
                }
                "meeting-stop" => crate::meeting::stop(app),
                "quit" => app.exit(0),
                _ => {}
            })
            .on_tray_icon_event(|tray, event| {
                if let TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } = event
                {
                    open(tray.app_handle());
                }
            });
        if let Some(icon) = icon {
            tray = if cfg!(target_os = "macos") {
                tray.icon_templated(icon)
            } else {
                tray.icon(icon)
            };
        }
        tray.build(app)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_head_stays_in_place_whichever_way_the_bar_opens() {
        for (right, up) in [(true, true), (true, false), (false, true), (false, false)] {
            for scale in [1.0, 1.5, 2.0] {
                let layout = Layout {
                    open: true,
                    right,
                    up,
                };
                let frame = arrange((900, 700), layout, 200.0, scale);
                let head = (HEAD * scale).round() as i32;
                let x = frame.x + if right { frame.width as i32 - head } else { 0 };
                let y = frame.y + if up { frame.height as i32 - head } else { 0 };
                assert_eq!((x, y), (900, 700));
            }
        }
    }

    #[test]
    fn a_long_reply_does_not_grow_the_window_without_end() {
        let layout = Layout {
            open: true,
            ..Layout::default()
        };
        assert_eq!(
            arrange((0, 0), layout, 9000.0, 1.0).height,
            (HEAD + MOST) as u32
        );
    }
}
