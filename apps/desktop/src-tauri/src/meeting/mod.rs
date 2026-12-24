//! Notes of a meeting from the sound of this computer: the microphone is the person, what the
//! computer plays is everybody else. The sound stays in memory, the text is saved as it grows.
mod backlog;
mod capture;
mod segment;
#[cfg(target_os = "macos")]
mod tap;

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, SyncSender};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::store::{MeetingLine, Store};
use crate::{runtime, voice};
use backlog::{Backlog, Failure};
use capture::Capture;
use segment::{Cutter, Piece, Side};

/// A meeting that was forgotten open ends here.
const LONGEST: Duration = Duration::from_secs(4 * 60 * 60);
/// Zeros only for this long mean a muted microphone or a permission that was not given.
const MUTE_AFTER: Duration = Duration::from_secs(60);
const DEAD_AFTER: Duration = Duration::from_secs(5);
const CHECK: Duration = Duration::from_secs(2);
const UNAVAILABLE: &str = "Meeting notes stopped working. Restart the application.";
const NOT_RECORDING: &str = "This meeting is not being recorded.";

pub enum Message {
    Sound(Side, Vec<i16>),
    Fault(Side),
    Pause,
    Resume,
    Stop,
}

#[derive(Clone, Copy, PartialEq, Debug, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    Recording,
    Paused,
    /// Stopped, with speech still waiting to be written down.
    Finishing,
    Done,
}

#[derive(Clone, Copy, PartialEq, Debug, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Heard {
    Ok,
    Silent,
    Missing,
}

#[derive(Serialize, Debug)]
pub struct Status {
    id: String,
    phase: Phase,
    /// Since the start, pauses included.
    seconds: u64,
    /// The number of the newest line.
    last: i64,
    /// Seconds of speech that still wait.
    behind: u64,
    /// Seconds since anybody was heard.
    quiet: u64,
    you: Heard,
    others: Heard,
    /// The speech model fails at the moment and is tried again.
    trouble: bool,
}

struct State {
    phase: Phase,
    /// Where the clock stopped.
    ended: Option<Duration>,
    last: i64,
    spoke: Instant,
    you: Heard,
    others: Heard,
    trouble: bool,
}

struct Shared {
    started: Instant,
    state: Mutex<State>,
    backlog: Backlog,
    /// The recorder thread has let go of the devices.
    released: AtomicBool,
}

impl Shared {
    fn new() -> Arc<Self> {
        let started = Instant::now();
        Arc::new(Self {
            started,
            state: Mutex::new(State {
                phase: Phase::Recording,
                ended: None,
                last: 0,
                spoke: started,
                you: Heard::Ok,
                others: Heard::Ok,
                trouble: false,
            }),
            backlog: Backlog::new(backlog::MOST),
            released: AtomicBool::new(false),
        })
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn status(&self, id: &str) -> Status {
        let behind = self.backlog.seconds_waiting();
        let state = self.state();
        Status {
            id: id.into(),
            phase: state.phase,
            seconds: state
                .ended
                .unwrap_or_else(|| self.started.elapsed())
                .as_secs(),
            last: state.last,
            behind,
            quiet: match state.phase {
                Phase::Recording => state.spoke.elapsed().as_secs(),
                _ => 0,
            },
            you: state.you,
            others: state.others,
            trouble: state.trouble,
        }
    }
}

struct Session {
    control: SyncSender<Message>,
    shared: Arc<Shared>,
}

#[derive(Default)]
pub struct Meetings {
    sessions: Mutex<HashMap<String, Session>>,
    /// Held while a start waits for the devices, so the menus never wait with it.
    starting: Mutex<()>,
}

impl Meetings {
    fn sessions(&self) -> MutexGuard<'_, HashMap<String, Session>> {
        self.sessions
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn live(sessions: &HashMap<String, Session>) -> Option<(&String, &Session)> {
        sessions.iter().find(|(_, session)| {
            matches!(
                session.shared.state().phase,
                Phase::Recording | Phase::Paused
            )
        })
    }
}

/// Opens one source. A seam, so the recorder is tested with made up sound.
type Open = fn(Side, &SyncSender<Message>) -> Option<Capture>;

fn devices(side: Side, sink: &SyncSender<Message>) -> Option<Capture> {
    match side {
        Side::You => capture::microphone(sink),
        Side::Others => capture::computer(sink),
    }
}

struct Source {
    side: Side,
    open: Option<Capture>,
    cutter: Cutter,
    last: Instant,
    opened: Instant,
    /// Anything but exact zeros arrived.
    sounded: bool,
}

impl Source {
    fn new(side: Side) -> Self {
        Self {
            side,
            open: None,
            cutter: Cutter::new(side),
            last: Instant::now(),
            opened: Instant::now(),
            sounded: false,
        }
    }

