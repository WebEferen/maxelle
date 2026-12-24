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

/// Added without a new version, so an older app still opens the database.
const MEETINGS: &str = "
    CREATE TABLE IF NOT EXISTS meeting_lines (
        meeting TEXT NOT NULL,
        seq INTEGER NOT NULL,
        at_ms INTEGER NOT NULL,
        end_ms INTEGER NOT NULL,
        side TEXT NOT NULL,
        text TEXT NOT NULL,
        PRIMARY KEY (meeting, seq)
    );
";
/// How many lines of a transcript one call gives.
const PAGE: usize = 500;

/// One stretch of speech in a meeting, as text. The sound it came from is not kept anywhere.
#[derive(Serialize, serde::Deserialize)]
pub struct MeetingLine {
    pub seq: i64,
    /// Milliseconds since the meeting started.
    pub at: i64,
    pub end: i64,
    pub side: String,
    pub text: String,
    /// Who said it, when a bot in the meeting knows.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub speaker: Option<String>,
}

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
        migration.execute_batch(MEETINGS)?;
        let speakers: bool = migration.query_row(
            "SELECT COUNT(*) FROM pragma_table_info('meeting_lines') WHERE name='speaker'",
            [],
            |row| row.get::<_, i64>(0).map(|count| count > 0),
        )?;
        if !speakers {
            migration.execute_batch("ALTER TABLE meeting_lines ADD COLUMN speaker TEXT")?;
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

    pub fn add_meeting_line(&self, meeting: &str, line: &MeetingLine) -> Result<(), String> {
        self.connection()?
            .execute(
                "INSERT OR IGNORE INTO meeting_lines (meeting, seq, at_ms, end_ms, side, text, speaker)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![
                    meeting,
                    line.seq,
                    line.at,
                    line.end,
                    line.side,
                    line.text,
                    line.speaker
                ],
            )
            .map_err(db_error)?;
        Ok(())
    }

    /// The lines after the given number, oldest first, a page at a time.
    pub fn meeting_lines(&self, meeting: &str, after: i64) -> Result<Vec<MeetingLine>, String> {
        let connection = self.connection()?;
        let mut query = connection
            .prepare(
                "SELECT seq, at_ms, end_ms, side, text, speaker FROM meeting_lines
                 WHERE meeting=?1 AND seq>?2 ORDER BY seq LIMIT ?3",
            )
            .map_err(db_error)?;
        let rows = query
            .query_map(params![meeting, after, PAGE as i64], |row| {
                Ok(MeetingLine {
                    seq: row.get(0)?,
                    at: row.get(1)?,
                    end: row.get(2)?,
                    side: row.get(3)?,
                    text: row.get(4)?,
                    speaker: row.get(5)?,
                })
            })
            .map_err(db_error)?;
        rows.collect::<Result<_, _>>().map_err(db_error)
    }

    pub fn forget_meeting(&self, meeting: &str) -> Result<(), String> {
        self.connection()?
            .execute("DELETE FROM meeting_lines WHERE meeting=?1", [meeting])
            .map_err(db_error)?;
        Ok(())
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
    fn a_transcript_from_before_speakers_stays_and_takes_them() {
        let path = std::env::temp_dir().join(format!("maxelle-speakers-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let old = Connection::open(&path).unwrap();
        old.execute_batch(SCHEMA).unwrap();
        old.execute_batch(MEETINGS).unwrap();
        old.execute_batch("INSERT INTO meeting_lines VALUES ('m', 1, 0, 1, 'others', 'old')")
            .unwrap();
        drop(old);
        let store = Store::open(&path).unwrap();
        let said = MeetingLine {
            seq: 2,
            at: 2,
            end: 3,
            side: "others".into(),
            text: "new".into(),
            speaker: Some("Ana".into()),
        };
        store.add_meeting_line("m", &said).unwrap();
        store.add_meeting_line("m", &said).unwrap();
        let lines = store.meeting_lines("m", 0).unwrap();
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0].speaker, None);
        assert_eq!(lines[1].speaker.as_deref(), Some("Ana"));
        drop(store);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn a_transcript_grows_is_read_in_order_and_can_be_forgotten() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let line = |seq| MeetingLine {
            seq,
            at: seq * 1000,
            end: seq * 1000 + 500,
            side: "others".into(),
            text: format!("Line {seq}'; DROP TABLE workspace; --"),
            speaker: None,
        };
        for seq in [1, 2, 3] {
            store.add_meeting_line("m", &line(seq)).unwrap();
        }
        store.add_meeting_line("other", &line(1)).unwrap();
        let after = store.meeting_lines("m", 1).unwrap();
        assert_eq!(after.iter().map(|l| l.seq).collect::<Vec<_>>(), [2, 3]);
        assert_eq!(after[0].text, line(2).text);
        store.forget_meeting("m").unwrap();
        assert!(store.meeting_lines("m", 0).unwrap().is_empty());
        assert_eq!(store.meeting_lines("other", 0).unwrap().len(), 1);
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
