use super::{
    at_computer, is_closed, is_maxelle, is_sum, FIELD_WAIT, MOVED, OWN_INPUT, PHONE_KEYS, SUM_WAIT,
};
use serde_json::{json, Value};
use std::os::windows::process::CommandExt;
use std::process::Command;
use std::time::{Duration, Instant};
use uiautomation::core::UICacheRequest;
use uiautomation::patterns::{
    UIExpandCollapsePattern, UIInvokePattern, UISelectionItemPattern, UITogglePattern,
    UIValuePattern,
};
use uiautomation::types::{ControlType, Handle, Point, TreeScope, UIProperty};
use uiautomation::{UIAutomation, UIElement};
use windows::core::{w, PWSTR};
use windows::Win32::Foundation::{CloseHandle, HWND, POINT};
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_FORMAT, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::HiDpi::{
    SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, GetLastInputInfo, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE,
    KEYBDINPUT, KEYBD_EVENT_FLAGS, KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, KEYEVENTF_UNICODE,
    LASTINPUTINFO, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, MOUSEEVENTF_RIGHTDOWN,
    MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_WHEEL, MOUSEINPUT, MOUSE_EVENT_FLAGS, VIRTUAL_KEY,
};
use windows::Win32::UI::WindowsAndMessaging::{
    FindWindowExW, GetAncestor, GetCursorPos, GetForegroundWindow, GetSystemMetrics,
    GetWindowThreadProcessId, SetCursorPos, SetForegroundWindow, ShowWindow, WindowFromPoint,
    GA_ROOT, SM_CXSCREEN, SM_CYSCREEN, SW_MINIMIZE, SW_SHOWNOACTIVATE,
};

const MAX_ELEMENTS: usize = 420;
const ESCAPE: u16 = 0x1B;
const NO_WINDOW: u32 = 0x0800_0000;

struct Element {
    ui: UIElement,
    role: &'static str,
    x: i32,
    y: i32,
}
pub struct Host {
    automation: Option<UIAutomation>,
    elements: Vec<Element>,
    window: isize,
    scale: f64,
    escape_down: bool,
    quiet_until: Instant,
    phone: Option<Phone>,
}
/// While a phone of the person is in control.
struct Phone {
    posted: Instant,
    /// When anything was last pressed or moved here, in the clock of the system.
    last: u32,
    pointer: (i32, i32),
    held: Option<(i32, i32)>,
    /// The window of Maxelle that stepped aside, because it cannot be used from there.
    hidden: Option<isize>,
}
struct Front {
    window: HWND,
    exe: String,
}

fn nap(ms: u64) {
    std::thread::sleep(Duration::from_millis(ms));
}
fn exe_of(window: HWND) -> String {
    let mut pid = 0u32;
    unsafe {
        GetWindowThreadProcessId(window, Some(&mut pid));
        let Ok(process) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else {
            return String::new();
        };
        let mut path = [0u16; 1024];
        let mut size = path.len() as u32;
        let found = QueryFullProcessImageNameW(
            process,
            PROCESS_NAME_FORMAT(0),
            PWSTR(path.as_mut_ptr()),
            &mut size,
        );
        let _ = CloseHandle(process);
        if found.is_err() {
            return String::new();
        }
        let path = String::from_utf16_lossy(&path[..size as usize]);
        path.rsplit('\\').next().unwrap_or("").to_string()
    }
}
fn front() -> Result<Front, String> {
    let window = unsafe { GetForegroundWindow() };
    if window.is_invalid() {
        return Err("No app is in front.".into());
    }
    Ok(Front {
        window,
        exe: app_of(window),
    })
}
fn app_of(window: HWND) -> String {
    let exe = exe_of(window);
    // Store apps share one frame process; the app itself is the window inside.
    if exe.eq_ignore_ascii_case("ApplicationFrameHost.exe") {
        if let Ok(inner) =
            unsafe { FindWindowExW(Some(window), None, w!("Windows.UI.Core.CoreWindow"), None) }
        {
            return exe_of(inner);
        }
    }
    exe
}
fn pointer() -> (i32, i32) {
    let mut at = POINT::default();
    let _ = unsafe { GetCursorPos(&mut at) };
    (at.x, at.y)
}
fn last_input() -> u32 {
    let mut info = LASTINPUTINFO {
        cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32,
        dwTime: 0,
    };
    let _ = unsafe { GetLastInputInfo(&mut info) };
    info.dwTime
}
/// Fractions of the main screen, which is the one the phone sees.
fn screen_point(at: &Value) -> Result<(i32, i32), String> {
    let part = |name: &str, size| {
        at[name]
            .as_f64()
            .filter(|part| (0.0..=1.0).contains(part))
            .map(|part| (part * f64::from(unsafe { GetSystemMetrics(size) } - 1)) as i32)
            .ok_or("This is not a place on the screen.")
    };
    Ok((part("x", SM_CXSCREEN)?, part("y", SM_CYSCREEN)?))
}
fn send(inputs: &[INPUT]) -> Result<(), String> {
    let sent = unsafe { SendInput(inputs, std::mem::size_of::<INPUT>() as i32) };
    if sent as usize == inputs.len() {
        Ok(())
    } else {
        Err("Windows did not let the input through.".into())
    }
}
fn keyboard(key: u16, scan: u16, flags: KEYBD_EVENT_FLAGS) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: VIRTUAL_KEY(key),
                wScan: scan,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}
