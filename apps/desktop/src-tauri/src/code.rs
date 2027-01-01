//! Projects with code: the steps the web view may ask for, their fields, and the dialog.
use serde_json::Value;
use tauri::AppHandle;

/// Every step with the fields it takes. Anything else does not reach the runtime.
pub fn fields(step: &str) -> Option<&'static [&'static str]> {
    Some(match step {
        "setup" | "install" | "login" | "cancel" | "token-remove" | "repos" | "places" => &[],
        "token" => &["value"],
        "create" => &["project", "name"],
        "clone" => &["project", "repo"],
        // On macOS a folder comes only from the system dialog, through `code_add_folder`.
        "folder" if !cfg!(target_os = "macos") => &["project", "path"],
        "forget" => &["project"],
        "board" => &["project", "repo", "fresh"],
        "item" | "pull" => &["repo", "number"],
        "comment" => &["repo", "number", "body"],
        "close" => &["repo", "number", "reason"],
        "pull-review" => &["repo", "number", "head", "verdict", "body", "remarks"],
        "merge" => &["repo", "number", "head", "base", "way"],
        "pull-read" => &[
            "repo", "number", "head", "provider", "model", "effort", "by",
        ],
        "reply-draft" => &[
            "repo", "number", "template", "wish", "provider", "model", "effort",
        ],
        "session" | "work" => &["project", "room"],
        "work-diff" => &["room", "path"],
        "publish" => &[
            "project", "room", "title", "body", "draft", "stamp", "risks",
        ],
        "review" => &[
            "project", "room", "provider", "model", "effort", "by", "stamp",
        ],
        "session-end" => &["room"],
        _ => return None,
    })
}

pub fn validate(step: &str, body: &Value) -> Result<(), String> {
    let allowed = fields(step).ok_or("Unsupported integration route.")?;
    let given = body.as_object().ok_or("Expected a request.")?;
    if given.keys().any(|key| !allowed.contains(&key.as_str())) {
        return Err("The request contains unsupported fields.".into());
    }
    Ok(())
}

#[cfg(target_os = "macos")]
#[tauri::command]
pub async fn code_add_folder(app: AppHandle, project: String) -> Result<Value, String> {
    match crate::project::pick_folder(&app).await? {
        Some(path) => crate::runtime::add_code_folder(app, project, path).await,
        None => Ok(Value::Null),
    }
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
pub async fn code_add_folder(_app: AppHandle, _project: String) -> Result<Value, String> {
    Err("Type the path of the folder.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_known_steps_and_fields_pass() {
        assert!(validate("setup", &serde_json::json!({})).is_ok());
        assert!(validate(
            "board",
            &serde_json::json!({"project":"p","repo":"a/b","fresh":true})
        )
        .is_ok());
        assert!(validate("setup", &serde_json::json!({"value":"x"})).is_err());
        assert!(validate("clone", &serde_json::json!({"path":"/"})).is_err());
        assert!(validate("push", &serde_json::json!({})).is_err());
        assert!(validate(
            "publish",
            &serde_json::json!({"project":"p","room":"r","title":"t","body":"","draft":false,"stamp":"s","risks":false})
        )
        .is_ok());
        assert!(validate("publish", &serde_json::json!({"branch":"main"})).is_err());
        assert!(validate("work", &serde_json::json!({"project":"p","room":"r"})).is_ok());
        assert!(validate("work-diff", &serde_json::json!({"room":"r","path":"a"})).is_ok());
        assert!(validate(
            "review",
            &serde_json::json!({"project":"p","room":"r","provider":"openai","model":"m","by":"Nova","stamp":"s"})
        )
        .is_ok());
        for step in ["review", "pull-read", "reply-draft"] {
            assert!(validate(step, &serde_json::json!({"apiKey":"k"})).is_err());
        }
        assert!(validate(
            "merge",
            &serde_json::json!({"repo":"a/b","number":1,"head":"c","base":"main","way":"squash"})
        )
        .is_ok());
        assert!(validate("merge", &serde_json::json!({"force":true})).is_err());
        assert!(validate("session-end", &serde_json::json!({"room":"r","path":"a"})).is_err());
        assert_eq!(fields("folder").is_some(), !cfg!(target_os = "macos"));
    }
}
