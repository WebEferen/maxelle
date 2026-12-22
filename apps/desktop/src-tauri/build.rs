fn main() {
    let commands = tauri_build::AppManifest::new().commands(&[
        "load_workspace",
        "save_workspace",
        "notify_reminder",
        "request_notifications",
        "provider_status",
        "set_api_key",
        "forget_api_key",
        "runtime_request",
        "voice_start",
        "voice_stop",
        "voice_discard",
        "voice_transcribe",
        "voice_on_device",
        "permission_status",
        "permission_request",
        "permission_open",
        "app_reopen",
        "open_link",
        "control_banner",
        "control_banner_state",
        "control_banner_answer",
        "focus_state",
        "focus_current",
        "focus_layout",
        "focus_say",
        "focus_act",
        "focus_rest",
        "focus_veil",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(commands))
        .expect("cannot build Maxelle's desktop manifest");
}
