//! A card that stays at the list of apps in System Settings while the person gives a permission.
//! Maxelle can be dragged from it straight into that list.
use tauri::AppHandle;

pub const LABEL: &str = "guide";

#[cfg(target_os = "macos")]
mod system {
    use super::LABEL;
    use core_foundation::base::{CFType, TCFType};
    use core_foundation::dictionary::{CFDictionary, CFDictionaryRef};
    use core_foundation::number::CFNumber;
    use core_foundation::string::CFString;
    use core_graphics::window::{
        copy_window_info, kCGNullWindowID, kCGWindowListExcludeDesktopElements,
        kCGWindowListOptionOnScreenOnly,
    };
    use objc2::rc::Retained;
    use objc2::runtime::{NSObject, NSObjectProtocol, ProtocolObject};
    use objc2::{define_class, msg_send, AnyThread, MainThreadMarker, MainThreadOnly};
    use objc2_app_kit::{
        NSDragOperation, NSDraggingContext, NSDraggingItem, NSDraggingSession, NSDraggingSource,
        NSEvent, NSEventModifierFlags, NSEventType, NSRunningApplication, NSWindow, NSWorkspace,
    };
    use objc2_foundation::{NSArray, NSPoint, NSRect, NSSize, NSString, NSURL};
    use std::cell::RefCell;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{Duration, Instant};
    use tauri::{
        AppHandle, Emitter, LogicalPosition, Manager, WebviewUrl, WebviewWindow,
        WebviewWindowBuilder,
    };

    const WIDTH: f64 = 400.0;
    const HEIGHT: f64 = 116.0;
    /// The list of sections on the left of System Settings.
    const SECTIONS: f64 = 215.0;
    const ICON: f64 = 64.0;
    static ROUND: AtomicU64 = AtomicU64::new(0);

    fn bundle() -> Option<PathBuf> {
        std::env::current_exe()
            .ok()?
            .ancestors()
            .nth(3)
            .filter(|path| path.extension().is_some_and(|end| end == "app"))
            .map(PathBuf::from)
    }

