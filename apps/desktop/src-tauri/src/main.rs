#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod banner;
mod control;
mod permissions;
mod provider;
mod runtime;
mod speech;
mod store;
mod voice;

use serde_json::Value;
use store::{Saved, Snapshot, Store};
use tauri::{plugin::PermissionState, AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;

async fn with_store<T, F>(app: AppHandle, operation: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(&Store) -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(move || operation(&app.state::<Store>()))
        .await
        .map_err(|_| "database_unavailable".to_string())?
}

#[tauri::command]
async fn load_workspace(app: AppHandle) -> Result<Snapshot, String> {
    with_store(app, Store::load).await
}

#[tauri::command]
async fn save_workspace(
    app: AppHandle,
    expected_revision: i64,
    workspace: Value,
) -> Result<Saved, String> {
    with_store(app, move |store| store.save(expected_revision, workspace)).await
}

#[tauri::command]
fn request_notifications(app: AppHandle) -> Result<&'static str, String> {
    let permission = app
        .notification()
        .request_permission()
        .map_err(|_| "notification_unavailable")?;
    Ok(match permission {
        PermissionState::Granted => "granted",
        PermissionState::Denied => "denied",
        _ => "prompt",
    })
}

#[tauri::command]
async fn notify_reminder(
    app: AppHandle,
    reminder_id: String,
    title: String,
    body: String,
) -> Result<bool, String> {
    if title.trim().is_empty() || title.len() > 1024 || body.len() > 4096 {
        return Err("invalid_reminder".into());
    }
    with_store(app.clone(), move |store| {
        store.deliver(&reminder_id, || {
            app.notification()
                .builder()
                .title(title)
                .body(body)
                .extra("reminderId", &reminder_id)
                .show()
                .map_err(|_| "notification_unavailable".into())
        })
    })
    .await
}

fn open_from_notification(app: &AppHandle, reminder_id: &str) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
    let _ = app.emit("notification-opened", reminder_id);
}

fn main() {
    if control::is_helper() {
        return control::serve();
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            let handle = app.handle().clone();
            app.notification().on_action(move |performed| {
                let id = performed
                    .notification()
                    .and_then(|shown| shown.extra().get("reminderId"))
                    .and_then(Value::as_str);
                if let Some(id) = id {
                    open_from_notification(&handle, id);
                }
            })?;
            let directory = app.path().app_data_dir()?;
            std::fs::create_dir_all(&directory)?;
            let store = Store::open(&directory.join("workspace.sqlite3"))?;
            app.manage(store);
            app.manage(banner::Banner::default());
            app.manage(runtime::IntegrationRuntime::new()?);
            runtime::IntegrationRuntime::resume_if_configured(app.handle().clone(), &directory);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            runtime::runtime_request,
            load_workspace,
            save_workspace,
            notify_reminder,
            request_notifications,
            provider::provider_status,
            provider::set_api_key,
            provider::forget_api_key,
            voice::voice_start,
            voice::voice_stop,
            voice::voice_discard,
            voice::voice_transcribe,
            voice::voice_on_device,
            permissions::permission_status,
            permissions::permission_request,
            permissions::permission_open,
            banner::control_banner,
            banner::control_banner_state,
            banner::control_banner_answer,
        ])
        .build(tauri::generate_context!())
        .expect("cannot start Maxelle")
        .run(|app, event| {
            let closing = matches!(&event, tauri::RunEvent::Exit)
                || matches!(&event, tauri::RunEvent::WindowEvent {
                    label, event: tauri::WindowEvent::Destroyed, ..
                } if label == "main");
            if closing {
                banner::close(app);
                if let Some(runtime) = app.try_state::<runtime::IntegrationRuntime>() {
                    runtime.shutdown();
                }
            }
        });
}
