//! The renderer can access only the bundled Maxelle service and the routes below.
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{redirect::Policy, Client, Method};
use serde_json::Value;
use std::collections::VecDeque;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

const PORT: u16 = 47831;
const ORIGIN: &str = "http://127.0.0.1:47831";
const PORT_IN_USE: &[u8] = b"MAXELLE_RUNTIME_PORT_IN_USE";
const CONTROL: &str = "/v1/control";
const READY: &[u8] = b"MAXELLE_RUNTIME_READY";
const MAX_REQUEST: usize = 1024 * 1024;
const MAX_RESPONSE: usize = 4 * 1024 * 1024;
const SYNC: &str = "/v1/account/sync";
const DOCUMENTS: &str = "/v1/account/documents";
const DOCUMENTS_KEEP: &str = "/v1/account/documents-keep";
/// One pass moves whole documents, which takes longer than any other request.
const DOCUMENTS_TIMEOUT: Duration = Duration::from_secs(30 * 60);
// The runtime gives up on a silent model much sooner.
const REPLY_TIMEOUT: Duration = Duration::from_secs(11 * 60);
/// The apps and this host share one switch for signing in with a code from an email.
const CLOUD: &str = include_str!("../../../../packages/sync/cloud.ts");
const FILES: &str = "/v1/files";
const HEAR: &str = "/v1/voice/hear";
const LIVE_CALL: &str = "/v1/voice/live";
const PROJECT: &str = "/v1/project/";
const CODE: &str = "/v1/code/";
const CODE_CLONE: &str = "/v1/code/clone";
/// These two reach GitHub with a whole repository.
const CODE_SESSION: &str = "/v1/code/session";
const CODE_PUBLISH: &str = "/v1/code/publish";
/// An agent answers these, so they take the key of its provider.
const CODE_ASKS: [&str; 3] = [
    "/v1/code/review",
    "/v1/code/pull-read",
    "/v1/code/reply-draft",
];
const HIDDEN: &str = "/v1/hidden/";
const SOCIAL: &str = "/v1/social/";
const APPROVALS: &str = "/v1/approvals/";
const VISITS: &str = "/v1/visits/";
const PROVIDERS: &str = "/v1/providers";
const NOTIFY: &str = "/v1/account/notify";
const ACTIVITY: &str = "/v1/account/activity";
const CALENDAR: &str = "/v1/calendar/";
/// The whole workspace travels both ways.
const MAX_WORKSPACE: usize = 32 * 1024 * 1024;
const RETRY_WINDOW: Duration = Duration::from_secs(60);
const ALLOWED_ATTEMPTS: usize = 3;

pub struct IntegrationRuntime {
    process: Mutex<Process>,
    http: Client,
}

#[derive(Default)]
struct Process {
    child: Option<Child>,
    /// Lines for the child. None closes its input, which tells it to finish.
    input: Option<mpsc::Sender<Option<String>>>,
    recent_starts: VecDeque<Instant>,
    closing: bool,
}

impl IntegrationRuntime {
    pub fn new() -> Result<Self, reqwest::Error> {
        let http = Client::builder()
            .no_proxy()
            .redirect(Policy::none())
            .connect_timeout(Duration::from_secs(3))
            .timeout(Duration::from_secs(200))
            .build()?;
        Ok(Self {
            process: Mutex::new(Process::default()),
            http,
        })
    }

    pub fn resume_if_configured(app: AppHandle, data_dir: &Path) {
        // Opening the desktop alone should resume a previously initialized webhook listener.
        // On first launch the service remains lazy and starts on its first integration/model call.
        if data_dir
            .join("integrations")
            .join("integrations.sqlite3")
            .is_file()
        {
            tauri::async_runtime::spawn_blocking(move || {
                // A failed warm-up leaves the UI available. The next explicit request retries.
                let _ = app.state::<Self>().start(&app);
            });
        }
    }

    pub fn shutdown(&self) {
        if let Ok(mut process) = self.process.lock() {
            process.closing = true;
            process.stop_child();
        }
    }

    fn start(&self, app: &AppHandle) -> Result<String, String> {
        let state_directory = app
            .path()
            .app_data_dir()
            .map_err(|_| "Cannot find app data.")?
            .join("integrations");
        let mut process = self.process.lock().map_err(|_| "Runtime is unavailable.")?;
        if process.closing {
            return Err("Maxelle is closing.".into());
        }
        let alive = if let Some(child) = process.child.as_mut() {
            child
                .try_wait()
                .map_err(|_| "Cannot check the integration runtime.")?
                .is_none()
        } else {
            false
        };
        if !alive {
            process.stop_child();
            process
                .recent_starts
                .retain(|instant| instant.elapsed() < RETRY_WINDOW);
            if process.recent_starts.len() >= ALLOWED_ATTEMPTS {
                return Err(
                    "The integration runtime stopped repeatedly. Try again in a minute.".into(),
                );
            }
            process.recent_starts.push_back(Instant::now());
            if port_busy() {
                return Err(start_failed(""));
            }
            let runtime = runtime_assets(app)?;
            process.launch(app, &runtime, &state_directory)?;
        }

        // Credentials never cross the renderer boundary or the subprocess command line.
        let mut token_bytes = Vec::new();
        fs::File::open(state_directory.join("control-token"))
            .and_then(|file| file.take(1025).read_to_end(&mut token_bytes))
            .map_err(|_| "The integration runtime is missing its control credential.")?;
        let token = std::str::from_utf8(&token_bytes)
            .map_err(|_| "Invalid runtime credential.")?
            .trim();
        if token.len() != 64
            || !token
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return Err("Invalid runtime credential.".into());
        }
        Ok(token.to_owned())
    }
}

fn runtime_assets(app: &AppHandle) -> Result<PathBuf, String> {
    let packaged = app
        .path()
        .resource_dir()
        .map_err(|_| "Cannot find application resources.")?
        .join("runtime");
    if packaged.join("server.js").is_file() {
        return Ok(packaged);
    }
    // A development run has no platform bundle. Use the single known build-stage directory.
    #[cfg(debug_assertions)]
    {
        let staged = Path::new(env!("CARGO_MANIFEST_DIR")).join("../.runtime");
        if staged.join("server.js").is_file() {
            return Ok(staged);
        }
    }
    Err("The bundled integration runtime is missing. Rebuild or reinstall Maxelle.".into())
}