    #[derive(Clone, Copy)]
    struct Area {
        x: f64,
        y: f64,
        width: f64,
        height: f64,
    }
    fn settings() -> Option<Area> {
        let apps = NSRunningApplication::runningApplicationsWithBundleIdentifier(
            &NSString::from_str("com.apple.systempreferences"),
        );
        let pids: Vec<i32> = apps.iter().map(|app| app.processIdentifier()).collect();
        if pids.is_empty() {
            return None;
        }
        let shown = kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements;
        copy_window_info(shown, kCGNullWindowID)?
            .iter()
            .find_map(|item| {
                let window: CFDictionary<CFString, CFType> =
                    unsafe { CFDictionary::wrap_under_get_rule(*item as CFDictionaryRef) };
                let number = |from: &CFDictionary<CFString, CFType>, name: &'static str| {
                    from.find(CFString::from_static_string(name))?
                        .downcast::<CFNumber>()?
                        .to_f64()
                };
                if !pids.contains(&(number(&window, "kCGWindowOwnerPID")? as i32)) {
                    return None;
                }
                let bounds = window.find(CFString::from_static_string("kCGWindowBounds"))?;
                let bounds: CFDictionary<CFString, CFType> = unsafe {
                    CFDictionary::wrap_under_get_rule(bounds.as_CFTypeRef() as CFDictionaryRef)
                };
                let area = Area {
                    x: number(&bounds, "X")?,
                    y: number(&bounds, "Y")?,
                    width: number(&bounds, "Width")?,
                    height: number(&bounds, "Height")?,
                };
                (area.width > 400.0 && area.height > 300.0).then_some(area)
            })
    }

    /// Under the window, or over its lower edge when there is no room below.
    fn beside(window: Area, screen: Area) -> (f64, f64) {
        let middle = window.x + SECTIONS + (window.width - SECTIONS) / 2.0;
        let right = screen.x + screen.width - WIDTH;
        let x = (middle - WIDTH / 2.0).clamp(screen.x, right.max(screen.x));
        let below = window.y + window.height + 4.0;
        let fits = below + HEIGHT <= screen.y + screen.height;
        let inside = (window.y + window.height).min(screen.y + screen.height) - HEIGHT - 8.0;
        (x, if fits { below } else { inside })
    }
    fn screen_of(app: &AppHandle, window: Area) -> Option<Area> {
        let (x, y) = (
            window.x + window.width / 2.0,
            window.y + window.height / 2.0,
        );
        app.available_monitors().ok()?.iter().find_map(|screen| {
            let area = screen.work_area();
            let at = area.position.to_logical::<f64>(screen.scale_factor());
            let size = area.size.to_logical::<f64>(screen.scale_factor());
            let inside = x >= at.x && y >= at.y && x < at.x + size.width && y < at.y + size.height;
            inside.then_some(Area {
                x: at.x,
                y: at.y,
                width: size.width,
                height: size.height,
            })
        })
    }

    /// A development run has no app to drag.
    pub fn helps(kind: &str) -> bool {
        matches!(kind, "accessibility" | "screen") && bundle().is_some()
    }
    pub fn show(app: &AppHandle, kind: &str) {
        if !helps(kind) || crate::permissions::granted(kind) {
            return super::close(app);
        }
        let round = ROUND.fetch_add(1, Ordering::Relaxed) + 1;
        let (app, kind) = (app.clone(), kind.to_string());
        std::thread::spawn(move || {
            let begun = Instant::now();
            let mut seen = Instant::now();
            let mut placed = None;
            while ROUND.load(Ordering::Relaxed) == round
                && begun.elapsed() < Duration::from_secs(600)
            {
                if crate::permissions::granted(&kind) {
                    let _ = app.emit_to(LABEL, "guide-done", true);
                    std::thread::sleep(Duration::from_millis(1600));
                    break;
                }
                if let Some(area) = settings() {
                    seen = Instant::now();
                    let at = screen_of(&app, area).map(|screen| beside(area, screen));
                    if at.is_some() && at != placed {
                        placed = at;
                        if let Some((x, y)) = at {
                            let _ = place(&app, x, y);
                        }
                    }
                } else if seen.elapsed()
                    > Duration::from_secs(if placed.is_some() { 1 } else { 10 })
                {
                    break;
                }
                std::thread::sleep(Duration::from_millis(150));
            }
            if ROUND.load(Ordering::Relaxed) == round {
                super::close(&app);
            }
        });
    }
    pub fn forget() {
        ROUND.fetch_add(1, Ordering::Relaxed);
    }

    fn place(app: &AppHandle, x: f64, y: f64) -> tauri::Result<()> {
        if let Some(window) = app.get_webview_window(LABEL) {
            return window.set_position(LogicalPosition::new(x, y));
        }
        WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("guide.html".into()))
            .title("Give Maxelle access")
            .inner_size(WIDTH, HEIGHT)
            .position(x, y)
            .resizable(false)
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .always_on_top(true)
            .visible_on_all_workspaces(true)
            .skip_taskbar(true)
            .focused(false)
            .accept_first_mouse(true)
            .build()
            .map(|_| ())
    }

    define_class!(
        #[unsafe(super(NSObject))]
        #[thread_kind = MainThreadOnly]
        #[name = "MaxelleDragSource"]
        struct Source;

        unsafe impl NSObjectProtocol for Source {}
        unsafe impl NSDraggingSource for Source {
            #[unsafe(method(draggingSession:sourceOperationMaskForDraggingContext:))]
            fn mask(&self, _: &NSDraggingSession, _: NSDraggingContext) -> NSDragOperation {
                NSDragOperation::Copy | NSDragOperation::Generic | NSDragOperation::Link
            }
        }
    );
    thread_local! {
        static SOURCE: RefCell<Option<Retained<Source>>> = const { RefCell::new(None) };
    }

    /// Hands the app itself to the pointer, as the Finder does.
    pub fn drag(window: &WebviewWindow) -> tauri::Result<()> {
        let Some(path) = bundle() else { return Ok(()) };
        let from = window.clone();
        window.run_on_main_thread(move || {
            let (Some(main), Ok(pointer)) = (MainThreadMarker::new(), from.ns_window()) else {
                return;
            };
            // The button may be up again by the time this runs.
            if NSEvent::pressedMouseButtons() & 1 == 0 {
                return;
            }
            let native = unsafe { &*pointer.cast::<NSWindow>() };
            let Some(view) = native.contentView() else {
                return;
            };
            let at = native.mouseLocationOutsideOfEventStream();
            let Some(event) = NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
                NSEventType::LeftMouseDragged,
                at,
                NSEventModifierFlags::empty(),
                objc2_foundation::NSProcessInfo::processInfo().systemUptime(),
                native.windowNumber(),
                None,
                0,
                1,
                1.0,
            ) else {
                return;
            };
            let path = NSString::from_str(&path.to_string_lossy());
            let url = NSURL::fileURLWithPath(&path);
            let item = NSDraggingItem::initWithPasteboardWriter(
                NSDraggingItem::alloc(),
                ProtocolObject::from_ref(&*url),
            );
            let icon = NSWorkspace::sharedWorkspace().iconForFile(&path);
            let corner = view.convertPoint_fromView(at, None);
            let frame = NSRect::new(
                NSPoint::new(corner.x - ICON / 2.0, corner.y - ICON / 2.0),
                NSSize::new(ICON, ICON),
            );
            unsafe { item.setDraggingFrame_contents(frame, Some(&icon)) };
            let source: Retained<Source> = unsafe { msg_send![Source::alloc(main), init] };
            view.beginDraggingSessionWithItems_event_source(
                &NSArray::from_retained_slice(&[item]),
                &event,
                ProtocolObject::from_ref(&*source),
            );
            SOURCE.with(|kept| *kept.borrow_mut() = Some(source));
        })
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        #[test]
        fn the_card_stays_on_the_screen() {
            let screen = Area {
                x: 0.0,
                y: 25.0,
                width: 1440.0,
                height: 800.0,
            };
            let window = |y, height| Area {
                x: 100.0,
                y,
                width: 715.0,
                height,
            };
            assert_eq!(beside(window(50.0, 500.0), screen), (365.0, 554.0));
            let (_, low) = beside(window(50.0, 760.0), screen);
            assert!(low + HEIGHT <= 825.0);
            let edge = Area {
                x: 1300.0,
                ..window(50.0, 500.0)
            };
            assert_eq!(beside(edge, screen).0, 1040.0);
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod system {
    pub fn helps(_kind: &str) -> bool {
        false
    }
    pub fn show(_app: &tauri::AppHandle, _kind: &str) {}
    pub fn forget() {}
    pub fn drag(_window: &tauri::WebviewWindow) -> tauri::Result<()> {
        Ok(())
    }
}

pub use system::{helps, show};

#[tauri::command]
pub fn guide_drag(window: tauri::WebviewWindow) -> Result<(), String> {
    system::drag(&window).map_err(|_| "Could not pick Maxelle up.".into())
}
#[tauri::command]
pub async fn guide_close(app: AppHandle) {
    close(&app);
}
pub fn close(app: &AppHandle) {
    use tauri::Manager;
    system::forget();
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.destroy();
    }
}
