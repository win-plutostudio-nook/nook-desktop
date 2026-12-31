mod platform;

use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_opener::OpenerExt;

fn main_only(window: &WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Main window required".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn notification_status(
    window: WebviewWindow,
    request: bool,
) -> Result<platform::Status, String> {
    main_only(&window)?;
    platform::status(&window.config().identifier, request).await
}

#[tauri::command]
pub fn notification_settings(window: WebviewWindow) -> Result<(), String> {
    main_only(&window)?;
    // Only system-defined destinations, never a URL supplied by the webview.
    let url = if cfg!(target_os = "macos") {
        format!(
            "x-apple.systempreferences:com.apple.preference.notifications?id={}",
            window.config().identifier
        )
    } else if cfg!(windows) {
        "ms-settings:notifications".to_owned()
    } else {
        return Err("No common notification settings on this desktop".into());
    };
    window
        .opener()
        .open_url(url, None::<&str>)
        .map_err(|e| e.to_string())
}

// Called from the reminder clock or a blocking worker, never the UI thread.
pub fn send(app: &AppHandle, title: &str, body: &str) -> Result<(), String> {
    platform::send(&app.config().identifier, title, body)
}

#[tauri::command]
pub async fn test_notification(window: WebviewWindow, app: AppHandle) -> Result<(), String> {
    main_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        if crate::desktop::english(&app) {
            send(&app, "Nook", "Test notification")
        } else {
            send(&app, "间白", "测试通知")
        }
    })
    .await
    .map_err(|e| e.to_string())?
}