    fn start(&mut self, open: Open, sink: &SyncSender<Message>) {
        self.open = None;
        self.open = open(self.side, sink);
        self.last = Instant::now();
        self.opened = Instant::now();
    }

    fn heard(&self) -> Heard {
        match &self.open {
            None => Heard::Missing,
            Some(_) if !self.sounded && self.opened.elapsed() > MUTE_AFTER => Heard::Silent,
            Some(_) => Heard::Ok,
        }
    }
}

/// Owns the devices, which must stay on one thread, and cuts their sound into pieces.
fn record(
    rx: Receiver<Message>,
    sink: SyncSender<Message>,
    shared: Arc<Shared>,
    open: Open,
    ready: mpsc::Sender<bool>,
    changed: impl Fn(Phase),
) {
    let mut sources = [Source::new(Side::You), Source::new(Side::Others)];
    for source in &mut sources {
        source.start(open, &sink);
        // Without the person's own voice there is nothing to start.
        if source.side == Side::You && source.open.is_none() {
            let _ = ready.send(false);
            return;
        }
    }
    {
        let mut state = shared.state();
        state.others = sources[1].heard();
    }
    // The start gave up waiting for the permission, so nobody could stop this recording.
    if ready.send(true).is_err() {
        return;
    }
    let mut pieces: Vec<Piece> = Vec::new();
    let mut paused = false;
    let mut checked = Instant::now();
    let mut devices = (capture::input(), capture::output());
    loop {
        let message = rx.recv_timeout(Duration::from_millis(200));
        let now = shared.started.elapsed().as_millis() as u64;
        match message {
            Ok(Message::Sound(side, sound)) if !paused => {
                let source = &mut sources[side as usize];
                source.last = Instant::now();
                source.sounded |= sound.iter().any(|&s| s != 0);
                if source.cutter.push(&sound, now, &mut pieces) {
                    shared.state().spoke = Instant::now();
                }
            }
            Ok(Message::Sound(..)) => {}
            Ok(Message::Fault(side)) => {
                if !paused {
                    sources[side as usize].start(open, &sink);
                }
            }
            Ok(Message::Pause) if !paused => {
                paused = true;
                for source in &mut sources {
                    source.open = None;
                    source.cutter.flush(&mut pieces);
                }
                shared.state().phase = Phase::Paused;
                changed(Phase::Paused);
            }
            Ok(Message::Resume) if paused => {
                paused = false;
                for source in &mut sources {
                    source.start(open, &sink);
                }
                let mut state = shared.state();
                state.phase = Phase::Recording;
                state.spoke = Instant::now();
                drop(state);
                changed(Phase::Recording);
            }
            Ok(Message::Pause | Message::Resume) => {}
            Ok(Message::Stop) | Err(RecvTimeoutError::Disconnected) => break,
            Err(RecvTimeoutError::Timeout) => {}
        }
        if shared.started.elapsed() > LONGEST {
            break;
        }
        for source in &mut sources {
            source.cutter.idle(now, &mut pieces);
        }
        for piece in pieces.drain(..) {
            shared.backlog.push(piece);
        }
        if !paused && checked.elapsed() >= CHECK {
            checked = Instant::now();
            let now_on = (capture::input(), capture::output());
            for source in &mut sources {
                let moved = match source.side {
                    Side::You => now_on.0 != devices.0,
                    Side::Others => now_on.1 != devices.1,
                };
                let dead = source.open.as_ref().is_some_and(|open| open.continuous)
                    && source.last.elapsed() > DEAD_AFTER;
                if moved || dead {
                    source.start(open, &sink);
                }
            }
            devices = now_on;
            let mut state = shared.state();
            state.you = sources[0].heard();
            state.others = sources[1].heard();
        }
    }
    for source in &mut sources {
        source.open = None;
        source.cutter.flush(&mut pieces);
    }
    for piece in pieces {
        shared.backlog.push(piece);
    }
    {
        let mut state = shared.state();
        state.phase = Phase::Finishing;
        state.ended = Some(shared.started.elapsed());
    }
    shared.released.store(true, Ordering::Release);
    shared.backlog.close();
    changed(Phase::Finishing);
}

fn write(
    shared: &Shared,
    unit: Duration,
    hear: impl FnMut(&Piece) -> Result<String, Failure>,
    mut save: impl FnMut(i64, &MeetingLine) -> bool,
) {
    let mut seq = 0;
    shared.backlog.work(
        unit,
        hear,
        |line| {
            seq += 1;
            let line = MeetingLine {
                seq,
                at: line.from as i64,
                end: line.to as i64,
                side: line.side.name().into(),
                text: line.text.chars().take(2000).collect(),
                speaker: None,
            };
            if save(seq, &line) {
                shared.state().last = seq;
            }
        },
        |trouble| shared.state().trouble = trouble,
    );
    shared.state().phase = Phase::Done;
}

fn wav(samples: &[i16]) -> Vec<u8> {
    voice::wav(samples, segment::RATE as u32)
}

fn known(id: &str) -> Result<(), String> {
    let fine = !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'));
    fine.then_some(()).ok_or_else(|| "Unknown meeting.".into())
}

fn begin(app: &AppHandle, id: String, language: String) -> Result<Status, String> {
    let meetings = app.state::<Meetings>();
    let Ok(_starting) = meetings.starting.try_lock() else {
        return Err("A meeting is being started.".into());
    };
    let mut sessions = meetings.sessions();
    if Meetings::live(&sessions).is_some() {
        return Err("Another meeting is being recorded. Stop it first.".into());
    }
    if sessions.contains_key(&id) {
        return Err("This meeting was recorded already.".into());
    }
    sessions.retain(|_, session| session.shared.state().phase != Phase::Done);
    drop(sessions);
    let shared = Shared::new();
    let (control, rx) = mpsc::sync_channel(256);
    let (ready, opened) = mpsc::channel();
    let mark = app.clone();
    let recorder = (rx, control.clone(), shared.clone());
    thread::Builder::new()
        .name("maxelle-meeting".into())
        .spawn(move || {
            let (rx, sink, shared) = recorder;
            record(rx, sink, shared, devices, ready, |phase| {
                crate::focus::meeting(&mark, phase == Phase::Recording || phase == Phase::Paused);
            });
        })
        .map_err(|_| UNAVAILABLE)?;
    // The first time the system asks for a permission, and waits for the answer.
    if opened.recv_timeout(Duration::from_secs(120)) != Ok(true) {
        return Err(
            "Could not record the microphone. Check it and the system permissions, then try again."
                .into(),
        );
    }
    let writer = (app.clone(), shared.clone(), id.clone());
    thread::Builder::new()
        .name("maxelle-meeting-text".into())
        .spawn(move || {
            let (app, shared, id) = writer;
            write(
                &shared,
                Duration::from_secs(1),
                |piece| {
                    let heard = tauri::async_runtime::block_on(runtime::hear(
                        app.clone(),
                        wav(&piece.samples),
                        &language,
                    ));
                    heard.map_err(|error| {
                        if error == runtime::NO_SPEECH {
                            Failure::Nothing
                        } else {
                            Failure::Broken
                        }
                    })
                },
                |_, line| app.state::<Store>().add_meeting_line(&id, line).is_ok(),
            );
        })
        .map_err(|_| {
            let _ = control.try_send(Message::Stop);
            UNAVAILABLE
        })?;
    tauri::async_runtime::spawn(runtime::wake_hearing(app.clone()));
    let status = shared.status(&id);
    meetings.sessions().insert(id, Session { control, shared });
    crate::focus::meeting(app, true);
    Ok(status)
}

#[tauri::command]
pub async fn meeting_start(app: AppHandle, id: String, language: String) -> Result<Status, String> {
    known(&id)?;
    // Only the model on this computer: the system recognizer needs a file of the sound.
    if !voice::bundled(&language) || !runtime::can_hear(&app) {
        return Err(
            "Meeting notes need the speech model of this computer, and it does not know this language."
                .into(),
        );
    }
    tauri::async_runtime::spawn_blocking(move || begin(&app, id, language))
        .await
        .map_err(|_| UNAVAILABLE.to_string())?
}

fn tell(app: &AppHandle, id: &str, message: Message) -> Result<Status, String> {
    let meetings = app.state::<Meetings>();
    let (control, shared) = {
        let sessions = meetings.sessions();
        let session = sessions.get(id).ok_or(NOT_RECORDING)?;
        (session.control.clone(), session.shared.clone())
    };
    let wanted = match message {
        Message::Pause => Some(Phase::Paused),
        Message::Resume => Some(Phase::Recording),
        _ => None,
    };
    // A meeting that already stopped has no recorder to tell.
    if control.send(message).is_ok() {
        for _ in 0..100 {
            let phase = shared.state().phase;
            let there = match wanted {
                Some(wanted) => phase == wanted,
                None => matches!(phase, Phase::Finishing | Phase::Done),
            };
            if there {
                break;
            }
            thread::sleep(Duration::from_millis(20));
        }
    }
    Ok(shared.status(id))
}

async fn told(app: AppHandle, id: String, message: Message) -> Result<Status, String> {
    tauri::async_runtime::spawn_blocking(move || tell(&app, &id, message))
        .await
        .map_err(|_| UNAVAILABLE.to_string())?
}

#[tauri::command]
pub async fn meeting_pause(app: AppHandle, id: String) -> Result<Status, String> {
    told(app, id, Message::Pause).await
}

#[tauri::command]
pub async fn meeting_resume(app: AppHandle, id: String) -> Result<Status, String> {
    told(app, id, Message::Resume).await
}

#[tauri::command]
pub async fn meeting_stop(app: AppHandle, id: String) -> Result<Status, String> {
    told(app, id, Message::Stop).await
}

/// The state of one meeting, or without an id the one that is being recorded or written down.
#[tauri::command]
pub async fn meeting_state(app: AppHandle, id: Option<String>) -> Option<Status> {
    let meetings = app.state::<Meetings>();
    let sessions = meetings.sessions();
    match id {
        Some(id) => sessions.get(&id).map(|session| session.shared.status(&id)),
        None => Meetings::live(&sessions)
            .or_else(|| {
                sessions
                    .iter()
                    .find(|(_, s)| s.shared.state().phase == Phase::Finishing)
            })
            .map(|(id, session)| session.shared.status(id)),
    }
}

#[tauri::command]
pub async fn meeting_lines(
    app: AppHandle,
    id: String,
    after: i64,
) -> Result<Vec<MeetingLine>, String> {
    known(&id)?;
    tauri::async_runtime::spawn_blocking(move || app.state::<Store>().meeting_lines(&id, after))
        .await
        .map_err(|_| UNAVAILABLE.to_string())?
}

/// Keeps the lines a bot in a meeting wrote down. A line already kept stays as it is.
#[tauri::command]
pub async fn meeting_keep(
    app: AppHandle,
    id: String,
    lines: Vec<MeetingLine>,
) -> Result<(), String> {
    known(&id)?;
    let fits = lines.len() <= 500
        && lines.iter().all(|line| {
            line.seq > 0
                && line.side == "others"
                && line.text.chars().count() <= 2000
                && line
                    .speaker
                    .as_ref()
                    .is_some_and(|name| name.chars().count() <= 80)
        });
    if !fits {
        return Err("The lines of this meeting are not valid.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let store = app.state::<Store>();
        lines
            .iter()
            .try_for_each(|line| store.add_meeting_line(&id, line))
    })
    .await
    .map_err(|_| UNAVAILABLE.to_string())?
}

/// Stops the meeting when it still runs and deletes its text.
#[tauri::command]
pub async fn meeting_forget(app: AppHandle, id: String) -> Result<(), String> {
    known(&id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let session = app.state::<Meetings>().sessions().remove(&id);
        if let Some(session) = session {
            session.shared.backlog.discard();
            let _ = session.control.send(Message::Stop);
            crate::focus::meeting(&app, recording(&app));
        }
        app.state::<Store>().forget_meeting(&id)
    })
    .await
    .map_err(|_| UNAVAILABLE.to_string())?
}

pub fn recording(app: &AppHandle) -> bool {
    app.try_state::<Meetings>()
        .is_some_and(|meetings| Meetings::live(&meetings.sessions()).is_some())
}

/// The stop in the tray and in the menu of the floating head.
pub fn stop(app: &AppHandle) {
    let id = Meetings::live(&app.state::<Meetings>().sessions()).map(|(id, _)| id.clone());
    if let Some(id) = id {
        let app = app.clone();
        thread::spawn(move || tell(&app, &id, Message::Stop));
    }
}

/// The app quits: the devices are released before it does.
pub fn shut(app: &AppHandle) {
    let Some(meetings) = app.try_state::<Meetings>() else {
        return;
    };
    for session in meetings.sessions().values() {
        let _ = session.control.try_send(Message::Stop);
        for _ in 0..25 {
            if session.shared.released.load(Ordering::Acquire) {
                break;
            }
            thread::sleep(Duration::from_millis(20));
        }
    }
}

#[cfg(test)]
mod tests;
