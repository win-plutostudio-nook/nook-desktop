use block2::RcBlock;
use objc2::runtime::Bool;
use objc2_av_foundation::{
    AVAuthorizationStatus as Status, AVCaptureDevice, AVMediaType, AVMediaTypeAudio, AVMediaTypeVideo,
};
use tauri::{async_runtime::channel, WebviewWindow};
use tauri_plugin_opener::OpenerExt;

#[derive(serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Access {
    Allowed,
    Denied,
    Restricted,
}

fn main_only(window: &WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Main window required".into());
    }
    Ok(())
}

fn video() -> Result<&'static AVMediaType, &'static str> {
    // SAFETY: AVFoundation provides a static video media type on macOS.
    unsafe { AVMediaTypeVideo }.ok_or("Camera unavailable")
}

fn status() -> Result<Status, &'static str> {
    // SAFETY: We pass only the supported AVMediaTypeVideo constant.
    Ok(unsafe { AVCaptureDevice::authorizationStatusForMediaType(video()?) })
}

// The macOS decision is separate from the one-shot WebKit grant. A reply to
// a closed mirror must never arm the webview or start a capture session.
#[tauri::command]
pub async fn camera_access(window: WebviewWindow) -> Result<Access, String> {
    main_only(&window)?;
    let mut access = status()?;
    if access == Status::NotDetermined {
        let (tx, mut rx) = channel(1);
        {
            let reply = RcBlock::new(move |_: Bool| {
                let _ = tx.try_send(());
            });
            // SAFETY: AVFoundation copies the completion block. It owns only
            // a thread-safe sender, and video is a supported capture type.
            unsafe {
                AVCaptureDevice::requestAccessForMediaType_completionHandler(video()?, &reply)
            };
        }
        rx.recv().await.ok_or("Camera request interrupted")?;
        access = status()?;
    }
    match access {
        Status::Authorized => Ok(Access::Allowed),
        Status::Denied => Ok(Access::Denied),
        Status::Restricted => Ok(Access::Restricted),
        _ => Err("Camera authorization unavailable".into()),
    }
}

#[tauri::command]
pub fn camera_settings(window: WebviewWindow) -> Result<(), String> {
    main_only(&window)?;
    window
        .opener()
        .open_url(
            "x-apple.systempreferences:com.apple.preference.security?Privacy_Camera",
            None::<&str>,
        )
        .map_err(|e| e.to_string())
}

// Ask through the main app so the permission belongs to the Nook bundle.
#[tauri::command]
pub async fn meeting_microphone(window: WebviewWindow) -> Result<bool, String> {
    main_only(&window)?;
    // SAFETY: AVFoundation provides the static audio media type and copies the block.
    let audio = unsafe { AVMediaTypeAudio }.ok_or("Microphone unavailable")?;
    let status = unsafe { AVCaptureDevice::authorizationStatusForMediaType(audio) };
    if status != Status::NotDetermined {
        return Ok(status == Status::Authorized);
    }
    let (tx, mut rx) = channel(1);
    {
        let reply = RcBlock::new(move |granted: Bool| {
            let _ = tx.try_send(granted.as_bool());
        });
        unsafe { AVCaptureDevice::requestAccessForMediaType_completionHandler(audio, &reply) };
    }
    rx.recv().await.ok_or("Microphone request interrupted".into())
}