impl Process {
    fn stop_child(&mut self) {
        if let Some(mut child) = self.child.take() {
            // Closing the parent pipe lets the runtime clean up SDK children first.
            if let Some(input) = self.input.take() {
                let _ = input.send(None);
            }
            for _ in 0..60 {
                if matches!(child.try_wait(), Ok(Some(_))) {
                    return;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    fn launch(
        &mut self,
        app: &AppHandle,
        resources: &Path,
        state_dir: &Path,
    ) -> Result<(), String> {
        let mut command =
            Command::new(resources.join(if cfg!(windows) { "node.exe" } else { "node" }));
        command
            .arg(resources.join("server.js"))
            .current_dir(resources)
            .env("MAXELLE_INTEGRATIONS_DIR", state_dir)
            .env("MAXELLE_NATIVE_CHILD", "1")
            .env(
                "MAXELLE_CONTROL_BIN",
                std::env::current_exe().unwrap_or_default(),
            )
            .env(
                "MAXELLE_WEB_VIEW",
                if cfg!(any(target_os = "macos", windows)) {
                    "1"
                } else {
                    "0"
                },
            )
            .env_remove("NODE_OPTIONS")
            .env_remove("NODE_PATH")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000); // CREATE_NO_WINDOW
        }
        let mut child = command
            .spawn()
            .map_err(|_| "Could not start the bundled Node runtime.")?;
        // Over the pipe, because other processes can read arguments and the environment.
        let (input, lines) = mpsc::channel::<Option<String>>();
        if let Some(mut stdin) = child.stdin.take() {
            let key = super::provider::vault_key().unwrap_or_default();
            let _ = writeln!(stdin, "{key}");
            // A thread of its own, because a full pipe must not hold up the window.
            std::thread::spawn(move || {
                while let Ok(Some(line)) = lines.recv() {
                    if writeln!(stdin, "{line}").is_err() {
                        break;
                    }
                }
            });
        }
        self.input = Some(input.clone());
        let output = child.stdout.take();
        let errors = child.stderr.take();
        self.child = Some(child);
        let captured = Arc::new(Mutex::new(Vec::new()));
        if let Some(errors) = errors {
            let captured = captured.clone();
            std::thread::spawn(move || drain_stderr(errors, captured));
        }
        let app = app.clone();
        let (ready_tx, ready_rx) = mpsc::sync_channel(1);
        let reader = std::thread::Builder::new()
            .name("maxelle-runtime-readiness".into())
            .spawn(move || {
                if let Some(output) = output {
                    let mut stream = BufReader::new(output);
                    let mut line = Vec::new();
                    // Only the fixed, first stdout line from this child establishes readiness.
                    let first = (&mut stream).take(64).read_until(b'\n', &mut line);
                    if first.is_ok()
                        && line
                            .strip_suffix(b"\n")
                            .map(|v| v.strip_suffix(b"\r").unwrap_or(v))
                            == Some(READY)
                    {
                        let _ = ready_tx.send(());
                    }
                    drop(ready_tx);
                    // Every later line asks for something in the web view.
                    for line in stream.lines() {
                        let Ok(line) = line else { break };
                        let Ok(request) = serde_json::from_str::<Value>(&line) else {
                            continue;
                        };
                        let id = request["id"].clone();
                        let input = input.clone();
                        super::web_view::serve(
                            &app,
                            request,
                            Box::new(move |answer| {
                                let line = match answer {
                                    Ok(value) => serde_json::json!({ "id": id, "value": value }),
                                    Err(error) => serde_json::json!({ "id": id, "error": error }),
                                };
                                let _ = input.send(Some(line.to_string()));
                            }),
                        );
                    }
                }
            });
        if reader.is_err() || ready_rx.recv_timeout(Duration::from_secs(12)).is_err() {
            self.stop_child();
            let stderr = captured
                .lock()
                .ok()
                .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
                .unwrap_or_default();
            return Err(start_failed(&stderr));
        }
        Ok(())
    }
}

fn drain_stderr(mut errors: impl Read, captured: Arc<Mutex<Vec<u8>>>) {
    let mut buf = [0u8; 512];
    while let Ok(read) = errors.read(&mut buf) {
        if read == 0 {
            break;
        }
        if let Ok(mut held) = captured.lock() {
            held.extend_from_slice(&buf[..read]);
            if held.len() > 4096 {
                let extra = held.len() - 4096;
                held.drain(..extra);
            }
        }
    }
}

fn port_busy() -> bool {
    TcpStream::connect_timeout(
        &SocketAddr::from(([127, 0, 0, 1], PORT)),
        Duration::from_millis(200),
    )
    .is_ok()
}

fn start_failed(stderr: &str) -> String {
    let taken = port_busy()
        || stderr
            .as_bytes()
            .windows(PORT_IN_USE.len())
            .any(|window| window == PORT_IN_USE)
        || stderr.contains("EADDRINUSE")
        || stderr.contains("address already in use");
    if taken {
        "Cannot start the integration runtime because port 47831 is already in use. Close the other copy of Maxelle, or the program using that port, and try again.".into()
    } else {
        "Cannot start the integration runtime.".into()
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        self.stop_child();
    }
}

fn email_sign_in(source: &str) -> bool {
    source
        .lines()
        .any(|line| line == "export const emailSignIn: boolean = true;")
}

/// The sign-in steps carry these texts and nothing else.
fn validate_sign_in_request(path: &str, body: Option<&Value>) -> Result<(), String> {
    let names: &[&str] = match path {
        "/v1/account/sign-in" => &["provider"],
        "/v1/account/email" => &["email"],
        "/v1/account/otp" => &["code", "password"],
        "/v1/account/password" => &["email", "password"],
        _ => return Ok(()),
    };
    let fields = body.and_then(Value::as_object);
    match fields {
        Some(fields)
            if fields.len() == names.len()
                && names
                    .iter()
                    .all(|name| fields.get(*name).is_some_and(Value::is_string)) =>
        {
            Ok(())
        }
        _ => Err("The sign-in request contains unsupported fields.".into()),
    }
}

/// The renderer names documents and what the person did to them. Nothing else passes.
fn validate_documents_request(path: &str, body: &Value) -> Result<(), String> {
    let only = |value: &Value, names: &[&str]| {
        value
            .as_object()
            .is_some_and(|fields| fields.keys().all(|key| names.contains(&key.as_str())))
    };
    let valid = if path == DOCUMENTS_KEEP {
        only(body, &["ticket", "applied"])
            && body["ticket"].is_string()
            && body.get("applied").is_none_or(Value::is_boolean)
    } else {
        only(
            body,
            &[
                "documents",
                "holds",
                "deleted",
                "edited",
                "fetch",
                "answers",
            ],
        ) && body["holds"].is_array()
            && body
                .get("answers")
                .is_none_or(|answers| only(answers, &["remove", "keep"]))
            && body["documents"].as_array().is_some_and(|documents| {
                documents.iter().all(|document| {
                    only(
                        document,
                        &[
                            "id",
                            "title",
                            "file",
                            "stays",
                            "images",
                            "access",
                            "anonymised",
                            "source",
                            "at",
                            "by",
                            "roomId",
                        ],
                    ) && only(&document["file"], &["id", "name"])
                })
            })
    };
    if valid {
        Ok(())
    } else {
        Err("The documents request contains unsupported fields.".into())
    }
}

fn route(method: &str, path: &str) -> Option<Method> {
    if path.len() > 256 {
        return None;
    }
    let parts: Vec<_> = path.split('/').collect();
    let valid_id = |id: &str| {
        let alnum = |b: u8| b.is_ascii_lowercase() || b.is_ascii_digit();
        id.len() <= 63
            && id.bytes().next().is_some_and(alnum)
            && id.bytes().all(|b| alnum(b) || matches!(b, b'_' | b'-'))
    };
    match (method, parts.as_slice()) {
        ("GET", ["", "v1", "accounts", "limits"]) => Some(Method::GET),
        ("GET", ["", "v1", "social"]) => Some(Method::GET),
        ("POST", ["", "v1", "calendar", step]) if calendar_fields(step).is_some() => {
            Some(Method::POST)
        }
        ("GET", ["", "v1", "approvals"]) => Some(Method::GET),
        ("POST", ["", "v1", "approvals", step]) if approval_fields(step).is_some() => {
            Some(Method::POST)
        }
        ("POST", ["", "v1", "social", step]) if social_fields(step).is_some() => Some(Method::POST),
        ("GET", ["", "v1", "visits"]) => Some(Method::GET),
        ("POST", ["", "v1", "visits", step]) if visit_fields(step).is_some() => Some(Method::POST),
        ("GET", ["", "v1", "integrations" | "inbox" | "accounts" | "account"]) => Some(Method::GET),
        ("POST", ["", "v1", "integrations" | "assist" | "control"]) => Some(Method::POST),
        ("POST", ["", "v1", "integrations", "find" | "access" | "program"]) => Some(Method::POST),
        ("POST", ["", "v1", "models", "reply" | "list"]) => Some(Method::POST),
        ("POST", ["", "v1", "files"]) => Some(Method::POST),
        ("GET", ["", "v1", "hidden", id]) if valid_id(id) => Some(Method::GET),
        ("POST", ["", "v1", "hidden", id]) if valid_id(id) => Some(Method::POST),
        ("DELETE", ["", "v1", "hidden", id]) if valid_id(id) => Some(Method::DELETE),
        ("POST", ["", "v1", "voice", "wake" | "say" | "live"]) => Some(Method::POST),
        ("GET", ["", "v1", "local", "models"]) => Some(Method::GET),
        ("POST", ["", "v1", "local", "models", id]) if valid_id(id) => Some(Method::POST),
        ("POST", ["", "v1", "local", "ollama" | "privacy"]) => Some(Method::POST),
        ("GET", ["", "v1", "files", id]) if valid_id(id) => Some(Method::GET),
        ("GET", ["", "v1", "files", id, "look"]) if valid_id(id) => Some(Method::GET),
        ("DELETE", ["", "v1", "files", id]) if valid_id(id) => Some(Method::DELETE),
        ("POST", ["", "v1", "files", id, "open" | "reveal"]) if valid_id(id) => Some(Method::POST),
        (
            "POST",
            ["", "v1", "accounts", "codex-sdk" | "claude-sdk", "login" | "cancel" | "logout" | "use"],
        ) => Some(Method::POST),
        ("POST", ["", "v1", "account", "email" | "otp" | "password"]) if email_sign_in(CLOUD) => {
            Some(Method::POST)
        }
        (
            "POST",
            ["", "v1", "account", "sign-in" | "cancel" | "reveal" | "code" | "sync" | "keep" | "file" | "leave" | "erase"
            | "documents" | "documents-keep" | "delete" | "keys-on" | "keys-off" | "work-on"
            | "work-off" | "checkout" | "credits" | "minutes" | "portal" | "notify" | "activity"
            | "meeting" | "look" | "refresh"],
        ) => Some(Method::POST),
        (
            "POST",
            ["", "v1", "cloud", "status" | "start" | "stop" | "erase" | "view" | "take" | "give" | "input"
            | "disconnect"],
        ) => Some(Method::POST),
        ("POST", ["", "v1", "project", step]) if super::project::fields(step).is_some() => {
            Some(Method::POST)
        }
        ("POST", ["", "v1", "code", step]) if super::code::fields(step).is_some() => {
            Some(Method::POST)
        }
        ("GET", ["", "v1", "control" | "drafts", id]) if valid_id(id) => Some(Method::GET),
        ("GET", ["", "v1", "providers"]) => Some(Method::GET),
        ("POST", ["", "v1", "providers"]) => Some(Method::POST),
        ("DELETE", ["", "v1", "providers", id]) if valid_id(id) && id.starts_with("own-") => {
            Some(Method::DELETE)
        }
        ("GET", ["", "v1", "assistants"]) => Some(Method::GET),
        ("POST", ["", "v1", "assistants", "hermes" | "openclaw" | "antigravity"]) => {
            Some(Method::POST)
        }
        ("DELETE", ["", "v1", "assistants", "hermes" | "openclaw" | "antigravity"]) => {
            Some(Method::DELETE)
        }
        ("POST", ["", "v1", "assistants", "hermes" | "openclaw" | "antigravity", "reply"]) => {
            Some(Method::POST)
        }
        ("POST", ["", "v1", "drafts", id, "stop"]) if valid_id(id) => Some(Method::POST),
        ("POST", ["", "v1", "control", id, "answer" | "stop"]) if valid_id(id) => {
            Some(Method::POST)
        }
        ("DELETE", ["", "v1", "integrations", id]) if valid_id(id) => Some(Method::DELETE),
        (
            "POST",
            ["", "v1", "integrations", id, "test" | "tools" | "call" | "act" | "sign-in" | "cloud"],
        ) if valid_id(id) => Some(Method::POST),
        _ => None,
    }
}

/// Reading and writing of connected calendars with the fields each takes.
fn calendar_fields(step: &str) -> Option<&'static [&'static str]> {
    Some(match step {
        "read" => &["service", "ask", "own", "hide"],
        "write" => &["events", "ask", "switched", "keep"],
        "google" => &["events", "keep", "review", "answer"],
        _ => return None,
    })
}

fn validate_calendar_request(path: &str, body: &Value) -> Result<(), String> {
    let allowed = path
        .strip_prefix(CALENDAR)
        .and_then(calendar_fields)
        .ok_or("Unsupported integration route.")?;
    if only(body, allowed) {
        Ok(())
    } else {
        Err("The request contains unsupported fields.".into())
    }
}

/// Every step of posting with the fields it takes.
fn social_fields(step: &str) -> Option<&'static [&'static str]> {
    Some(match step {
        "post" => &[
            "id", "source", "account", "action", "parts", "pictures", "target", "when",
        ],
        "auto-post" => &[
            "id",
            "automation",
            "instruction",
            "source",
            "account",
            "parts",
            "outside",
        ],
        "auto" => &[
            "automation",
            "instruction",
            "source",
            "perDay",
            "monthly",
            "paused",
            "off",
        ],
        "cancel" => &["id"],
        "look" => &["source", "target"],
        _ => return None,
    })
}

