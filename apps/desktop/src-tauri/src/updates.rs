//! New versions: looks for one, downloads it and swaps the app when the person says so.
use crate::runtime::IntegrationRuntime;
use serde::Serialize;
use std::{sync::Mutex, time::Duration};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_updater::{Update, UpdaterExt};

const FEED: &str = "https://maxelle.ai/updates/latest.json";
/// Set only in release builds. Without it the app can say a version exists but never install it.
const KEY: Option<&str> = option_env!("MAXELLE_UPDATE_KEY");

#[derive(Default)]
pub struct Updates(Mutex<Option<(Update, Option<Vec<u8>>)>>);

#[derive(Serialize)]
pub struct Found {
    current: String,
    version: String,
    notes: String,
    installs: bool,
}

fn installs() -> bool {
    KEY.is_some_and(|key| !key.is_empty()) && cfg!(any(target_os = "macos", windows))
}

#[tauri::command]
pub async fn update_check(app: AppHandle, updates: State<'_, Updates>) -> Result<Found, String> {
    const FAILED: &str = "Could not check for a new version.";
    let on_exit = app.clone();
    let updater = app
        .updater_builder()
        .pubkey(KEY.unwrap_or_default())
        .endpoints(vec![FEED.parse().map_err(|_| FAILED)?])
        .map_err(|_| FAILED)?
        .timeout(Duration::from_secs(20))
        // On Windows the installer ends this process, and the runtime must not outlive it.
        .on_before_exit(move || {
            if let Some(runtime) = on_exit.try_state::<IntegrationRuntime>() {
                runtime.shutdown();
            }
        })
        .build()
        .map_err(|_| FAILED)?;
    let found = updater.check().await.map_err(|_| FAILED)?;
    let mut held = updates.0.lock().map_err(|_| FAILED)?;
    let result = Found {
        current: app.package_info().version.to_string(),
        version: found
            .as_ref()
            .map(|update| update.version.clone())
            .unwrap_or_default(),
        notes: found
            .as_ref()
            .and_then(|update| update.body.clone())
            .unwrap_or_default(),
        installs: installs(),
    };
    // A version that was already downloaded stays, so it is not fetched twice.
    if held.as_ref().map(|(update, _)| &update.version) != found.as_ref().map(|u| &u.version) {
        *held = found.map(|update| (update, None));
    }
    Ok(result)
}

#[tauri::command]
pub fn app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

#[tauri::command]
pub async fn update_download(updates: State<'_, Updates>) -> Result<(), String> {
    const FAILED: &str = "The new version could not be downloaded.";
    if !installs() {
        return Err(FAILED.into());
    }
    let mut update = match updates.0.lock().map_err(|_| FAILED)?.as_ref() {
        Some((_, Some(_))) => return Ok(()),
        Some((update, None)) => update.clone(),
        None => return Err(FAILED.into()),
    };
    update.timeout = Some(Duration::from_secs(1800));
    // The signature is checked before the bytes are handed over.
    let bytes = update
        .download(|_, _| {}, || {})
        .await
        .map_err(|_| FAILED)?;
    let mut held = updates.0.lock().map_err(|_| FAILED)?;
    match held.as_mut() {
        Some((current, slot)) if current.version == update.version => {
            *slot = Some(bytes);
            Ok(())
        }
        _ => Err(FAILED.into()),
    }
}

#[tauri::command]
pub async fn update_install(app: AppHandle, updates: State<'_, Updates>) -> Result<(), String> {
    const FAILED: &str = "The new version could not be installed. Download it from maxelle.ai.";
    let (update, bytes) = {
        let held = updates.0.lock().map_err(|_| FAILED)?;
        match held.as_ref() {
            Some((update, Some(bytes))) => (update.clone(), bytes.clone()),
            _ => return Err(FAILED.into()),
        }
    };
    tauri::async_runtime::spawn_blocking(move || update.install(bytes))
        .await
        .map_err(|_| FAILED)?
        .map_err(|_| FAILED)?;
    crate::permissions::app_reopen(app).await;
    Ok(())
}
