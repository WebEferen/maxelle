#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod banner;
mod code;
mod control;
mod edge;
mod focus;
mod guide;
#[cfg(windows)]
mod held;
mod instance;
mod links;
mod meeting;
mod notifications;
mod permissions;
mod preview;
mod project;
mod provider;
mod runtime;
mod speech;
mod store;
mod updates;
mod voice;
#[cfg(any(target_os = "macos", windows))]
mod web_view;
#[cfg(not(any(target_os = "macos", windows)))]
#[path = "web_view_none.rs"]
mod web_view;

use serde_json::Value;
use store::{Saved, Snapshot, Store};
use tauri::{AppHandle, Manager};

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
            notifications::show(&app, &reminder_id, &title, &body)
        })
    })
    .await
}

fn main() {
    if control::is_helper() {
        return control::serve();
    }
    #[cfg(windows)]
    if let Some(command) = held::asked() {
        held::run(command);
    }
    // The helper and the Windows job runner re-launch this binary; they must not count as a second app.
    // Single-instance has to be the first plugin so a second launch never opens the data folder.
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || instance::raise(&handle));
        }))
        .plugin(tauri_plugin_updater::Builder::new().build());
    #[cfg(not(target_os = "macos"))]
    let builder = builder.plugin(tauri_plugin_notification::init());
    builder
        .register_uri_scheme_protocol(preview::SCHEME, |_, _| preview::respond())
        .setup(|app| {
            if let Some(window) = app.get_webview_window("main") {
                preview::close_network(&window);
            }
            notifications::setup(app.handle());
            let directory = app.path().app_data_dir()?;
            std::fs::create_dir_all(&directory)?;
            // The folder lock comes first, so of two launches close together exactly one holds it.
            match instance::claim_waiting(&directory) {
                instance::Claim::Held(guard) => {
                    app.manage(guard);
                }
                instance::Claim::Busy => {
                    instance::refuse();
                    std::process::exit(0);
                }
                instance::Claim::Unsupported => {
                    eprintln!(
                        "Maxelle's data folder cannot be locked; continuing without the lock."
                    );
                }
                instance::Claim::Failed(message) => {
                    instance::fail(&message);
                    std::process::exit(1);
                }
            }
            // Linux without a session bus cannot use the plugin, and an older build never registered it.
            if instance::older_gui_running() {
                instance::refuse();
                std::process::exit(0);
            }
            let store = Store::open(&directory.join("workspace.sqlite3"))?;
            app.manage(store);
            app.manage(updates::Updates::default());
            app.manage(banner::Banner::default());
            app.manage(edge::Edge::default());
            app.manage(focus::Focus::default());
            app.manage(meeting::Meetings::default());
            app.manage(runtime::IntegrationRuntime::new()?);
            runtime::IntegrationRuntime::resume_if_configured(app.handle().clone(), &directory);
            focus::tray(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            runtime::runtime_request,
            load_workspace,
            save_workspace,
            notify_reminder,
            notifications::request_notifications,
            notifications::unread_badge,
            project::project_add_folder,
            code::code_add_folder,
            provider::provider_status,
            provider::set_api_key,
            provider::forget_api_key,
            voice::voice_start,
            voice::voice_stop,
            voice::voice_discard,
            voice::voice_transcribe,
            voice::voice_on_device,
            voice::voice_level,
            voice::voice_stream_start,
            voice::voice_stream_take,
            permissions::permission_status,
            permissions::permission_request,
            permissions::permission_open,
            permissions::app_reopen,
            links::open_link,
            updates::app_version,
            updates::update_check,
            updates::update_download,
            updates::update_install,
            banner::control_banner,
            banner::control_banner_state,
            banner::control_banner_answer,
            guide::guide_drag,
            guide::guide_close,
            focus::focus_state,
            focus::focus_current,
            focus::focus_layout,
            focus::focus_say,
            focus::focus_act,
            focus::focus_rest,
            focus::focus_menu,
            focus::focus_veil,
            web_view::web_view_state,
            web_view::web_view_place,
            web_view::web_view_do,
            web_view::web_view_picture,
            web_view::web_view_forget,
            meeting::meeting_start,
            meeting::meeting_pause,
            meeting::meeting_resume,
            meeting::meeting_stop,
            meeting::meeting_state,
            meeting::meeting_lines,
            meeting::meeting_forget,
            meeting::meeting_keep,
        ])
        .build(tauri::generate_context!())
        .expect("cannot start Maxelle")
        .run(|app, event| {
            focus::window_event(app, &event);
            let closing = matches!(&event, tauri::RunEvent::Exit)
                || matches!(&event, tauri::RunEvent::WindowEvent {
                    label, event: tauri::WindowEvent::Destroyed, ..
                } if label == "main");
            if closing {
                meeting::shut(app);
                banner::close(app);
                edge::close(app);
                guide::close(app);
                focus::close(app);
                web_view::shut();
                if let Some(runtime) = app.try_state::<runtime::IntegrationRuntime>() {
                    runtime.shutdown();
                }
            }
        });
}