fn validate_social_request(path: &str, body: &Value) -> Result<(), String> {
    let allowed = path
        .strip_prefix(SOCIAL)
        .and_then(social_fields)
        .ok_or("Unsupported integration route.")?;
    let given = body.as_object().ok_or("Expected a request.")?;
    if given.keys().any(|key| !allowed.contains(&key.as_str())) {
        return Err("The request contains unsupported fields.".into());
    }
    Ok(())
}

/// Every step about approving from a phone with the fields it takes.
fn approval_fields(step: &str) -> Option<&'static [&'static str]> {
    Some(match step {
        "add" => &["name", "computer"],
        "remove" => &["id"],
        "stop" => &[],
        "allow" => &["id", "cloud", "watch", "screen", "control"],
        "marks" => &["computer"],
        "check" | "use" => &["computer", "decision"],
        _ => return None,
    })
}

/// Every step about visited places with the fields it takes.
fn visit_fields(step: &str) -> Option<&'static [&'static str]> {
    Some(match step {
        "look" => &[],
        "stop" | "allow" => &["id"],
        _ => return None,
    })
}

fn validate_visits_request(path: &str, body: &Value) -> Result<(), String> {
    let allowed = path
        .strip_prefix(VISITS)
        .and_then(visit_fields)
        .ok_or("Unsupported integration route.")?;
    if only(body, allowed) && allowed.iter().all(|name| body[*name].is_string()) {
        Ok(())
    } else {
        Err("The request contains unsupported fields.".into())
    }
}

fn only(value: &Value, allowed: &[&str]) -> bool {
    value
        .as_object()
        .is_some_and(|fields| fields.keys().all(|key| allowed.contains(&key.as_str())))
}

fn validate_approval_request(path: &str, body: &Value) -> Result<(), String> {
    let step = path
        .strip_prefix(APPROVALS)
        .ok_or("Unsupported integration route.")?;
    let allowed = approval_fields(step).ok_or("Unsupported integration route.")?;
    let valid = only(body, allowed)
        && match step {
            "add" => only(&body["computer"], &["id", "name"]) && body["name"].is_string(),
            "remove" => body["id"].is_string(),
            "stop" => true,
            "allow" => {
                body["id"].is_string()
                    && ["cloud", "watch", "screen", "control"]
                        .iter()
                        .all(|name| body[*name].is_boolean())
            }
            "marks" => body["computer"].is_string(),
            _ => {
                body["computer"].is_string()
                    && only(
                        &body["decision"],
                        &[
                            "id",
                            "roomId",
                            "messageId",
                            "card",
                            "hash",
                            "answer",
                            "at",
                            "signs",
                            "state",
                            "by",
                            "reason",
                        ],
                    )
            }
        };
    if valid {
        Ok(())
    } else {
        Err("The request contains unsupported fields.".into())
    }
}

/// Which event a phone is told about, and nothing of what it says.
fn validate_notify_request(body: &Value) -> Result<(), String> {
    let fields = ["id", "kind", "roomId"];
    if only(body, &fields) && fields.iter().all(|name| body[name].is_string()) {
        Ok(())
    } else {
        Err("The request contains unsupported fields.".into())
    }
}

