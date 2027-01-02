//! A folder picked for a chat: the steps the web view may ask for, their fields, and the dialog.
use serde_json::Value;
use tauri::AppHandle;

/// Every step with the fields it takes. Anything else does not reach the runtime.
pub fn fields(step: &str) -> Option<&'static [&'static str]> {
    Some(match step {
        "state" | "remove" => &["room"],
        // On macOS a folder comes only from the system dialog, through `project_add_folder`.
        "folder" if !cfg!(target_os = "macos") => &["room", "path"],
        "allow" => &["room", "provider"],
        "auto" => &["room", "on"],
        "reply" => &["room", "provider", "model", "effort", "messages", "list", "most"],
        "run" | "stop" => &["id"],
        "processes" => &[],
        "kill" => &["process"],
        "answer" => &["id", "ask", "answer"],
        "diff" | "accept" | "discard" | "undo" => &["room", "path"],
        _ => return None,
    })
}

/// The provider whose key has to go along, for the one step that asks a model.
pub fn validate<'a>(step: &str, body: &'a Value) -> Result<Option<&'a str>, String> {
    let allowed = fields(step).ok_or("Unsupported integration route.")?;
    let given = body.as_object().ok_or("Expected a request.")?;
    if given.keys().any(|key| !allowed.contains(&key.as_str())) {
        return Err("The request contains unsupported fields.".into());
    }
    if step != "reply" {
        return Ok(None);
    }
    body["provider"]
        .as_str()
        .map(Some)
        .ok_or_else(|| "Select a model provider.".into())
}

/// None when the person closed the dialog.
#[cfg(target_os = "macos")]
fn choose_folder() -> Option<String> {
    use objc2_app_kit::{NSModalResponseOK, NSOpenPanel};
    let panel = NSOpenPanel::openPanel(objc2::MainThreadMarker::new()?);
    panel.setCanChooseDirectories(true);
    panel.setCanChooseFiles(false);
    panel.setAllowsMultipleSelection(false);
    panel.setMessage(Some(objc2_foundation::ns_string!(
        "Choose the folder of one project."
    )));
    if panel.runModal() != NSModalResponseOK {
        return None;
    }
    Some(panel.URL()?.path()?.to_string())
}

#[cfg(target_os = "macos")]
pub async fn pick_folder(app: &AppHandle) -> Result<Option<String>, String> {
    let (chosen, wait) = std::sync::mpsc::sync_channel(1);
    app.run_on_main_thread(move || {
        let _ = chosen.send(choose_folder());
    })
    .map_err(|_| "The folder dialog could not open.")?;
    tauri::async_runtime::spawn_blocking(move || wait.recv().ok().flatten())
        .await
        .map_err(|_| "The folder dialog could not open.".into())
}

#[cfg(target_os = "macos")]
#[tauri::command]
pub async fn project_add_folder(app: AppHandle, room: String) -> Result<Value, String> {
    match pick_folder(&app).await? {
        Some(path) => crate::runtime::add_project_folder(app, room, path).await,
        None => Ok(Value::Null),
    }
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
pub async fn project_add_folder(_app: AppHandle, _room: String) -> Result<Value, String> {
    Err("Type the path of the folder.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_known_steps_and_fields_pass() {
        let ok = |step: &str, body: Value| validate(step, &body).map(|_| ());
        assert!(ok("state", serde_json::json!({"room":"r"})).is_ok());
        assert_eq!(
            validate(
                "reply",
                &serde_json::json!({"provider":"ollama","room":"r"})
            )
            .unwrap(),
            Some("ollama")
        );
        for extra in ["apiKey", "path", "sandbox"] {
            let mut body = serde_json::json!({"provider":"openai"});
            body[extra] = Value::String("renderer-supplied".into());
            assert!(ok("reply", body).is_err(), "{extra}");
        }
        assert!(ok("reply", serde_json::json!({})).is_err());
        assert!(ok("state", serde_json::json!({"path":"/"})).is_err());
        assert!(ok("exec", serde_json::json!({})).is_err());
        assert_eq!(fields("folder").is_some(), !cfg!(target_os = "macos"));
    }
}
