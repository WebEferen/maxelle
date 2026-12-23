//! Code projects: the steps the web view may ask for, their fields, and the folder dialog.
use serde_json::Value;
use tauri::AppHandle;

/// Every step with the fields it takes. Anything else does not reach the runtime.
pub fn fields(step: &str) -> Option<&'static [&'static str]> {
    Some(match step {
        "state" | "close" => &[],
        // On macOS a folder comes only from the system dialog, through `code_add_folder`.
        "add" if !cfg!(target_os = "macos") => &["path"],
        "remove" | "scripts" | "forget-rules" => &["project"],
        "allow-provider" => &["project", "provider"],
        "start" => &[
            "project",
            "goal",
            "done",
            "check",
            "provider",
            "model",
            "effort",
            "agent",
            "instructions",
            "rounds",
            "minutes",
        ],
        "continue" => &["task", "note", "provider", "model", "effort"],
        "task" | "stop" | "finish" | "remove-task" => &["task"],
        "answer" => &["task", "ask", "answer"],
        "diff" | "file" | "accept" | "undo" | "discard" => &["task", "path"],
        "stop-process" | "restart-process" => &["process"],
        _ => return None,
    })
}

pub fn validate<'a>(step: &str, body: &'a Value) -> Result<Option<&'a str>, String> {
    let allowed = fields(step).ok_or("Unsupported integration route.")?;
    let given = body.as_object().ok_or("Expected a request.")?;
    if given.keys().any(|key| !allowed.contains(&key.as_str())) {
        return Err("The request contains unsupported fields.".into());
    }
    // These two ask a model, so the key of its provider joins here.
    match step {
        "start" | "continue" => body["provider"]
            .as_str()
            .map(Some)
            .ok_or_else(|| "Select a model provider.".into()),
        _ => Ok(None),
    }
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
#[tauri::command]
pub async fn code_add_folder(app: AppHandle) -> Result<Value, String> {
    let (chosen, wait) = std::sync::mpsc::sync_channel(1);
    app.run_on_main_thread(move || {
        let _ = chosen.send(choose_folder());
    })
    .map_err(|_| "The folder dialog could not open.")?;
    let path = tauri::async_runtime::spawn_blocking(move || wait.recv().ok().flatten())
        .await
        .map_err(|_| "The folder dialog could not open.")?;
    match path {
        Some(path) => crate::runtime::add_code_folder(app, path).await,
        None => Ok(Value::Null),
    }
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
pub async fn code_add_folder(_app: AppHandle) -> Result<Value, String> {
    Err("Type the path of the folder.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_known_steps_and_fields_pass() {
        let ok = |step: &str, body: Value| validate(step, &body).map(|_| ());
        assert!(ok("state", serde_json::json!({})).is_ok());
        assert!(ok("diff", serde_json::json!({"task":"t","path":"a"})).is_ok());
        assert_eq!(
            validate(
                "start",
                &serde_json::json!({"provider":"ollama","goal":"x"})
            )
            .unwrap(),
            Some("ollama")
        );
        for step in ["start", "continue"] {
            for extra in ["apiKey", "messages", "dir", "sandbox"] {
                let mut body = serde_json::json!({"provider":"openai"});
                body[extra] = Value::String("renderer-supplied".into());
                assert!(ok(step, body).is_err(), "{step} {extra}");
            }
            assert!(ok(step, serde_json::json!({})).is_err());
        }
        assert!(ok("state", serde_json::json!({"path":"/"})).is_err());
        assert!(ok("run", serde_json::json!({})).is_err());
        assert_eq!(fields("add").is_some(), !cfg!(target_os = "macos"));
    }
}
