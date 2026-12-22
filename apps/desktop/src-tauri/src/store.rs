use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::Serialize;
use serde_json::Value;
use std::io;
use std::path::Path;
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

#[derive(Serialize)]
pub struct Snapshot {
    revision: i64,
    workspace: Option<Value>,
}

#[derive(Serialize)]
pub struct Saved {
    revision: i64,
}

pub struct Store(Mutex<Connection>);

const SCHEMA: &str = "
    CREATE TABLE IF NOT EXISTS workspace (
        id INTEGER PRIMARY KEY CHECK(id = 1),
        revision INTEGER NOT NULL CHECK(revision > 0),
        payload TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS delivered_reminders (
        id TEXT PRIMARY KEY NOT NULL
    );
    PRAGMA user_version=1;
";

impl Store {
    pub fn open(path: &Path) -> Result<Self, Box<dyn std::error::Error>> {
        let mut connection = Connection::open(path)?;
        connection.busy_timeout(Duration::from_secs(5))?;
        let migration = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let version: u32 = migration.pragma_query_value(None, "user_version", |row| row.get(0))?;
        match version {
            0 => migration.execute_batch(SCHEMA)?,
            1 => (),
            _ => {
                return Err(
                    io::Error::other("Maxelle requires a newer app for this database").into(),
                )
            }
        }
        migration.commit()?;
        Ok(Self(Mutex::new(connection)))
    }

    fn connection(&self) -> Result<MutexGuard<'_, Connection>, String> {
        self.0.lock().map_err(|_| "database_unavailable".into())
    }

    pub fn load(&self) -> Result<Snapshot, String> {
        let row: Option<(i64, String)> = self
            .connection()?
            .query_row(
                "SELECT revision, payload FROM workspace WHERE id=1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(db_error)?;
        match row {
            Some((revision, payload)) => Ok(Snapshot {
                revision,
                workspace: Some(serde_json::from_str(&payload).map_err(|_| "invalid_workspace")?),
            }),
            None => Ok(Snapshot {
                revision: 0,
                workspace: None,
            }),
        }
    }

    pub fn save(&self, expected_revision: i64, workspace: Value) -> Result<Saved, String> {
        if !workspace.is_object() || !(0..9_007_199_254_740_991).contains(&expected_revision) {
            return Err("invalid_workspace".into());
        }
        let payload = serde_json::to_string(&workspace).map_err(|_| "invalid_workspace")?;
        if payload.len() > 32 * 1024 * 1024 {
            return Err("workspace_too_large".into());
        }
        let revision = expected_revision + 1;
        let connection = self.connection()?;
        // A single statement is the compare-and-swap, including between two OS processes.
        let changed = if expected_revision == 0 {
            connection.execute(
                "INSERT INTO workspace (id, revision, payload) VALUES (1, 1, ?1)
                 ON CONFLICT(id) DO NOTHING",
                [&payload],
            )
        } else {
            connection.execute(
                "UPDATE workspace SET revision=?1, payload=?2 WHERE id=1 AND revision=?3",
                params![revision, payload, expected_revision],
            )
        }
        .map_err(db_error)?;
        if changed != 1 {
            return Err("revision_conflict".into());
        }
        Ok(Saved { revision })
    }

    pub fn deliver<F>(&self, id: &str, show: F) -> Result<bool, String>
    where
        F: FnOnce() -> Result<(), String>,
    {
        if id.trim().is_empty() || id.len() > 1024 {
            return Err("invalid_reminder".into());
        }
        // Claim before calling the OS so a crash after delivery cannot cause duplicates.
        let connection = self.connection()?;
        let claimed = connection
            .execute(
                "INSERT INTO delivered_reminders (id) VALUES (?1) ON CONFLICT(id) DO NOTHING",
                [id],
            )
            .map_err(db_error)?;
        if claimed == 0 {
            return Ok(false);
        }
        if let Err(failure) = show() {
            connection
                .execute("DELETE FROM delivered_reminders WHERE id=?1", [id])
                .map_err(db_error)?;
            return Err(failure);
        }
        Ok(true)
    }
}

fn db_error(_: rusqlite::Error) -> String {
    "database_unavailable".into()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn concurrent_drafts_cannot_silently_overwrite() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        assert_eq!(store.load().unwrap().revision, 0);
        assert!(store.load().unwrap().workspace.is_none());
        assert_eq!(store.save(0, json!({"tasks": []})).unwrap().revision, 1);
        assert_eq!(store.save(0, json!({})).err().unwrap(), "revision_conflict");
        assert_eq!(store.save(1, json!({"tasks": [1]})).unwrap().revision, 2);
        assert_eq!(store.save(1, json!({})).err().unwrap(), "revision_conflict");
        assert_eq!(store.load().unwrap().workspace, Some(json!({"tasks": [1]})));
    }

    #[test]
    fn notification_can_retry_a_delivery_error_and_deduplicates_success() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        assert!(store
            .deliver("task/now", || Err("try_again".into()))
            .is_err());
        assert!(store.deliver("task/now", || Ok(())).unwrap());
        assert!(!store.deliver("task/now", || panic!("duplicate")).unwrap());
        assert!(store.deliver("task/new-time", || Ok(())).unwrap());
    }
}