/// Counts, times and the name of a picture for a lock screen. Nothing of what the work says.
fn validate_activity_request(body: &Value) -> Result<(), String> {
    let fields = ["ref", "event", "state", "begin"];
    let state = ["phase", "done", "total", "since", "shape"];
    if only(body, &fields)
        && body["ref"].is_string()
        && body["event"].is_string()
        && (body["state"].is_null() || only(&body["state"], &state))
        && (body["begin"].is_null() || body["begin"].is_boolean())
    {
        Ok(())
    } else {
        Err("The request contains unsupported fields.".into())
    }
}

fn is_model_route(path: &str) -> bool {
    matches!(path, "/v1/models/reply" | "/v1/assist" | CONTROL)
}

fn validate_model_request(body: &Value) -> Result<&str, String> {
    let fields = body.as_object().ok_or("Expected a model request.")?;
    if fields.keys().any(|key| {
        !matches!(
            key.as_str(),
            "provider" | "model" | "messages" | "effort" | "search" | "guarded"
        )
    }) || fields
        .get("search")
        .is_some_and(|value| !value.is_boolean())
        || fields
            .get("guarded")
            .is_some_and(|value| !value.is_string())
    {
        return Err("The model request contains unsupported fields.".into());
    }
    let provider = body["provider"]
        .as_str()
        .ok_or("Select a model provider.")?;
    let messages = body["messages"]
        .as_array()
        .ok_or("Expected a list of messages.")?;
    if messages.iter().any(|msg| {
        msg.as_object().map_or(true, |fields| {
            fields
                .keys()
                .any(|key| !matches!(key.as_str(), "role" | "content" | "files"))
        })
    }) {
        return Err("Invalid message fields.".into());
    }
    Ok(provider)
}

/// The key passes through to the runtime, which keeps it for this address only.
fn validate_provider_request(body: &Value) -> Result<Vec<String>, String> {
    let fields = body.as_object().ok_or("Expected a provider.")?;
    let known = fields.iter().all(|(key, value)| match key.as_str() {
        "name" | "url" | "key" => value.is_string(),
        "models" => value.is_array(),
        _ => false,
    });
    if !known {
        return Err("The provider request contains unsupported fields.".into());
    }
    let key = body["key"].as_str().unwrap_or_default();
    Ok(if key.len() >= 8 {
        vec![key.into()]
    } else {
        vec![]
    })
}

/// The table of one hidden copy and nothing beside it.
fn validate_hidden_request(body: &Value) -> Result<(), String> {
    let fields = body.as_object().ok_or("Expected a table.")?;
    let entry = |value: &Value| {
        value.as_object().is_some_and(|entry| {
            ["replacement", "value"]
                .iter()
                .all(|key| entry.get(*key).is_some_and(Value::is_string))
                && entry.iter().all(|(key, value)| {
                    matches!(key.as_str(), "replacement" | "value")
                        || (key == "places" && value.is_array())
                })
        })
    };
    match fields.get("table").and_then(Value::as_array) {
        Some(table) if fields.len() == 1 && table.iter().all(entry) => Ok(()),
        _ => Err("The table request contains unsupported fields.".into()),
    }
}

async fn gemini_key() -> Result<String, String> {
    crate::provider::read_provider_key("gemini")
        .await?
        .ok_or_else(|| "Add a Gemini API key in Settings.".to_string())
}

/// The key the named provider answers with, for the providers that take one.
async fn provider_key(provider: &str) -> Result<Option<String>, String> {
    Ok(match provider {
        "openai" => Some(
            crate::provider::read_key()
                .await?
                .ok_or("Add an OpenAI API key in Settings.")?,
        ),
        "gemini" => Some(gemini_key().await?),
        "codex-sdk" => crate::provider::read_key().await.unwrap_or_default(),
        _ => None,
    })
}

async fn attach_model_credential(body: &mut Value) -> Result<Option<String>, String> {
    let key = provider_key(validate_model_request(body)?).await?;
    if let Some(secret) = &key {
        body["apiKey"] = Value::String(secret.clone());
    }
    Ok(key)
}

/// Only the start of a call on the person's own key takes one, and never from the window.
fn live_call_takes_key(body: &Value) -> Result<bool, String> {
    let fields = body.as_object().ok_or("Expected a call.")?;
    if fields.contains_key("apiKey") {
        return Err("The call contains unsupported fields.".into());
    }
    Ok(body["do"] == "open" && body["source"] == "gemini")
}

async fn project(app: AppHandle, path: String, mut body: Value) -> Result<Value, String> {
    let key = match super::project::validate(&path[PROJECT.len()..], &body)? {
        Some(provider) => provider_key(provider).await?,
        None => None,
    };
    if let Some(secret) = &key {
        body["apiKey"] = Value::String(secret.clone());
    }
    send(app, Method::POST, path, Some(body), key).await
}

/// The folder comes from the system dialog, so this does not go through the web view.
#[cfg(target_os = "macos")]
pub async fn add_project_folder(
    app: AppHandle,
    room: String,
    folder: String,
) -> Result<Value, String> {
    let body = serde_json::json!({ "room": room, "path": folder });
    let path = format!("{PROJECT}folder");
    send(app, Method::POST, path, Some(body), None).await
}

#[cfg(target_os = "macos")]
pub async fn add_code_folder(
    app: AppHandle,
    project: String,
    folder: String,
) -> Result<Value, String> {
    let body = serde_json::json!({ "project": project, "path": folder });
    let path = format!("{CODE}folder");
    send(app, Method::POST, path, Some(body), None).await
}

/// The providers whose keys travel between the person's devices.
const SYNCED: [&str; 2] = ["openai", "gemini"];

/// The renderer sends a workspace only. The keys join here, and what comes back leaves here.
async fn attach_synced_keys(
    body: &mut Value,
) -> Result<Vec<(&'static str, Option<String>)>, String> {
    validate_sync_request(body)?;
    let mut held = Vec::new();
    for provider in SYNCED {
        // A locked store must not stop the rest from syncing.
        let Ok(key) = crate::provider::read_provider_key(provider).await else {
            return Ok(Vec::new());
        };
        held.push((provider, key));
    }
    body["apiKeys"] = held
        .iter()
        .map(|(provider, key)| (provider.to_string(), serde_json::json!(key)))
        .collect::<serde_json::Map<_, _>>()
        .into();
    Ok(held)
}

fn validate_sync_request(body: &Value) -> Result<(), String> {
    let fields = body.as_object().ok_or("Expected a workspace.")?;
    if fields.len() != 1 || !fields.contains_key("workspace") {
        return Err("The sync request contains unsupported fields.".into());
    }
    Ok(())
}

/// Every key leaves the reply, and only those of known providers are kept.
fn take_synced_keys(reply: &mut Value) -> Vec<(&'static str, Value)> {
    let Some(keys) = reply
        .as_object_mut()
        .and_then(|reply| reply.remove("apiKeys"))
    else {
        return Vec::new();
    };
    SYNCED
        .into_iter()
        .filter_map(|provider| Some((provider, keys.get(provider)?.clone())))
        .collect()
}

async fn sync(app: AppHandle, method: Method, mut body: Value) -> Result<Value, String> {
    let sent = attach_synced_keys(&mut body).await?;
    let secrets: Vec<String> = sent.iter().filter_map(|(_, key)| key.clone()).collect();
    let mut reply = send(app, method, SYNC.into(), Some(body), secrets).await?;
    for (provider, next) in take_synced_keys(&mut reply) {
        let Some((_, before)) = sent.iter().find(|(name, _)| *name == provider) else {
            continue;
        };
        // A key saved or removed meanwhile is newer. The next exchange carries it.
        if &crate::provider::read_provider_key(provider).await? != before {
            continue;
        }
        match next {
            Value::String(key) => crate::provider::set_api_key(key, provider.into()).await?,
            _ => crate::provider::forget_api_key(provider.into()).await?,
        }
        reply["keysChanged"] = Value::Bool(true);
    }
    Ok(reply)
}

