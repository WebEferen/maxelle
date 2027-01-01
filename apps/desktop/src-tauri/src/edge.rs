//! A light that runs around every screen while an agent works in the apps of this computer.
//! Clicks go through it, and it never takes the keyboard.
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

const LABEL: &str = "edge-";
/// The level of the menu bar's own extras: above the bar and the Dock.
#[cfg(target_os = "macos")]
pub const LAYER: i32 = 25;
const MOST_SCREENS: usize = 4;
/// As long as it takes to fade away in edge.css.
const FADE: Duration = Duration::from_millis(350);

#[derive(Clone, Copy, Default, PartialEq)]
pub enum Light {
    #[default]
    Off,
    Works,
    /// It waits for an answer of the person.
    Asks,
}
#[derive(Default)]
pub struct Edge {
    light: Mutex<Light>,
    round: AtomicU64,
}

fn windows(app: &AppHandle) -> Vec<WebviewWindow> {
    app.webview_windows()
        .into_iter()
        .filter(|(label, _)| label.starts_with(LABEL))
        .map(|(_, window)| window)
        .collect()
}

pub fn set(app: &AppHandle, light: Light) {
    if !cfg!(any(target_os = "macos", windows)) {
        return;
    }
    let edge = app.state::<Edge>();
    let Ok(mut current) = edge.light.lock() else {
        return;
    };
    if *current == light {
        return;
    }
    let before = std::mem::replace(&mut *current, light);
    let word = match light {
        Light::Off => "off",
        Light::Works => "works",
        Light::Asks => "asks",
    };
    if before == Light::Off || light == Light::Off {
        let round = edge.round.fetch_add(1, Ordering::Relaxed) + 1;
        if light == Light::Off {
            let app = app.clone();
            std::thread::spawn(move || {
                std::thread::sleep(FADE);
                if app.state::<Edge>().round.load(Ordering::Relaxed) == round {
                    close(&app);
                }
            });
        } else if windows(app).is_empty() {
            for (index, screen) in app
                .available_monitors()
                .unwrap_or_default()
                .iter()
                .take(MOST_SCREENS)
                .enumerate()
            {
                if let Err(problem) = open(app, index, *screen.position(), *screen.size()) {
                    eprintln!("The light around the screen: {problem}");
                }
            }
        }
    }
    for window in windows(app) {
        let _ = app.emit_to(window.label(), "edge-light", word);
    }
}

fn open(
    app: &AppHandle,
    index: usize,
    at: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
) -> tauri::Result<()> {
    let window = WebviewWindowBuilder::new(
        app,
        format!("{LABEL}{index}"),
        WebviewUrl::App("edge.html".into()),
    )
    .title("Maxelle is working")
    .resizable(false)
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .always_on_top(true)
    .visible_on_all_workspaces(true)
    .skip_taskbar(true)
    .focused(false)
    .focusable(false)
    .visible(false)
    .build()?;
    window.set_ignore_cursor_events(true)?;
    window.set_size(size)?;
    window.set_position(at)?;
    show(&window, at)
}

/// Above the menu bar and the Dock, and without making Maxelle the app in front.
#[cfg(target_os = "macos")]
fn show(window: &WebviewWindow, at: PhysicalPosition<i32>) -> tauri::Result<()> {
    use objc2_app_kit::{NSWindow, NSWindowCollectionBehavior};
    let raised = window.clone();
    window.run_on_main_thread(move || {
        let Ok(pointer) = raised.ns_window() else {
            return;
        };
        let native = unsafe { &*pointer.cast::<NSWindow>() };
        native.setLevel(LAYER as isize);
        native.setCollectionBehavior(
            NSWindowCollectionBehavior::CanJoinAllSpaces
                | NSWindowCollectionBehavior::FullScreenAuxiliary
                | NSWindowCollectionBehavior::Stationary
                | NSWindowCollectionBehavior::IgnoresCycle,
        );
        native.orderFrontRegardless();
        // A window below the menu bar was kept under it until now.
        let _ = raised.set_position(at);
    })
}
#[cfg(not(target_os = "macos"))]
fn show(window: &WebviewWindow, _at: PhysicalPosition<i32>) -> tauri::Result<()> {
    window.show()
}

pub fn close(app: &AppHandle) {
    for window in windows(app) {
        let _ = window.destroy();
    }
}
