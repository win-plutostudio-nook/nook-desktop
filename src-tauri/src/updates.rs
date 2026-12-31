use std::{sync::Mutex, time::Duration};
use tauri::{ipc::Channel, Manager, State, WebviewWindow};
use tauri_plugin_updater::{Update, UpdaterExt};

type Result<T> = std::result::Result<T, &'static str>;

#[derive(Default)]
pub struct Updates {
    checked: Mutex<Option<Update>>,
    ready: Mutex<Option<(Update, Vec<u8>)>>,
    // Briefly held while opening a quick-entry window, or through installation.
    pub lifecycle: Mutex<()>,
}

fn main_only(window: &WebviewWindow) -> Result<()> {
    if window.label() != "main" {
        return Err("请从主窗口更新");
    }
    Ok(())
}

fn same_origin(url: &reqwest::Url, endpoint: &str) -> bool {
    url.scheme() == "https"
        && reqwest::Url::parse(endpoint).is_ok_and(|trusted| trusted.origin() == url.origin())
}

#[tauri::command]
pub async fn check_update(
    window: WebviewWindow,
    state: State<'_, Updates>,
) -> Result<Option<String>> {
    main_only(&window)?;
    let app = window.app_handle();
    let endpoint = app.config().plugins.0["updater"]["endpoints"][0]
        .as_str()
        .ok_or("未配置更新地址")?;
    state.ready.lock().unwrap().take();
    state.checked.lock().unwrap().take();
    let mut candidate = app
        .updater_builder()
        .timeout(Duration::from_secs(15))
        .configure_client(|c| c.redirect(reqwest::redirect::Policy::none()))
        .build()
        .map_err(|_| "更新配置异常")?
        .check()
        .await
        .map_err(|_| "无法检查更新，请稍后重试")?;
    if let Some(ref mut update) = candidate {
        if !same_origin(&update.download_url, endpoint) {
            return Err("更新来源不匹配");
        }
        update.timeout = Some(Duration::from_secs(120));
    }
    let version = candidate.as_ref().map(|u| u.version.clone());
    *state.checked.lock().unwrap() = candidate;
    Ok(version)
}

#[tauri::command]
pub async fn download_update(
    window: WebviewWindow,
    state: State<'_, Updates>,
    version: String,
    progress: Channel<u8>,
) -> Result<()> {
    main_only(&window)?;
    let update = state
        .checked
        .lock()
        .unwrap()
        .take()
        .filter(|u| u.version == version)
        .ok_or("请重新检查更新")?;
    let mut received = 0u64;
    let mut last = 0;
    // Tauri verifies the signature and its signed version before returning bytes.
    let bytes = update
        .download(
            |len, total| {
                received += len as u64;
                if let Some(total) = total.filter(|n| *n > 0) {
                    let percent = (received * 100 / total).min(99) as u8;
                    if percent > last {
                        last = percent;
                        let _ = progress.send(percent);
                    }
                }
            },
            || {},
        )
        .await
        .map_err(|_| "下载或签名校验失败")?;
    *state.ready.lock().unwrap() = Some((update, bytes));
    Ok(())
}

#[tauri::command]
pub async fn install_update(window: WebviewWindow, state: State<'_, Updates>) -> Result<()> {
    main_only(&window)?;
    let app = window.app_handle();
    let _guard = state.lifecycle.try_lock().map_err(|_| "请先处理速记窗口")?;
    let (update, bytes) = state.ready.lock().unwrap().take().ok_or("请重新检查更新")?;
    if app.get_webview_window("capture").is_some() {
        return Err("请先保存或关闭速记窗口");
    }
    // On macOS, replace what is inside the bundle so Nook.app stays the same file
    // and keeps its Dock icon; the plugin swaps the whole bundle, which the Dock
    // follows into a temporary folder. The plugin remains the fallback, since it can
    // ask for an administrator password.
    #[cfg(target_os = "macos")]
    if let Some(bundle) = mac_bundle() {
        if replace_contents(&bundle, &bytes).is_ok() {
            relaunch_after_exit(&bundle);
            app.exit(0);
            return Ok(());
        }
    }
    // Windows installer relaunches automatically. Other platforms restart here.
    update
        .install(bytes)
        .map_err(|_| "未能安装更新，请检查安装权限")?;
    app.request_restart();
    Ok(())
}

#[cfg(target_os = "macos")]
fn mac_bundle() -> Option<std::path::PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let contents = exe.parent()?.parent()?;
    let bundle = contents.parent()?;
    (contents.file_name()? == "Contents" && bundle.extension()? == "app")
        .then(|| bundle.to_path_buf())
}

/// Opens the bundle once this process has exited, so LaunchServices starts it as
/// the same app instead of a second instance.
#[cfg(target_os = "macos")]
fn relaunch_after_exit(bundle: &std::path::Path) {
    use std::os::unix::process::CommandExt;
    use std::process::{Command, Stdio};
    let _ = Command::new("/bin/sh")
        .arg("-c")
        .arg("while /bin/kill -0 \"$1\" 2>/dev/null; do sleep 0.1; done; exec /usr/bin/open \"$2\"")
        .arg("sh")
        .arg(std::process::id().to_string())
        .arg(bundle)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0)
        .spawn();
}