/// Only the model lists of OpenAI and Google need a saved key.
async fn attach_listing_credential(body: &mut Value) -> Result<Option<String>, String> {
    let key = match validate_listing_request(body)? {
        "openai" => crate::provider::read_key()
            .await?
            .ok_or("Add an OpenAI API key in Settings.")?,
        "gemini" => gemini_key().await?,
        _ => return Ok(None),
    };
    body["apiKey"] = Value::String(key.clone());
    Ok(Some(key))
}

fn validate_listing_request(body: &Value) -> Result<&str, String> {
    let fields = body.as_object().ok_or("Expected a provider.")?;
    if fields.len() != 1 {
        return Err("The model list request contains unsupported fields.".into());
    }
    body["provider"]
        .as_str()
        .ok_or_else(|| "Select a model provider.".into())
}

#[tauri::command]
pub async fn runtime_request(
    app: AppHandle,
    method: String,
    path: String,
    mut body: Option<Value>,
) -> Result<Value, String> {
    let method = route(&method, &path).ok_or("Unsupported integration route.")?;
    if method != Method::POST && body.is_some() {
        return Err("This route does not accept a request body.".into());
    }
    validate_sign_in_request(&path, body.as_ref())?;
    if path == SYNC {
        return sync(app, method, body.ok_or("Expected a workspace.")?).await;
    }
    if path == DOCUMENTS || path == DOCUMENTS_KEEP {
        validate_documents_request(&path, body.as_ref().ok_or("Expected documents.")?)?;
    }
    if path == NOTIFY {
        validate_notify_request(body.as_ref().ok_or("Expected a request.")?)?;
    }
    if path == ACTIVITY {
        validate_activity_request(body.as_ref().ok_or("Expected a request.")?)?;
    }
    if path.starts_with(APPROVALS) {
        validate_approval_request(&path, body.as_ref().ok_or("Expected a request.")?)?;
    }
    if path.starts_with(VISITS) {
        validate_visits_request(&path, body.as_ref().ok_or("Expected a request.")?)?;
    }
    if path.starts_with(CALENDAR) {
        validate_calendar_request(&path, body.as_ref().ok_or("Expected a request.")?)?;
    }
    if path.starts_with(SOCIAL) {
        validate_social_request(&path, body.as_ref().ok_or("Expected a request.")?)?;
    }
    if path.starts_with(HIDDEN) && method == Method::POST {
        validate_hidden_request(body.as_ref().ok_or("Expected a table.")?)?;
    }
    if path == PROVIDERS {
        let keys = body.as_ref().map(validate_provider_request).transpose()?;
        return send(app, method, path, body, keys.unwrap_or_default()).await;
    }
    if let Some(step) = path.strip_prefix(CODE) {
        super::code::validate(step, body.as_ref().ok_or("Expected a request.")?)?;
        if CODE_ASKS.contains(&path.as_str()) {
            let request = body.as_mut().ok_or("Expected a request.")?;
            let provider = request["provider"].as_str().unwrap_or_default();
            let key = provider_key(provider).await?;
            if let Some(secret) = &key {
                request["apiKey"] = Value::String(secret.clone());
            }
            return send(app, method, path, body, key).await;
        }
    }
    if path.starts_with(PROJECT) {
        return project(app, path, body.unwrap_or_else(|| serde_json::json!({}))).await;
    }
    let model_key = if is_model_route(&path) {
        let request = body.as_mut().ok_or("Expected a model request.")?;
        // What to control, or the id under which the growing reply can be read.
        let extra = match path.as_str() {
            CONTROL => "target",
            "/v1/assist" | "/v1/models/reply" => "draft",
            _ => "",
        };
        let extra_value = request
            .as_object_mut()
            .and_then(|fields| fields.remove(extra));
        let key = attach_model_credential(request).await?;
        if let Some(value) = extra_value {
            request[extra] = value;
        }
        key
    } else if path == "/v1/models/list" {
        attach_listing_credential(body.as_mut().ok_or("Expected a provider.")?).await?
    } else if path == LIVE_CALL {
        let call = body.as_mut().ok_or("Expected a call.")?;
        if live_call_takes_key(call)? {
            let key = gemini_key().await?;
            call["apiKey"] = Value::String(key.clone());
            Some(key)
        } else {
            None
        }
    } else {
        None
    };
    if method == Method::POST && body.is_none() {
        body = Some(serde_json::json!({}));
    }
    send(app, method, path, body, model_key).await
}

/// Whether this installation carries the model that turns speech into text.
pub fn can_hear(app: &AppHandle) -> bool {
    runtime_assets(app).is_ok_and(|folder| folder.join("voice/hear/ready").is_file())
}

/// Loads the model while the person is still speaking.
pub async fn wake_hearing(app: AppHandle) {
    let body = serde_json::json!({ "task": "hear" });
    let _ = send(app, Method::POST, "/v1/voice/wake".into(), Some(body), None).await;
}

pub const NO_SPEECH: &str = "No speech was detected.";

/// Recordings come from the host only, so the renderer has no route to this.
pub async fn hear(app: AppHandle, wav: Vec<u8>, language: &str) -> Result<String, String> {
    let body = serde_json::json!({ "audio": STANDARD.encode(wav), "language": language });
    let reply = send(app, Method::POST, HEAR.into(), Some(body), None).await?;
    match reply["text"].as_str().map(str::trim) {
        Some(text) if !text.is_empty() => Ok(text.to_owned()),
        _ => Err(NO_SPEECH.into()),
    }
}

