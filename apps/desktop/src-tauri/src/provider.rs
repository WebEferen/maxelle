use keyring::{Entry, Error as KeyError};
use serde::Serialize;

const KEY_SERVICE: &str = "ai.maxelle.maxelle";
const KEY_ACCOUNT: &str = "openai-api";
const GEMINI_ACCOUNT: &str = "gemini-api";
const VAULT_ACCOUNT: &str = "connections-vault";
const STORE_ERROR: &str = "Could not open the system credential store. Unlock it and try again.";
const ABSENT_KEY: &str = "Add your OpenAI API key in Settings.";
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderStatus {
    has_key: bool,
    has_gemini_key: bool,
}

/// Where the key of a provider is kept and what it is called. No other name reaches the store.
fn account(provider: &str) -> Result<(&'static str, &'static str), String> {
    match provider {
        "openai" => Ok((KEY_ACCOUNT, "OpenAI")),
        "gemini" => Ok((GEMINI_ACCOUNT, "Gemini")),
        _ => Err("This provider takes no API key.".into()),
    }
}

async fn credential<T, F>(account: &'static str, operation: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(Entry) -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(move || {
        let entry = Entry::new(KEY_SERVICE, account).map_err(|_| STORE_ERROR.to_string())?;
        operation(entry)
    })
    .await
    .map_err(|_| STORE_ERROR.to_string())?
}

pub(crate) async fn read_key() -> Result<Option<String>, String> {
    read_provider_key("openai").await
}

pub(crate) async fn read_provider_key(provider: &str) -> Result<Option<String>, String> {
    credential(account(provider)?.0, |entry| match entry.get_password() {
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
        has_gemini_key: read_provider_key("gemini").await?.is_some(),
    })
}

#[tauri::command]
pub async fn set_api_key(key: String, provider: String) -> Result<(), String> {
    let (account, name) = account(&provider)?;
    let key = key.trim();
    if !(12..=4096).contains(&key.len()) || !key.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(format!("Paste the complete {name} API key."));
    }
    let key = key.to_owned();
    credential(account, move |entry| {
        entry
            .set_password(&key)
            .map_err(|_| STORE_ERROR.to_string())
    })
    .await
}

#[tauri::command]
pub async fn forget_api_key(provider: String) -> Result<(), String> {
    credential(account(&provider)?.0, |entry| {
        match entry.delete_credential() {
            Ok(()) | Err(KeyError::NoEntry) => Ok(()),
            Err(_) => Err(STORE_ERROR.into()),
        }
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_known_providers_have_a_key() {
        assert_eq!(account("openai").unwrap().0, "openai-api");
        assert_eq!(account("gemini").unwrap().0, "gemini-api");
        for other in ["connections-vault", "claude-sdk", "codex-sdk", ""] {
            assert!(account(other).is_err(), "{other}");
        }
    }
}