/// Replaces `bundle/Contents` with the `Contents` of the single app in the archive,
/// leaving the bundle directory itself, and so its file identity, in place. Work
/// happens in a temporary directory on the bundle's volume; on any error before the
/// exchange, the bundle is untouched.
#[cfg(unix)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn replace_contents(bundle: &std::path::Path, archive: &[u8]) -> std::io::Result<()> {
    use std::io::{Error, ErrorKind};
    use std::os::unix::fs::MetadataExt;
    let parent = bundle.parent().ok_or(ErrorKind::NotFound)?;
    let dev = std::fs::metadata(bundle)?.dev();
    let root = [std::env::temp_dir(), parent.to_path_buf()]
        .into_iter()
        .find(|d| std::fs::metadata(d).is_ok_and(|m| m.dev() == dev))
        .ok_or(ErrorKind::Unsupported)?;
    let work = tempfile::Builder::new()
        .prefix("nook-update")
        .tempdir_in(root)?;
    // `unpack` refuses entries that would land outside the directory.
    tar::Archive::new(flate2::read::GzDecoder::new(archive)).unpack(work.path())?;
    let mut apps = std::fs::read_dir(work.path())?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.extension().is_some_and(|x| x == "app"));
    let (Some(app), None) = (apps.next(), apps.next()) else {
        return Err(Error::new(ErrorKind::InvalidData, "expected one app"));
    };
    let staged = app.join("Contents");
    if !staged.join("Info.plist").is_file() {
        return Err(Error::new(ErrorKind::InvalidData, "missing Info.plist"));
    }
    let current = bundle.join("Contents");
    if swap(&staged, &current).is_err() {
        let old = work.path().join("previous");
        std::fs::rename(&current, &old)?;
        if let Err(e) = std::fs::rename(&staged, &current) {
            let _ = std::fs::rename(&old, &current);
            return Err(e);
        }
    }
    // A newer modification date makes LaunchServices read the new Info.plist.
    let _ = std::fs::File::open(bundle).and_then(|f| f.set_modified(std::time::SystemTime::now()));
    Ok(())
}

/// Exchanges two directories in one step (APFS).
#[cfg(target_os = "macos")]
fn swap(a: &std::path::Path, b: &std::path::Path) -> std::io::Result<()> {
    use std::os::unix::ffi::OsStrExt;
    let a = std::ffi::CString::new(a.as_os_str().as_bytes())?;
    let b = std::ffi::CString::new(b.as_os_str().as_bytes())?;
    // SAFETY: both are valid NUL-terminated paths that outlive the call.
    match unsafe { libc::renamex_np(a.as_ptr(), b.as_ptr(), libc::RENAME_SWAP) } {
        0 => Ok(()),
        _ => Err(std::io::Error::last_os_error()),
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
#[allow(dead_code)]
fn swap(_: &std::path::Path, _: &std::path::Path) -> std::io::Result<()> {
    Err(std::io::ErrorKind::Unsupported.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    fn archive(version: &str) -> Vec<u8> {
        let mut tar = tar::Builder::new(flate2::write::GzEncoder::new(
            Vec::new(),
            flate2::Compression::fast(),
        ));
        for (path, body) in [
            ("Nook.app/Contents/Info.plist", version),
            ("Nook.app/Contents/MacOS/nook", version),
        ] {
            let mut h = tar::Header::new_gnu();
            h.set_size(body.len() as u64);
            h.set_mode(0o755);
            h.set_cksum();
            tar.append_data(&mut h, path, body.as_bytes()).unwrap();
        }
        tar.into_inner().unwrap().finish().unwrap()
    }

    #[cfg(unix)]
    #[test]
    fn update_keeps_the_bundle_directory() {
        use std::os::unix::fs::MetadataExt;
        let dir = tempfile::tempdir().unwrap();
        let bundle = dir.path().join("Nook.app");
        std::fs::create_dir_all(bundle.join("Contents/MacOS")).unwrap();
        std::fs::write(bundle.join("Contents/Info.plist"), "1.2.0").unwrap();
        std::fs::write(bundle.join("Contents/Stale"), "").unwrap();
        let inode = std::fs::metadata(&bundle).unwrap().ino();
        replace_contents(&bundle, &archive("1.2.1")).unwrap();
        assert_eq!(std::fs::metadata(&bundle).unwrap().ino(), inode);
        let read = |p: &str| std::fs::read_to_string(bundle.join(p)).unwrap();
        assert_eq!(read("Contents/Info.plist"), "1.2.1");
        assert_eq!(read("Contents/MacOS/nook"), "1.2.1");
        assert!(!bundle.join("Contents/Stale").exists());
        // A broken archive leaves the installed app as it was.
        assert!(replace_contents(&bundle, b"not gzip").is_err());
        assert_eq!(read("Contents/Info.plist"), "1.2.1");
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }
    #[test]
    fn restrict_package_origin() {
        let endpoint = "https://updates.example/latest.json";
        for (url, expected) in [
            ("https://updates.example/v1/package", true),
            ("http://updates.example/v1/package", false),
            ("https://updates.example.evil.test/v1/package", false),
            ("https://updates.example:9443/v1/package", false),
        ] {
            assert_eq!(same_origin(&url.parse().unwrap(), endpoint), expected);
        }
    }
}
