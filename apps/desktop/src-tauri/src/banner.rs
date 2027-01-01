//! A small window above other apps while an agent works in them, so Stop is always in reach.
use serde_json::Value;
use std::sync::Mutex;
use tauri::{
    AppHandle, Emitter, LogicalPosition, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

const LABEL: &str = "control";
const WIDTH: f64 = 420.0;
const HEIGHT: f64 = 132.0;

#[derive(Default)]
pub struct Banner(Mutex<Value>);

fn place(window: &WebviewWindow) {
    if let Ok(Some(screen)) = window.primary_monitor() {
        let size = screen.size().to_logical::<f64>(screen.scale_factor());
        let _ = window.set_position(LogicalPosition::new(
            size.width - WIDTH - 20.0,
            size.height - HEIGHT - 90.0,
        ));
    }
}

/// Shows what is happening now. Null hides the window.
#[tauri::command]
pub async fn control_banner(app: AppHandle, state: Value) -> Result<(), String> {
    if state.to_string().len() > 4096 {
        return Err("The status is too long.".into());
    }
    // The floating helper shows the same thing, with the same buttons.
    let hide = state.is_null() || crate::focus::is_on(&app);
    if let Ok(mut current) = app.state::<Banner>().0.lock() {
        *current = state.clone();
    }
    let works = state["target"] == "computer" && state["held"] != true;
    crate::edge::set(
        &app,
        match (works, state["ask"].is_string()) {
            (false, _) => crate::edge::Light::Off,
            (_, true) => crate::edge::Light::Asks,
            _ => crate::edge::Light::Works,
        },
    );
    let window = app.get_webview_window(LABEL);
    if hide {
        if let Some(window) = window {
            let _ = window.hide();
        }
        return Ok(());
    }
    if let Some(window) = window {
        let _ = app.emit_to(LABEL, "control-state", state);
        if !window.is_visible().unwrap_or(false) {
            // It stays where the person left it, unless that screen is gone.
            if !matches!(window.current_monitor(), Ok(Some(_))) {
                place(&window);
            }
            let _ = window.show();
        }
        return Ok(());
    }
    let window = WebviewWindowBuilder::new(&app, LABEL, WebviewUrl::App("banner.html".into()))
        .title("Maxelle is working")
        .inner_size(WIDTH, HEIGHT)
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
        .map_err(|_| "Could not show the status window.")?;
    place(&window);
    Ok(())
}

#[tauri::command]
pub fn control_banner_state(app: AppHandle) -> Value {
    app.state::<Banner>()
        .0
        .lock()
        .map(|state| state.clone())
        .unwrap_or_default()
}

/// A button of the status window, passed on to the main one.
#[tauri::command]
pub fn control_banner_answer(app: AppHandle, answer: String) -> Result<(), String> {
    if !matches!(answer.as_str(), "stop" | "allow" | "decline") {
        return Err("Unknown answer.".into());
    }
    app.emit_to("main", "control-answer", answer)
        .map_err(|_| "Could not pass the answer on.".into())
}

pub fn close(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.destroy();
    }
}
