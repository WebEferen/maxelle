//! Linux cannot show a second web view next to the first one everywhere, so a browser does it.
use serde_json::Value;

const NONE: &str = "Pages open in your browser on this system.";

pub fn serve(
    _app: &tauri::AppHandle,
    _request: Value,
    reply: Box<dyn FnOnce(Result<Value, String>) + Send>,
) {
    reply(Err(NONE.into()));
}
#[tauri::command]
pub fn web_view_state() -> Value {
    Value::Null
}
#[tauri::command]
pub fn web_view_place(area: Value) {
    let _ = area;
}
#[tauri::command]
pub fn web_view_do(action: String, tab: u32, url: String) -> Result<(), String> {
    let _ = (action, tab, url);
    Err(NONE.into())
}
#[tauri::command]
pub fn web_view_picture(width: f64) -> Result<Value, String> {
    let _ = width;
    Err(NONE.into())
}
#[tauri::command]
pub fn web_preview(action: String, url: String, area: Value) -> Result<Value, String> {
    let _ = (action, url, area);
    Err(NONE.into())
}
#[tauri::command]
pub fn web_view_forget() -> Result<(), String> {
    Err(NONE.into())
}
pub fn shut() {}
