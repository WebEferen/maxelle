use keyring::{Entry, Error as KeyError};
use serde::Serialize;

const KEY_SERVICE: &str = "app.maxelle.desktop";
const KEY_ACCOUNT: &str = "openai-api";
const VAULT_ACCOUNT: &str = "connections-vault";
const STORE_ERROR: &str = "Could not open the system credential store. Unlock it and try again.";
const ABSENT_KEY: &str = "Add your OpenAI API key in Settings.";
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderStatus {
    has_key: bool,
}

async fn credential<T, F>(operation: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(Entry) -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(move || {
        let entry = Entry::new(KEY_SERVICE, KEY_ACCOUNT).map_err(|_| STORE_ERROR.to_string())?;
        operation(entry)
    })
    .await
    .map_err(|_| STORE_ERROR.to_string())?
}

pub(crate) async fn read_key() -> Result<Option<String>, String> {
    credential(|entry| match entry.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(KeyError::NoEntry) => Ok(None),
        Err(_) => Err(STORE_ERROR.into()),
    })
    .await
}

pub(super) async fn required_openai_key() -> Result<String, String> {
    read_key().await?.ok_or_else(|| ABSENT_KEY.to_string())
}

/// The key that seals saved connections on disk. Made on first use and kept only in the system store.
pub(super) fn vault_key() -> Option<String> {
    let entry = Entry::new(KEY_SERVICE, VAULT_ACCOUNT).ok()?;
    match entry.get_password() {
        Ok(key) => Some(key),
        Err(KeyError::NoEntry) => {
            let mut bytes = [0u8; 32];
            getrandom::fill(&mut bytes).ok()?;
            let key: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
            entry.set_password(&key).ok()?;
            Some(key)
        }
        Err(_) => None,
    }
}

#[tauri::command]
pub async fn provider_status() -> Result<ProviderStatus, String> {
    Ok(ProviderStatus {
        has_key: read_key().await?.is_some(),
    })
}

#[tauri::command]
pub async fn set_api_key(key: String) -> Result<(), String> {
    let key = key.trim();
    if !(12..=4096).contains(&key.len()) || !key.bytes().all(|b| b.is_ascii_graphic()) {
        return Err("Paste the complete OpenAI API key.".into());
    }
    let key = key.to_owned();
    credential(move |entry| {
        entry
            .set_password(&key)
            .map_err(|_| STORE_ERROR.to_string())
    })
    .await
}

#[tauri::command]
pub async fn forget_api_key() -> Result<(), String> {
    credential(|entry| match entry.delete_credential() {
        Ok(()) | Err(KeyError::NoEntry) => Ok(()),
        Err(_) => Err(STORE_ERROR.into()),
    })
    .await
}