async fn send(
    app: AppHandle,
    method: Method,
    path: String,
    body: Option<Value>,
    // The keys that went along, so that none of them can come back to the web view.
    model_keys: impl IntoIterator<Item = String>,
) -> Result<Value, String> {
    let model_keys: Vec<String> = model_keys.into_iter().collect();
    let documents = path == DOCUMENTS;
    let large = path == SYNC || path == HEAR || documents || path.starts_with(FILES);
    let (max_request, max_response) = if large {
        (MAX_WORKSPACE, MAX_WORKSPACE)
    } else {
        (MAX_REQUEST, MAX_RESPONSE)
    };
    let bytes = body
        .as_ref()
        .map(serde_json::to_vec)
        .transpose()
        .map_err(|_| "Invalid JSON.")?;
    if bytes
        .as_ref()
        .is_some_and(|bytes| bytes.len() > max_request)
    {
        return Err("The integration request is too large.".into());
    }

    let startup = app.clone();
    let token = tauri::async_runtime::spawn_blocking(move || {
        startup.state::<IntegrationRuntime>().start(&startup)
    })
    .await
    .map_err(|_| "Could not initialize the integration runtime.")??;
    let service = app.state::<IntegrationRuntime>();
    let mut request = service
        .http
        .request(method, format!("{ORIGIN}{path}"))
        .bearer_auth(&token);
    if documents {
        request = request.timeout(DOCUMENTS_TIMEOUT);
    } else if path == "/v1/assist"
        || path == "/v1/models/reply"
        || [CODE_CLONE, CODE_SESSION, CODE_PUBLISH].contains(&path.as_str())
        || CODE_ASKS.contains(&path.as_str())
    {
        request = request.timeout(REPLY_TIMEOUT);
    }
    if let Some(bytes) = bytes {
        request = request
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .body(bytes);
    }
    let mut response = request
        .send()
        .await
        .map_err(|_| "The local integration runtime did not respond.")?;
    let status = response.status();
    if response
        .content_length()
        .is_some_and(|n| n > max_response as u64)
    {
        return Err("The integration response is too large.".into());
    }
    let mut output = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "The integration response was interrupted.")?
    {
        if output.len() + chunk.len() > max_response {
            return Err("The integration response is too large.".into());
        }
        output.extend_from_slice(&chunk);
    }
    if status.as_u16() == 204 && output.is_empty() {
        return Ok(Value::Null);
    }
    let result: Value =
        serde_json::from_slice(&output).map_err(|_| "The local runtime returned invalid JSON.")?;
    // Check decoded strings (including escaped JSON) before sending any result or error to the UI.
    let serialized = result.to_string();
    if serialized.contains(token.as_str())
        || model_keys
            .iter()
            .any(|key| serialized.contains(key.as_str()))
    {
        return Err("The integration returned a private credential.".into());
    }
    if !status.is_success() {
        let detail = result
            .get("error")
            .and_then(|error| {
                error
                    .as_str()
                    .or_else(|| error.get("message").and_then(Value::as_str))
            })
            .unwrap_or("The integration request failed.");
        return Err(format!(
            "{} ({})",
            detail.chars().take(300).collect::<String>(),
            status.as_u16()
        ));
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    /// The list the window is checked against. A route added for it belongs in both places.
    #[test]
    fn every_route_the_window_calls_is_taken() {
        let listed: Vec<_> = include_str!("../../routes.txt")
            .lines()
            .filter(|line| !line.starts_with('#'))
            .collect();
        assert!(listed.len() > 80);
        for line in listed {
            let (method, path) = line.split_once(' ').expect(line);
            // Sign-in by email is only taken once maxelle.ai offers it.
            if !email_sign_in(CLOUD)
                && matches!(
                    path,
                    "/v1/account/email" | "/v1/account/otp" | "/v1/account/password"
                )
            {
                continue;
            }
            // On macOS a folder comes only from the system dialog.
            if cfg!(target_os = "macos") && matches!(path, "/v1/project/folder" | "/v1/code/folder")
            {
                continue;
            }
            for assistant in ["hermes", "openclaw", "antigravity"] {
                let path = path
                    .replace("{id}", "a-1")
                    .replace("{provider}", "own-example")
                    .replace("{assistant}", assistant);
                assert!(route(method, &path).is_some(), "{line}");
            }
        }
    }

    #[test]
    fn renderer_cannot_supply_or_override_model_credentials() {
        let valid = serde_json::json!({"provider":"openai","model":"small","messages":[{"role":"user","content":"Hi."}]});
        assert_eq!(validate_model_request(&valid).unwrap(), "openai");
        let mut thorough = valid.clone();
        thorough["effort"] = Value::String("high".into());
        assert!(validate_model_request(&thorough).is_ok());
        let mut searching = valid.clone();
        searching["search"] = Value::Bool(true);
        assert!(validate_model_request(&searching).is_ok());
        let mut guarded = valid.clone();
        guarded["guarded"] = Value::String("What the person wrote".into());
        assert!(validate_model_request(&guarded).is_ok());
        guarded["guarded"] = Value::Bool(false);
        assert!(validate_model_request(&guarded).is_err());
        for key in ["apiKey", "auth", "headers", "baseURL", "search"] {
            let mut request = valid.clone();
            request[key] = Value::String("renderer-supplied".into());
            assert!(validate_model_request(&request).is_err());
        }
        let mut nested = valid;
        nested["messages"][0]["apiKey"] = Value::String("extra".into());
        assert!(validate_model_request(&nested).is_err());
    }

    #[test]
    fn documents_steps_take_only_their_fields() {
        assert!(route("POST", DOCUMENTS).is_some());
        assert!(route("POST", DOCUMENTS_KEEP).is_some());
        assert!(route("GET", DOCUMENTS).is_none());
        let valid = serde_json::json!({
            "documents": [{"id":"a","title":"Plan","file":{"id":"f","name":"a.md"},"stays":true,"images":["i"],"access":"all","anonymised":true,"source":"b","at":"2026-12-24T10:00:00Z","by":"maxelle","roomId":"r"}],
            "holds": ["f"], "deleted": [], "edited": [], "fetch": [], "answers": {"remove": [], "keep": []}
        });
        assert!(validate_documents_request(DOCUMENTS, &valid).is_ok());
        for request in [
            serde_json::json!({"documents":[]}),
            serde_json::json!({"documents":[],"holds":[],"code":"renderer-supplied"}),
            serde_json::json!({"documents":[{"id":"a","path":"/etc/passwd","file":{"id":"f","name":"a.md"}}],"holds":[]}),
            serde_json::json!({"documents":[{"id":"a","file":{"id":"f","name":"a.md","path":"x"}}],"holds":[]}),
            serde_json::json!({"documents":[],"holds":[],"answers":{"all":true}}),
        ] {
            assert!(
                validate_documents_request(DOCUMENTS, &request).is_err(),
                "{request}"
            );
        }
        let keep = serde_json::json!({"ticket":"t","applied":false});
        assert!(validate_documents_request(DOCUMENTS_KEEP, &keep).is_ok());
        for request in [
            serde_json::json!({}),
            serde_json::json!({"ticket":"t","state":{}}),
            serde_json::json!({"ticket":"t","applied":"no"}),
        ] {
            assert!(
                validate_documents_request(DOCUMENTS_KEEP, &request).is_err(),
                "{request}"
            );
        }
    }

    #[test]
    fn a_table_of_hidden_values_carries_only_its_pairs() {
        for method in ["GET", "POST", "DELETE"] {
            assert!(route(method, "/v1/hidden/a-1").is_some(), "{method}");
        }
        for path in [
            "/v1/hidden",
            "/v1/hidden/",
            "/v1/hidden/../a",
            "/v1/hidden/a/b",
        ] {
            assert!(route("GET", path).is_none(), "{path}");
        }
        assert!(route("PUT", "/v1/hidden/a-1").is_none());
        assert!(route("GET", "/v1/local/models").is_some());
        assert!(route("POST", "/v1/local/models/privacy").is_some());
        assert!(route("POST", "/v1/local/ollama").is_some());
        assert!(route("POST", "/v1/local/privacy").is_some());
        assert!(route("GET", "/v1/local/privacy").is_none());
        assert!(route("POST", "/v1/local/models/../x").is_none());
        assert!(route("DELETE", "/v1/local/models/privacy").is_none());
        let valid = serde_json::json!({"table":[{"replacement":"PESEL 1","value":"44051401359"}]});
        assert!(validate_hidden_request(&valid).is_ok());
        assert!(validate_hidden_request(&serde_json::json!({"table":[]})).is_ok());
        let placed = serde_json::json!({"table":[{"replacement":"Person 1","value":"Anna",
            "places":[{"form":"Anny","before":"dla ","after":""}]}]});
        assert!(validate_hidden_request(&placed).is_ok());
        for request in [
            serde_json::json!({}),
            serde_json::json!({"table":{}}),
            serde_json::json!({"table":[],"apiKey":"renderer-supplied"}),
            serde_json::json!({"table":[{"replacement":"PESEL 1"}]}),
            serde_json::json!({"table":[{"replacement":"PESEL 1","value":1}]}),
            serde_json::json!({"table":[{"replacement":"a","value":"b","url":"c"}]}),
        ] {
            assert!(validate_hidden_request(&request).is_err(), "{request}");
        }
    }

    #[test]
    fn a_gemini_request_takes_no_new_fields_or_routes() {
        let valid = serde_json::json!({"provider":"gemini","model":"gemini-3.8-flash","messages":[{"role":"user","content":"Hi."}],"effort":"low"});
        assert_eq!(validate_model_request(&valid).unwrap(), "gemini");
        let mut supplied = valid;
        supplied["apiKey"] = Value::String("renderer-supplied".into());
        assert!(validate_model_request(&supplied).is_err());
        assert!(route("POST", "/v1/accounts/gemini/login").is_none());
    }

    #[test]
    fn an_activity_update_carries_no_text() {
        let valid = serde_json::json!({"ref":"work:room","event":"update","begin":true,
            "state":{"phase":"working","done":1,"total":2,"since":1,"shape":"mira"}});
        assert!(validate_activity_request(&valid).is_ok());
        assert!(
            validate_activity_request(&serde_json::json!({"ref":"work:r","event":"end"})).is_ok()
        );
        for (field, value) in [("title", "Trip"), ("goal", "secret")] {
            let mut request = valid.clone();
            request[field] = Value::String(value.into());
            assert!(validate_activity_request(&request).is_err());
            let mut request = valid.clone();
            request["state"][field] = Value::String(value.into());
            assert!(validate_activity_request(&request).is_err());
        }
    }

    #[test]
    fn assistant_routes_name_each_assistant() {
        for name in ["hermes", "openclaw", "antigravity"] {
            assert!(route("POST", &format!("/v1/assistants/{name}")).is_some());
            assert!(route("DELETE", &format!("/v1/assistants/{name}")).is_some());
            assert!(route("POST", &format!("/v1/assistants/{name}/reply")).is_some());
        }
        assert!(route("GET", "/v1/assistants").is_some());
        assert!(route("POST", "/v1/assistants/other/reply").is_none());
        assert!(route("GET", "/v1/assistants/hermes").is_none());
    }

    #[test]
    fn a_new_provider_carries_only_its_fields_and_its_key_never_comes_back() {
        let valid = serde_json::json!({"name":"Groq","url":"https://api.groq.com/openai/v1","key":"gsk-12345678","models":[]});
        assert_eq!(validate_provider_request(&valid).unwrap(), ["gsk-12345678"]);
        for (field, value) in [
            ("headers", serde_json::json!({})),
            ("key", serde_json::json!(1)),
            ("models", serde_json::json!("all")),
        ] {
            let mut body = valid.clone();
            body[field] = value;
            assert!(validate_provider_request(&body).is_err(), "{field}");
        }
        assert!(route("DELETE", "/v1/providers/own-groq").is_some());
        assert!(route("DELETE", "/v1/providers/openai").is_none());
    }

    #[test]
    fn a_model_list_request_carries_only_a_provider() {
        let valid = serde_json::json!({"provider":"openai"});
        assert_eq!(validate_listing_request(&valid).unwrap(), "openai");
        for extra in ["apiKey", "baseURL", "messages"] {
            let mut request = valid.clone();
            request[extra] = Value::String("renderer-supplied".into());
            assert!(validate_listing_request(&request).is_err());
        }
        assert!(validate_listing_request(&serde_json::json!({})).is_err());
    }

    #[test]
    fn synced_keys_never_pass_through_the_renderer() {
        let valid = serde_json::json!({"workspace":{}});
        assert!(validate_sync_request(&valid).is_ok());
        let supplied = serde_json::json!({"workspace":{},"apiKeys":{"openai":"renderer-supplied"}});
        assert!(validate_sync_request(&supplied).is_err());
        let mut reply = serde_json::json!({"ticket":"t","apiKeys":{"openai":"sk-other-device","gemini":null,"other":"x-other-device"}});
        assert_eq!(
            take_synced_keys(&mut reply),
            [
                ("openai", serde_json::json!("sk-other-device")),
                ("gemini", Value::Null)
            ]
        );
        assert!(!reply.to_string().contains("other-device"));
        assert!(take_synced_keys(&mut reply).is_empty());
    }

    #[test]
    fn the_email_steps_follow_the_switch_of_the_apps() {
        let on = "export const emailSignIn: boolean = true;";
        let off = "export const emailSignIn: boolean = false;";
        assert!(email_sign_in(on) && !email_sign_in(off));
        // A renamed switch would leave the host closed without anyone noticing.
        assert!(CLOUD.lines().any(|line| line == on || line == off));
        for step in ["email", "otp", "password"] {
            let path = format!("/v1/account/{step}");
            assert_eq!(route("POST", &path).is_some(), email_sign_in(CLOUD));
        }
    }

    #[test]
    fn a_taken_runtime_port_is_named_in_the_error() {
        let listener = std::net::TcpListener::bind(("127.0.0.1", PORT)).ok();
        if listener.is_some() || port_busy() {
            assert!(start_failed("").contains("port 47831 is already in use"));
            assert!(start_failed("listen EADDRINUSE").contains("port 47831 is already in use"));
        }
        assert!(
            start_failed("MAXELLE_RUNTIME_PORT_IN_USE").contains("port 47831 is already in use")
        );
        if listener.is_none() && !port_busy() {
            assert_eq!(
                start_failed("the runtime crashed"),
                "Cannot start the integration runtime."
            );
        }
    }

    #[test]
    fn the_window_may_wait_for_news_of_other_devices() {
        assert!(route("POST", "/v1/account/look").is_some());
        assert!(route("GET", "/v1/account/look").is_none());
    }

    #[test]
    fn a_sign_in_step_carries_only_its_own_values() {
        for (path, names) in [
            ("/v1/account/sign-in", &["provider"][..]),
            ("/v1/account/email", &["email"]),
            ("/v1/account/otp", &["code", "password"]),
            ("/v1/account/password", &["email", "password"]),
        ] {
            let mut good = serde_json::json!({});
            for name in names {
                good[*name] = "x".into();
            }
            assert!(validate_sign_in_request(path, Some(&good)).is_ok());
            let mut more = good.clone();
            more["token"] = "y".into();
            let mut number = good.clone();
            number[names[0]] = 1.into();
            for bad in [more, number, serde_json::json!({})] {
                assert!(validate_sign_in_request(path, Some(&bad)).is_err());
            }
            assert!(validate_sign_in_request(path, None).is_err());
        }
        assert!(validate_sign_in_request("/v1/account/leave", None).is_ok());
    }

    #[test]
    fn account_routes_accept_only_known_providers_and_operations() {
        assert!(route("GET", "/v1/accounts").is_some());
        assert!(route("GET", "/v1/accounts/limits").is_some());
        assert!(route("POST", "/v1/accounts/limits").is_none());
        assert!(route("POST", "/v1/voice/say").is_some());
        assert!(route("POST", "/v1/voice/hear").is_none());
        for provider in ["codex-sdk", "claude-sdk"] {
            for operation in ["login", "cancel", "logout"] {
                assert!(route("POST", &format!("/v1/accounts/{provider}/{operation}")).is_some());
            }
        }
        for path in [
            "/v1/accounts/openai/login",
            "/v1/accounts/codex-sdk/token",
            "/v1/accounts/codex-sdk/login/x",
        ] {
            assert!(route("POST", path).is_none());
        }
        assert!(route("GET", "/v1/accounts/codex-sdk/login").is_none());
    }

    #[test]
    fn only_model_routes_receive_the_provider_credential() {
        assert!(is_model_route("/v1/models/reply"));
        assert!(is_model_route("/v1/assist"));
        assert!(is_model_route("/v1/control"));
        for path in [
            "/v1/integrations",
            "/v1/integrations/a/call",
            "/v1/assist/x",
        ] {
            assert!(!is_model_route(path));
        }
    }

    #[test]
    fn only_the_start_of_an_own_live_call_takes_the_key() {
        let takes = |body: Value| live_call_takes_key(&body);
        assert_eq!(
            takes(serde_json::json!({"do":"open","source":"gemini"})),
            Ok(true)
        );
        assert_eq!(takes(serde_json::json!({"do":"open"})), Ok(false));
        assert_eq!(
            takes(serde_json::json!({"do":"step","source":"gemini"})),
            Ok(false)
        );
        assert!(takes(serde_json::json!({"do":"open","source":"gemini","apiKey":"k"})).is_err());
    }

    #[test]
    fn a_notification_names_an_event_and_nothing_else() {
        assert!(route("POST", NOTIFY).is_some());
        let ok = |body: Value| validate_notify_request(&body).is_ok();
        assert!(ok(
            serde_json::json!({"id":"a","kind":"waiting","roomId":"r"})
        ));
        assert!(!ok(
            serde_json::json!({"id":"a","kind":"waiting","roomId":"r","text":"t"})
        ));
        assert!(!ok(serde_json::json!({"id":"a","kind":"waiting"})));
    }

    #[test]
    fn approval_requests_take_only_their_fields() {
        let ok = |step: &str, body: Value| {
            validate_approval_request(&format!("/v1/approvals/{step}"), &body).is_ok()
        };
        let computer = serde_json::json!({"id":"mac","name":"Studio"});
        assert!(ok(
            "add",
            serde_json::json!({"name":"Phone","computer":computer})
        ));
        assert!(ok("remove", serde_json::json!({"id":"a"})));
        assert!(ok(
            "use",
            serde_json::json!({"computer":"mac","decision":{"id":"a","hash":"b"}})
        ));
        assert!(!ok(
            "add",
            serde_json::json!({"name":"Phone","computer":computer,"secret":"s"})
        ));
        assert!(!ok(
            "add",
            serde_json::json!({"name":"Phone","computer":{"id":"mac","secret":"s"}})
        ));
        assert!(!ok(
            "check",
            serde_json::json!({"computer":"mac","decision":{"secret":"s"}})
        ));
        assert!(!ok("remove", serde_json::json!([])));
        assert!(ok(
            "allow",
            serde_json::json!({"id":"a","cloud":true,"watch":false,"screen":false,"control":false})
        ));
        assert!(!ok(
            "allow",
            serde_json::json!({"id":"a","cloud":"yes","watch":false,"screen":false,"control":false})
        ));
        assert!(ok("marks", serde_json::json!({"computer":"mac"})));
        assert!(ok("stop", serde_json::json!({})));
        assert!(!ok("stop", serde_json::json!({"id":"a"})));
        assert!(!ok("list", serde_json::json!({})));
    }

    #[test]
    fn visit_requests_take_only_their_fields() {
        let ok = |step: &str, body: Value| {
            validate_visits_request(&format!("/v1/visits/{step}"), &body).is_ok()
        };
        assert!(route("GET", "/v1/visits").is_some());
        assert!(route("POST", "/v1/visits/stop").is_some());
        assert!(route("POST", "/v1/visits").is_none());
        assert!(route("GET", "/v1/visits/look").is_none());
        assert!(route("POST", "/v1/visits/take").is_none());
        assert!(ok("look", serde_json::json!({})));
        assert!(ok("stop", serde_json::json!({"id":"a"})));
        assert!(ok("allow", serde_json::json!({"id":"a"})));
        assert!(!ok("allow", serde_json::json!({})));
        assert!(!ok("stop", serde_json::json!({"id":"a","secret":"s"})));
        assert!(!ok("look", serde_json::json!([])));
    }

    #[test]
    fn a_calendar_request_takes_only_its_own_fields() {
        let ok = |path: &str, body: Value| validate_calendar_request(path, &body).is_ok();
        assert!(route("POST", "/v1/calendar/read").is_some());
        assert!(route("POST", "/v1/calendar/write").is_some());
        assert!(route("POST", "/v1/calendar/delete").is_none());
        assert!(ok(
            "/v1/calendar/read",
            serde_json::json!({"service":"apple-calendar","ask":true,"own":[]})
        ));
        assert!(!ok("/v1/calendar/read", serde_json::json!({"token":"s"})));
        assert!(!ok("/v1/calendar/write", serde_json::json!({"ops":[]})));
        assert!(!ok("/v1/calendar/write", serde_json::json!([])));
        assert!(route("POST", "/v1/calendar/google").is_some());
        assert!(ok(
            "/v1/calendar/google",
            serde_json::json!({"events":[],"answer":{}})
        ));
        assert!(!ok("/v1/calendar/google", serde_json::json!({"tool":"x"})));
    }

    #[test]
    fn a_post_takes_only_its_own_fields() {
        let ok = |path: &str, body: Value| validate_social_request(path, &body).is_ok();
        assert!(ok(
            "/v1/social/post",
            serde_json::json!({"id":"a","parts":["x"]})
        ));
        assert!(!ok(
            "/v1/social/post",
            serde_json::json!({"id":"a","automation":"b"})
        ));
        assert!(!ok("/v1/social/auto", serde_json::json!({"apiKey":"s"})));
        assert!(!ok("/v1/social/post", serde_json::json!([])));
    }

    #[test]
    fn only_known_operations_can_reach_the_daemon() {
        for (verb, path) in [
            ("GET", "/v1/integrations"),
            ("GET", "/v1/inbox"),
            ("POST", "/v1/integrations"),
            ("DELETE", "/v1/integrations/a_9-b"),
            ("POST", "/v1/integrations/a-1/test"),
            ("POST", "/v1/integrations/a-1/tools"),
            ("POST", "/v1/integrations/a-1/call"),
            ("POST", "/v1/integrations/a-1/act"),
            ("POST", "/v1/integrations/a-1/sign-in"),
            ("POST", "/v1/integrations/a-1/cloud"),
            ("POST", "/v1/integrations/find"),
            ("POST", "/v1/integrations/access"),
            ("POST", "/v1/integrations/program"),
            ("POST", "/v1/models/reply"),
            ("POST", "/v1/assist"),
            ("POST", "/v1/control"),
            ("GET", "/v1/control/a-1"),
            ("POST", "/v1/control/a-1/answer"),
            ("POST", "/v1/control/a-1/stop"),
            ("POST", "/v1/cloud/view"),
            ("POST", "/v1/cloud/input"),
            ("GET", "/v1/account"),
            ("POST", "/v1/account/sync"),
            ("POST", "/v1/account/file"),
            ("POST", "/v1/account/erase"),
            ("POST", "/v1/account/delete"),
            ("POST", "/v1/account/checkout"),
            ("POST", "/v1/account/credits"),
            ("POST", "/v1/account/portal"),
            ("POST", "/v1/account/work-on"),
            ("POST", "/v1/account/work-off"),
            ("POST", "/v1/account/refresh"),
            ("POST", "/v1/files"),
            ("GET", "/v1/files/a-1"),
            ("GET", "/v1/files/a-1/look"),
            ("POST", "/v1/files/a-1/reveal"),
            ("GET", "/v1/approvals"),
            ("POST", "/v1/approvals/add"),
            ("POST", "/v1/approvals/remove"),
            ("POST", "/v1/approvals/allow"),
            ("POST", "/v1/approvals/marks"),
            ("POST", "/v1/approvals/check"),
            ("POST", "/v1/approvals/use"),
            ("POST", "/v1/approvals/stop"),
            ("GET", "/v1/social"),
            ("POST", "/v1/social/post"),
            ("POST", "/v1/social/auto"),
        ] {
            assert!(route(verb, path).is_some());
        }
        for (verb, path) in [
            ("GET", "/v1/models/reply"),
            ("GET", "/v1/assist"),
            ("GET", "/v1/account/reveal"),
            ("POST", "/v1/account/token"),
            ("POST", "/v1/account/begin"),
            ("GET", "/v1/account/checkout"),
            ("POST", "/v1/account/billing"),
            ("GET", "/v1/cloud/view"),
            ("POST", "/v1/cloud/token"),
            ("GET", "/v1/control"),
            ("GET", "/v1/files"),
            ("GET", "/v1/files/../a"),
            ("POST", "/v1/files/a/run"),
            ("POST", "/v1/control/a-1/run"),
            ("POST", "/v1/assist/x"),
            ("POST", "/v1/integrations/a/secrets"),
            ("GET", "/v1/integrations/program"),
            ("GET", "http://other.example/v1/inbox"),
            ("DELETE", "/v1/integrations/../a"),
            ("DELETE", "/v1/integrations/%2f"),
            ("DELETE", "/v1/integrations/"),
            ("GET", "/v1/inbox?token"),
            ("GET", "//v1/inbox"),
            ("PUT", "/v1/inbox"),
            ("GET", "/v1/approvals/add"),
            ("POST", "/v1/approvals/secret"),
            ("POST", "/v1/social/like"),
            ("POST", "/v1/social/follow"),
        ] {
            assert!(route(verb, path).is_none());
        }
    }
}