fn mouse(flags: MOUSE_EVENT_FLAGS, data: i32) -> INPUT {
    INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx: 0,
                dy: 0,
                mouseData: data as u32,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}
fn powershell(script: &str, name: &str) -> Option<String> {
    let output = Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .env("MAXELLE_NAME", name)
        .creation_flags(NO_WINDOW)
        .output()
        .ok()
        .filter(|output| output.status.success())?;
    let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
    (!text.is_empty()).then_some(text)
}
fn lines(value: &str) -> String {
    let kept: Vec<_> = value.lines().map(str::trim_end).collect();
    kept.join("\n").chars().take(3000).collect()
}
fn clean(value: &str, most: usize) -> String {
    let joined = value.split_whitespace().collect::<Vec<_>>().join(" ");
    if joined.chars().count() > most {
        joined.chars().take(most - 1).chain(['…']).collect()
    } else {
        joined
    }
}
fn role_name(kind: ControlType) -> Option<&'static str> {
    Some(match kind {
        ControlType::Button | ControlType::SplitButton => "button",
        ControlType::CheckBox => "checkbox",
        ControlType::RadioButton => "radio",
        ControlType::ComboBox => "combobox",
        ControlType::Edit | ControlType::Document => "textbox",
        ControlType::Hyperlink => "link",
        ControlType::MenuItem => "menuitem",
        ControlType::TabItem => "tab",
        ControlType::Slider => "slider",
        ControlType::Spinner => "stepper",
        ControlType::ListItem | ControlType::TreeItem | ControlType::DataItem => "row",
        _ => return None,
    })
}

