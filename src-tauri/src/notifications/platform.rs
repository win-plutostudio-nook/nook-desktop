#[derive(serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    #[cfg(target_os = "macos")]
    Prompt,
    #[cfg(any(target_os = "macos", windows))]
    Allowed,
    #[cfg(any(target_os = "macos", windows))]
    Denied,
    Unknown,
}

#[cfg(target_os = "macos")]
pub async fn status(_: &str, request: bool) -> Result<Status, String> {
    use mac_usernotifications::{get_notification_settings, request_auth, AuthorizationStatus};
    let read = || async {
        get_notification_settings()
            .await
            .map(|s| s.authorization_status)
            .map_err(|e| e.to_string())
    };
    let mut current = read().await?;
    if request && current == AuthorizationStatus::NotDetermined {
        request_auth().await.map_err(|e| e.to_string())?;
        current = read().await?;
    }
    Ok(match current {
        AuthorizationStatus::NotDetermined => Status::Prompt,
        AuthorizationStatus::Denied => Status::Denied,
        AuthorizationStatus::Authorized | AuthorizationStatus::Ephemeral => Status::Allowed,
        AuthorizationStatus::Provisional | AuthorizationStatus::Unknown => Status::Unknown,
    })
}

#[cfg(windows)]
pub async fn status(id: &str, _: bool) -> Result<Status, String> {
    use windows::UI::Notifications::{NotificationSetting, ToastNotificationManager};
    let setting = ToastNotificationManager::CreateToastNotifierWithId(&id.into())
        .and_then(|notifier| notifier.Setting());
    Ok(match setting {
        Ok(NotificationSetting::Enabled) => Status::Allowed,
        Ok(_) => Status::Denied,
        Err(_) => Status::Unknown,
    })
}

#[cfg(not(any(target_os = "macos", windows)))]
pub async fn status(_: &str, _: bool) -> Result<Status, String> {
    Ok(Status::Unknown)
}

#[cfg(target_os = "macos")]
pub fn send(_: &str, title: &str, body: &str) -> Result<(), String> {
    use mac_usernotifications::{blocking, Notification};
    // Enqueue only. Delivery never requests authorization, including after an import.
    blocking::send(Notification::new().title(title).message(body))
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[cfg(not(target_os = "macos"))]
pub fn send(_id: &str, title: &str, body: &str) -> Result<(), String> {
    let mut notification = notify_rust::Notification::new();
    #[cfg(windows)]
    notification.app_id(_id);
    #[cfg(not(windows))]
    notification.appname("Nook").auto_icon();
    notification
        .summary(title)
        .body(body)
        .show()
        .map(|_| ())
        .map_err(|e| e.to_string())
}