impl Host {
    pub fn new() -> Self {
        unsafe {
            let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        }
        Self {
            automation: UIAutomation::new().ok(),
            elements: Vec::new(),
            window: 0,
            scale: 1.0,
            escape_down: false,
            quiet_until: Instant::now(),
            phone: None,
        }
    }
    pub fn tick(&mut self) {}
    pub fn film_ended(&mut self) -> Option<&'static str> {
        None
    }
    /// True once when the person presses Escape anywhere.
    pub fn escaped(&mut self) -> bool {
        let down =
            unsafe { GetAsyncKeyState(i32::from(ESCAPE)) } < 0 && Instant::now() > self.quiet_until;
        let pressed = down && !self.escape_down;
        self.escape_down = down;
        pressed
    }

    /// True when the person at the computer pressed something or moved the pointer while a phone
    /// is in control.
    pub fn touched(&mut self) -> bool {
        let Some(phone) = &mut self.phone else {
            return false;
        };
        let last = last_input();
        if phone.posted.elapsed() < OWN_INPUT {
            phone.last = last;
            return false;
        }
        if last == phone.last {
            return false;
        }
        phone.last = last;
        let at = pointer();
        let way = f64::from(at.0 - phone.pointer.0).hypot(f64::from(at.1 - phone.pointer.1));
        // A pointer that stayed means a key or a button.
        if way > 0.0 && way <= MOVED {
            return false;
        }
        phone.pointer = at;
        true
    }

    pub fn handle(&mut self, request: &Value) -> Result<Value, String> {
        let reference = request["ref"].as_u64().unwrap_or(0) as usize;
        match request["op"].as_str().unwrap_or("") {
            "look" => self.look(),
            "apps" => Ok(self.apps()),
            "open" => self.open(request["name"].as_str().unwrap_or("")),
            "press" => self.press(reference, request["double"] == true),
            "point" => {
                self.guard()?;
                let x = request["x"].as_f64().ok_or("Missing x.")? * self.scale;
                let y = request["y"].as_f64().ok_or("Missing y.")? * self.scale;
                self.click(x as i32, y as i32, request["double"] == true)?;
                Ok(Value::Null)
            }
            "type" => self.type_text(
                reference,
                request["text"].as_str().unwrap_or(""),
                request["add"] == true,
            ),
            "key" => self.key(request["key"].as_str().unwrap_or("")),
            "scroll" => self.scroll(reference, request["screens"].as_f64().unwrap_or(1.0)),
            "resume" => self.resume(),
            "screenshot" => self.screenshot(),
            "video_start" => Err("video:none".into()),
            "film" => picture(
                request["width"]
                    .as_f64()
                    .unwrap_or(960.0)
                    .clamp(320.0, 1600.0),
            )
            .map(|(_, image)| json!({ "image": image })),
            "save_screenshot" => self.save_screenshot(request["path"].as_str().unwrap_or_default()),
            "phone_start" => {
                self.automation()?;
                let hidden = front().ok().filter(|front| is_maxelle(&front.exe));
                if let Some(front) = &hidden {
                    let _ = unsafe { ShowWindow(front.window, SW_MINIMIZE) };
                }
                self.phone = Some(Phone {
                    hidden: hidden.map(|front| front.window.0 as isize),
                    posted: Instant::now(),
                    last: last_input(),
                    pointer: pointer(),
                    held: None,
                });
                Ok(Value::Null)
            }
            "phone_stop" => {
                if let Some(window) = self.phone.take().and_then(|phone| phone.hidden) {
                    let _ = unsafe { ShowWindow(HWND(window as *mut _), SW_SHOWNOACTIVATE) };
                }
                Ok(Value::Null)
            }
            "phone_at" => self.reached(screen_point(request)?),
            "phone_focused" => self.focused(),
            "phone_input" => self.phone_input(&request["input"]),
            _ => Err("Unknown operation.".into()),
        }
    }

    /// What a tap or a key of the phone would reach.
    fn described(&self, found: UIElement, exe: &str) -> Value {
        let mut at = found.clone();
        // A tap on the words of a button is a tap on the button.
        if let Ok(walker) = self.automation().and_then(|automation| {
            automation
                .get_control_view_walker()
                .map_err(|_| String::new())
        }) {
            for _ in 0..4 {
                if at.get_control_type().ok().and_then(role_name).is_some() {
                    break;
                }
                let Ok(parent) = walker.get_parent(&at) else {
                    break;
                };
                at = parent;
            }
        }
        let role = at.get_control_type().ok().and_then(role_name);
        let from = if role.is_some() { &at } else { &found };
        json!({
            "role": if from.is_password().unwrap_or(false) { "password" } else { role.unwrap_or("custom") },
            "name": clean(&from.get_name().unwrap_or_default(), 120),
            "app": exe.trim_end_matches(".exe"),
            // Whatever cannot be named is not touched.
            "closed": exe.is_empty() || is_closed(exe),
        })
    }
    fn reached(&self, (x, y): (i32, i32)) -> Result<Value, String> {
        let exe = app_of(unsafe { GetAncestor(WindowFromPoint(POINT { x, y }), GA_ROOT) });
        let found = self
            .automation()?
            .element_from_point(Point::new(x, y))
            .map_err(|_| "This place on the screen cannot be checked, so nothing was done.")?;
        Ok(self.described(found, &exe))
    }
    fn focused(&self) -> Result<Value, String> {
        let exe = front()?.exe;
        let found = self
            .automation()?
            .get_focused_element()
            .map_err(|_| "What has the keyboard cannot be checked, so nothing was done.")?;
        Ok(self.described(found, &exe))
    }

    /// Taps, scrolling and typing of the person themselves, from their phone.
    fn phone_input(&mut self, input: &Value) -> Result<Value, String> {
        let open = |reached: Value| {
            if reached["closed"] == true {
                return Err(at_computer(reached["app"].as_str().unwrap_or("This app")));
            }
            Ok(())
        };
        let mut held = self
            .phone
            .as_ref()
            .ok_or("The phone is not in control.")?
            .held;
        let kind = input["kind"].as_str().unwrap_or("");
        match kind {
            "down" | "up" => {
                let at = screen_point(input)?;
                let (down, up) = if input["button"] == "right" {
                    (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP)
                } else {
                    (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP)
                };
                if kind == "down" {
                    open(self.reached(at)?)?;
                }
                if kind == "down" || held.is_some() {
                    unsafe { SetCursorPos(at.0, at.1) }.map_err(|_| "Cannot move the pointer.")?;
                    nap(12);
                    let double = kind == "down" && input["count"].as_i64() == Some(2);
                    // Windows counts clicks by time, and the first one may be long ago.
                    if double {
                        send(&[mouse(down, 0), mouse(up, 0)])?;
                    }
                    send(&[mouse(if kind == "down" { down } else { up }, 0)])?;
                }
                held = (kind == "down").then_some(at);
            }
            "wheel" => {
                let at = screen_point(input)?;
                open(self.reached(at)?)?;
                unsafe { SetCursorPos(at.0, at.1) }.map_err(|_| "Cannot scroll.")?;
                let turns = (input["dy"].as_f64().unwrap_or(0.0) / 100.0).clamp(-20.0, 20.0) as i32;
                for _ in 0..turns.abs() {
                    send(&[mouse(MOUSEEVENTF_WHEEL, -120 * turns.signum())])?;
                    nap(8);
                }
            }
            "text" | "key" => {
                open(self.focused()?)?;
                if kind == "text" {
                    let words = input["text"].as_str().unwrap_or("");
                    let kept: String = words.chars().filter(|c| !c.is_control()).collect();
                    write(&kept)?;
                } else {
                    let key = PHONE_KEYS
                        .iter()
                        .find(|(name, _)| input["key"] == *name)
                        .ok_or("A phone cannot press this key.")?
                        .1;
                    self.chord(key)?;
                }
            }
            _ => return Err("Unknown input.".into()),
        }
        if let Some(phone) = &mut self.phone {
            phone.posted = Instant::now();
            phone.pointer = pointer();
            phone.held = held;
        }
        Ok(Value::Null)
    }

    fn automation(&self) -> Result<&UIAutomation, String> {
        self.automation
            .as_ref()
            .ok_or_else(|| "UI Automation is not available.".into())
    }
    fn element(&self, reference: usize) -> Result<&Element, String> {
        reference
            .checked_sub(1)
            .and_then(|index| self.elements.get(index))
            .ok_or_else(|| format!("There is no element {reference}. Look again."))
    }
    /// Input goes to whatever is in front, so it must still be the window the model saw.
    fn guard(&self) -> Result<(), String> {
        let front = front()?;
        if front.exe.is_empty() || is_closed(&front.exe) {
            return Err("This app is off limits for agents.".into());
        }
        if front.window.0 as isize != self.window {
            return Err(format!("{} came to the front. Look again.", front.exe));
        }
        Ok(())
    }

    fn apps(&self) -> Value {
        let list = powershell(
            "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Process | Where-Object MainWindowTitle | ForEach-Object { $_.ProcessName + '.exe' + [char]9 + $_.MainWindowTitle }",
            "",
        )
        .unwrap_or_default();
        let names: Vec<_> = list
            .lines()
            .filter_map(|line| line.split_once('\t'))
            .filter(|(exe, _)| !is_closed(exe))
            .map(|(exe, title)| format!("{} ({})", exe.trim_end_matches(".exe"), title.trim()))
            .collect();
        json!(names)
    }

    fn open(&mut self, name: &str) -> Result<Value, String> {
        let name = name.trim();
        if name.is_empty() || name.contains(['\\', '/', '*', '?', '[', '\0']) {
            return Err("Give the name of an app.".into());
        }
        let id = powershell(
            "[Console]::OutputEncoding=[Text.Encoding]::UTF8; $a=Get-StartApps; $m=@($a | Where-Object { $_.Name -eq $env:MAXELLE_NAME }) + @($a | Where-Object { $_.Name -like ($env:MAXELLE_NAME + '*') }); if ($m.Count) { $m[0].AppID }",
            name,
        )
        .ok_or_else(|| format!("There is no app called {name}."))?;
        let target = id.rsplit('\\').next().unwrap_or("").to_lowercase();
        let system = [
            "windowsterminal",
            "powershell",
            "immersivecontrolpanel",
            "controlpanel",
        ];
        if is_closed(&target) || system.iter().any(|word| id.to_lowercase().contains(word)) {
            return Err(format!("{name} is off limits for agents."));
        }
        let before = unsafe { GetForegroundWindow() };
        Command::new("explorer.exe")
            .arg(format!("shell:AppsFolder\\{id}"))
            .spawn()
            .map_err(|_| "Could not open the app.")?;
        let end = Instant::now() + Duration::from_secs(6);
        while Instant::now() < end {
            nap(80);
            let now = unsafe { GetForegroundWindow() };
            if !now.is_invalid() && now != before {
                nap(250);
                self.window = unsafe { GetForegroundWindow() }.0 as isize;
                self.elements.clear();
                break;
            }
        }
        Ok(Value::Null)
    }

    /// Brings back the window the model was working in.
    fn resume(&mut self) -> Result<Value, String> {
        // Windows lets a process change the front window only right after input.
        let _ = send(&[
            keyboard(0x12, 0, KEYBD_EVENT_FLAGS(0)),
            keyboard(0x12, 0, KEYEVENTF_KEYUP),
        ]);
        let _ = unsafe { SetForegroundWindow(HWND(self.window as *mut _)) };
        nap(150);
        Ok(Value::Null)
    }

    fn cache(&self) -> uiautomation::Result<UICacheRequest> {
        let request = self
            .automation
            .as_ref()
            .ok_or_else(|| uiautomation::Error::new(-1, "unavailable"))?
            .create_cache_request()?;
        for property in [
            UIProperty::Name,
            UIProperty::ControlType,
            UIProperty::BoundingRectangle,
            UIProperty::IsEnabled,
            UIProperty::IsOffscreen,
            UIProperty::IsPassword,
            UIProperty::HasKeyboardFocus,
            UIProperty::ValueValue,
        ] {
            request.add_property(property)?;
        }
        Ok(request)
    }

    fn look(&mut self) -> Result<Value, String> {
        self.elements.clear();
        self.window = 0;
        let front = front()?;
        if front.exe.is_empty() || is_closed(&front.exe) {
            return Ok(json!({ "app": front.exe, "closed": true, "items": [] }));
        }
        let failed = |_| "Could not read this window.".to_string();
        let automation = self.automation()?;
        let root = automation
            .element_from_handle(Handle::from(front.window))
            .map_err(failed)?;
        let title = root.get_name().unwrap_or_default();
        let all = root
            .find_all_build_cache(
                TreeScope::Descendants,
                &automation.get_control_view_condition().map_err(failed)?,
                &self.cache().map_err(failed)?,
            )
            .map_err(failed)?;
        self.window = front.window.0 as isize;
        let mut items = Vec::new();
        let mut cut = false;
        for ui in all {
            if items.len() >= MAX_ELEMENTS {
                cut = true;
                break;
            }
            let Ok(kind) = ui.get_cached_control_type() else {
                continue;
            };
            let Ok(area) = ui.get_cached_bounding_rectangle() else {
                continue;
            };
            if ui.is_cached_offscreen().unwrap_or(false)
                || area.get_right() <= area.get_left()
                || area.get_bottom() <= area.get_top()
            {
                continue;
            }
            let name = ui.get_cached_name().unwrap_or_default();
            let Some(role) = role_name(kind) else {
                let words = clean(&name, 600);
                if kind == ControlType::Text && !words.is_empty() {
                    items.push(json!({ "text": words }));
                }
                continue;
            };
            let secret = ui.is_cached_password().unwrap_or(false);
            let role = if secret { "password" } else { role };
            let value = if secret {
                String::new()
            } else {
                ui.get_cached_property_value(UIProperty::ValueValue)
                    .and_then(|value| value.get_string())
                    .unwrap_or_default()
            };
            self.elements.push(Element {
                role,
                x: (area.get_left() + area.get_right()) / 2,
                y: (area.get_top() + area.get_bottom()) / 2,
                ui: ui.clone(),
            });
            items.push(json!({
                "ref": self.elements.len(),
                "role": role,
                "name": clean(&name, 120),
                "value": if role == "textbox" { lines(&value) } else { clean(&value, 80) },
                "off": !ui.is_cached_enabled().unwrap_or(true),
                "focused": ui.has_cached_keyboard_focus().unwrap_or(false),
            }));
        }
        Ok(json!({
            "app": front.exe.trim_end_matches(".exe"),
            "window": clean(&title, 160), "items": items, "cut": cut,
        }))
    }

    fn click(&self, x: i32, y: i32, double: bool) -> Result<(), String> {
        unsafe { SetCursorPos(x, y) }.map_err(|_| "Cannot move the pointer.")?;
        nap(12);
        for _ in 0..if double { 2 } else { 1 } {
            send(&[mouse(MOUSEEVENTF_LEFTDOWN, 0), mouse(MOUSEEVENTF_LEFTUP, 0)])?;
            nap(20);
        }
        Ok(())
    }

    fn press(&mut self, reference: usize, double: bool) -> Result<Value, String> {
        self.guard()?;
        let element = self.element(reference)?;
        let ui = &element.ui;
        // Works without moving the pointer.
        let done = !double
            && match element.role {
                "button" | "link" | "menuitem" => {
                    ui.get_pattern::<UIInvokePattern>()
                        .and_then(|p| p.invoke())
                        .is_ok()
                        || ui
                            .get_pattern::<UIExpandCollapsePattern>()
                            .and_then(|p| p.expand())
                            .is_ok()
                        || ui
                            .get_pattern::<UITogglePattern>()
                            .and_then(|p| p.toggle())
                            .is_ok()
                }
                "checkbox" => ui
                    .get_pattern::<UITogglePattern>()
                    .and_then(|p| p.toggle())
                    .is_ok(),
                "radio" | "tab" => ui
                    .get_pattern::<UISelectionItemPattern>()
                    .and_then(|p| p.select())
                    .is_ok(),
                "combobox" => ui
                    .get_pattern::<UIExpandCollapsePattern>()
                    .and_then(|p| p.expand())
                    .is_ok(),
                _ => false,
            };
        if !done {
            self.click(element.x, element.y, double)?;
        }
        Ok(Value::Null)
    }

    /// Waits for a place to type, because a new window takes a moment to appear and letters
    /// sent before that are lost. Tells whether the field is a secret one.
    fn focused_field(&self, wait: Duration) -> Result<bool, String> {
        let automation = self.automation()?;
        let end = Instant::now() + wait;
        loop {
            if let Ok(focused) = automation.get_focused_element() {
                // Editors that draw themselves report only a pane, a group or a custom control.
                if matches!(
                    focused.get_control_type(),
                    Ok(ControlType::Edit
                        | ControlType::Document
                        | ControlType::ComboBox
                        | ControlType::Pane
                        | ControlType::Group
                        | ControlType::Custom)
                ) {
                    return Ok(focused.is_password().unwrap_or(false));
                }
            }
            if Instant::now() > end {
                return Err("No text field is active. Click one first.".into());
            }
            nap(40);
        }
    }

    fn type_text(&mut self, reference: usize, value: &str, add: bool) -> Result<Value, String> {
        self.guard()?;
        const SECRET: &str = "Only the person fills in this field. Use hand_over.";
        if reference > 0 {
            let element = self.element(reference)?;
            if element.role == "password" {
                return Err(SECRET.into());
            }
            if element.ui.set_focus().is_err() {
                self.click(element.x, element.y, false)?;
            }
            nap(30);
            if !add && !value.contains('\n') {
                let whole = element
                    .ui
                    .get_pattern::<UIValuePattern>()
                    .and_then(|pattern| pattern.set_value(value));
                if whole.is_ok() {
                    return Ok(Value::Null);
                }
            }
            self.chord(if add { "ctrl+end" } else { "ctrl+a" })?;
            nap(20);
        }
        let sum = reference == 0 && is_sum(value);
        let field = self.focused_field(if sum { SUM_WAIT } else { FIELD_WAIT });
        if sum && field.is_err() {
            for letter in value.chars().filter(|c| *c != ' ') {
                write(letter.encode_utf8(&mut [0; 4]))?;
            }
            return Ok(Value::Null);
        }
        if field? {
            return Err(SECRET.into());
        }
        if value.is_empty() {
            self.chord("backspace")?;
        }
        for line in value.split_inclusive('\n') {
            let words = line.trim_end_matches(['\r', '\n']);
            write(words)?;
            if line.ends_with('\n') {
                self.chord("shift+enter")?;
            }
        }
        nap(30);
        Ok(Value::Null)
    }

    fn chord(&mut self, keys: &str) -> Result<(), String> {
        let mut codes = Vec::new();
        for part in keys.to_lowercase().split('+').map(str::trim) {
            codes.push(match part {
                "cmd" | "ctrl" | "control" | "meta" | "command" => 0x11,
                "shift" => 0x10,
                "alt" | "option" => 0x12,
                key => key_code(key).ok_or_else(|| format!("Unknown key \"{keys}\"."))?,
            });
        }
        if codes.contains(&ESCAPE) {
            self.quiet_until = Instant::now() + Duration::from_millis(400);
        }
        let extended = |code: u16| {
            if (0x21..=0x2E).contains(&code) {
                KEYEVENTF_EXTENDEDKEY
            } else {
                KEYBD_EVENT_FLAGS(0)
            }
        };
        let down = codes.iter().map(|code| keyboard(*code, 0, extended(*code)));
        let up = codes
            .iter()
            .rev()
            .map(|code| keyboard(*code, 0, extended(*code) | KEYEVENTF_KEYUP));
        send(&down.chain(up).collect::<Vec<_>>())?;
        nap(12);
        Ok(())
    }
    fn key(&mut self, keys: &str) -> Result<Value, String> {
        self.guard()?;
        let wanted = keys.to_lowercase();
        // Switching apps by keyboard would lead around the guard.
        if wanted.contains("alt") && (wanted.contains("tab") || wanted.contains("esc"))
            || wanted.contains("esc") && (wanted.contains("ctrl") || wanted.contains("cmd"))
        {
            return Err("Use open to switch apps.".into());
        }
        let focus = |helper: &Self| {
            let automation = helper.automation.as_ref()?;
            automation.get_focused_element().ok()?.get_runtime_id().ok()
        };
        let app = front()?.exe;
        let before = focus(self);
        self.chord(keys)?;
        // These open a window or a field. The next action is meant for it, not for the old one.
        let opens = matches!(
            wanted.replace(' ', "").replace("cmd", "ctrl").as_str(),
            "ctrl+n" | "ctrl+t" | "ctrl+o" | "ctrl+f" | "ctrl+l" | "ctrl+k"
        );
        let end = Instant::now() + Duration::from_millis(900);
        while opens && Instant::now() < end && focus(self) == before {
            nap(30);
        }
        // A new window of the same app is still the app the person agreed to.
        if opens {
            if let Ok(now) = front() {
                if now.exe == app {
                    self.window = now.window.0 as isize;
                }
            }
        }
        Ok(Value::Null)
    }

    fn scroll(&mut self, reference: usize, screens: f64) -> Result<Value, String> {
        self.guard()?;
        let (x, y) = if reference > 0 {
            let element = self.element(reference)?;
            (element.x, element.y)
        } else {
            let area = self
                .automation()?
                .element_from_handle(Handle::from(front()?.window))
                .and_then(|window| window.get_bounding_rectangle())
                .map_err(|_| "There is no window to scroll.")?;
            (
                (area.get_left() + area.get_right()) / 2,
                (area.get_top() + area.get_bottom()) / 2,
            )
        };
        unsafe { SetCursorPos(x, y) }.map_err(|_| "Cannot scroll.")?;
        let turns = (screens.clamp(-10.0, 10.0) * 6.0) as i32;
        for _ in 0..turns.abs() {
            send(&[mouse(MOUSEEVENTF_WHEEL, -120 * turns.signum())])?;
            nap(8);
        }
        nap(120);
        Ok(Value::Null)
    }

    /// The file stays with the person and the model never sees it, so any app may be in front.
    fn save_screenshot(&self, path: &str) -> Result<Value, String> {
        powershell(
            "Add-Type -AssemblyName System.Drawing,System.Windows.Forms; $b=[Windows.Forms.Screen]::PrimaryScreen.Bounds; $i=New-Object Drawing.Bitmap $b.Width,$b.Height; $g=[Drawing.Graphics]::FromImage($i); $g.CopyFromScreen($b.Location,[Drawing.Point]::Empty,$b.Size); $i.Save($env:MAXELLE_NAME,[Drawing.Imaging.ImageFormat]::Png); 'saved'",
            path,
        )
        .map(|_| Value::Null)
        .ok_or_else(|| "Could not save a picture of the screen.".into())
    }

    fn screenshot(&mut self) -> Result<Value, String> {
        self.guard()?;
        let (width, image) = picture(1440.0)?;
        self.scale = f64::from(unsafe { GetSystemMetrics(SM_CXSCREEN) }) / width;
        Ok(json!({ "image": image }))
    }
}

/// Types letters wherever the keyboard is.
fn write(words: &str) -> Result<(), String> {
    let units: Vec<u16> = words.encode_utf16().collect();
    for part in units.chunks(32) {
        let inputs: Vec<INPUT> = part
            .iter()
            .flat_map(|unit| {
                [
                    keyboard(0, *unit, KEYEVENTF_UNICODE),
                    keyboard(0, *unit, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP),
                ]
            })
            .collect();
        send(&inputs)?;
        nap(6);
    }
    Ok(())
}

/// The main screen as JPEG in base64, and how wide it became.
fn picture(most: f64) -> Result<(f64, String), String> {
    let script = format!(
        "Add-Type -AssemblyName System.Drawing,System.Windows.Forms; $b=[Windows.Forms.Screen]::PrimaryScreen.Bounds; $i=New-Object Drawing.Bitmap $b.Width,$b.Height; $g=[Drawing.Graphics]::FromImage($i); $g.CopyFromScreen($b.Location,[Drawing.Point]::Empty,$b.Size); $w=[Math]::Min({most:.0},$b.Width); $s=New-Object Drawing.Bitmap $i,$w,([int]($b.Height*$w/$b.Width)); $m=New-Object IO.MemoryStream; $s.Save($m,[Drawing.Imaging.ImageFormat]::Jpeg); \"$w \" + [Convert]::ToBase64String($m.ToArray())"
    );
    let output = powershell(&script, "").ok_or("Could not take a picture of the screen.")?;
    let (width, image) = output
        .split_once(' ')
        .ok_or("Could not take a picture of the screen.")?;
    let width: f64 = width.parse().map_err(|_| "Could not read the picture.")?;
    Ok((width, image.to_string()))
}

fn key_code(name: &str) -> Option<u16> {
    Some(match name {
        "enter" | "return" => 0x0D,
        "tab" => 0x09,
        "space" => 0x20,
        "backspace" => 0x08,
        "escape" | "esc" => ESCAPE,
        "pageup" => 0x21,
        "pagedown" => 0x22,
        "end" => 0x23,
        "home" => 0x24,
        "left" => 0x25,
        "up" => 0x26,
        "right" => 0x27,
        "down" => 0x28,
        "delete" => 0x2E,
        "-" => 0xBD,
        "=" => 0xBB,
        "," => 0xBC,
        "." => 0xBE,
        "/" => 0xBF,
        _ => {
            let mut letters = name.bytes();
            match (letters.next(), letters.next()) {
                (Some(key), None) if key.is_ascii_alphanumeric() => {
                    u16::from(key.to_ascii_uppercase())
                }
                _ => return None,
            }
        }
    })
}
