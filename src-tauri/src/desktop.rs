use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use std::{
    fs,
    io::Write,
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    webview::{PermissionKind, PermissionResponse},
    AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_dialog::DialogExt;
use tempfile::NamedTempFile;

type Result<T> = std::result::Result<T, String>;
struct Store(Mutex<Connection>);
// The webview resolves "follow system" and reports "zh" or "en".
struct English(AtomicBool);
#[derive(Default)]
struct MirrorCamera(AtomicBool);
struct TrayItems([MenuItem<tauri::Wry>; 4]);

pub fn english(app: &AppHandle) -> bool {
    app.state::<English>().0.load(Ordering::Relaxed)
}
fn labels(en: bool) -> [&'static str; 4] {
    if en {
        ["Open Nook", "New task", "New note", "Quit"]
    } else {
        ["打开间白", "新增任务", "写随记", "退出"]
    }
}
fn title(en: bool) -> &'static str {
    if en {
        "Nook"
    } else {
        "Nook · 间白"
    }
}
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn init(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch(
        "PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
       CREATE TABLE IF NOT EXISTS entries(id TEXT PRIMARY KEY,content TEXT NOT NULL);",
    )
}

#[derive(Deserialize)]
struct Change {
    id: String,
    content: Option<String>,
}

fn write(db: &mut Connection, changes: Vec<Change>) -> rusqlite::Result<()> {
    let tx = db.transaction()?;
    for row in changes {
        match row.content {
            Some(value) => tx.execute(
                "INSERT OR REPLACE INTO entries(id,content) VALUES(?1,?2)",
                params![row.id, value],
            )?,
            None => tx.execute("DELETE FROM entries WHERE id=?1", [row.id])?,
        };
    }
    tx.commit()
}

#[tauri::command]
async fn store(db: State<'_, Store>, changes: Vec<Change>) -> Result<()> {
    let mut lock = db.0.lock().map_err(err)?;
    write(&mut lock, changes).map_err(err)
}

#[tauri::command]
async fn load(db: State<'_, Store>, id: String) -> Result<Option<String>> {
    let lock = db.0.lock().map_err(err)?;
    lock.query_row("SELECT content FROM entries WHERE id=?1", [id], |r| {
        r.get(0)
    })
    .optional()
    .map_err(err)
}

#[tauri::command]
async fn index(db: State<'_, Store>) -> Result<Vec<String>> {
    let lock = db.0.lock().map_err(err)?;
    let mut q = lock.prepare("SELECT id FROM entries").map_err(err)?;
    let rows = q.query_map([], |r| r.get(0)).map_err(err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(err)
}

// Keep the previous destination intact on cancellation, short writes or read-back errors.
fn save_atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    let mut tmp = NamedTempFile::new_in(path.parent().ok_or("无效路径")?).map_err(err)?;
    tmp.write_all(bytes).map_err(err)?;
    tmp.as_file().sync_all().map_err(err)?;
    if fs::read(tmp.path()).map_err(err)? != bytes {
        return Err("文件校验失败".into());
    }
    tmp.persist(path).map_err(err)?;
    Ok(())
}

#[tauri::command]
async fn save_file(app: AppHandle, name: String, base64: String) -> Result<bool> {
    let name = name.replace(['/', '\\', ':', '\0'], "_");
    if let Some(path) = app.dialog().file().set_file_name(name).blocking_save_file() {
        let bytes = STANDARD.decode(base64).map_err(err)?;
        save_atomic(&path.into_path().map_err(err)?, &bytes)?;
        return Ok(true);
    }
    Ok(false)
}

#[tauri::command]
async fn confirm_restore(app: AppHandle) -> bool {
    app.dialog()
        .message(if english(&app) {
            "Replace current data with the backup?"
        } else {
            "用备份替换当前数据？"
        })
        .title(if english(&app) { "Nook" } else { "间白" })
        .buttons(tauri_plugin_dialog::MessageDialogButtons::OkCancel)
        .blocking_show()
}

#[tauri::command]
async fn pick_backup(app: AppHandle) -> Result<Option<String>> {
    app.dialog()
        .file()
        .add_filter("Nook", &["json"])
        .blocking_pick_file()
        .map(|file| fs::read_to_string(file.into_path().map_err(err)?).map_err(err))
        .transpose()
}

pub fn reveal(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

#[tauri::command]
fn set_language(app: AppHandle, lang: String) -> Result<()> {
    let en = match lang.as_str() {
        "en" => true,
        "zh" => false,
        _ => return Err("无效语言".into()),
    };
    app.state::<English>().0.store(en, Ordering::Relaxed);
    for (item, text) in app.state::<TrayItems>().0.iter().zip(labels(en)) {
        item.set_text(text).map_err(err)?;
    }
    if let Some(tray) = app.tray_by_id("nook") {
        tray.set_tooltip(Some(title(en))).map_err(err)?;
    }
    if let Some(w) = app.get_webview_window("main") {
        w.set_title(title(en)).map_err(err)?;
    }
    Ok(())
}

#[tauri::command]
async fn capture(app: AppHandle, kind: String, dark: bool, lang: String) -> Result<()> {
    let updates = app.state::<crate::updates::Updates>();
    let _guard = updates.lifecycle.try_lock().map_err(|_| "正在更新")?;
    if kind != "note" && kind != "task" {
        return Err("无效类型".into());
    }
    let lang = if lang == "en" { "en" } else { "zh" };
    if let Some(w) = app.get_webview_window("capture") {
        w.emit_to("capture", "mode", (kind, dark, lang)).map_err(err)?;
        w.show().map_err(err)?;
        w.set_focus().map_err(err)?;
    } else {
        let builder = WebviewWindowBuilder::new(
            &app,
            "capture",
            WebviewUrl::App(format!("index.html?capture={kind}&dark={dark}&lang={lang}").into()),
        )
        .inner_size(490., 232.)
        .center()
        .always_on_top(true)
        .title("Nook")
        .resizable(false)
        .skip_taskbar(true)
        .disable_drag_drop_handler();
        #[cfg(target_os = "macos")]
        let builder = builder
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true)
            .traffic_light_position(tauri::LogicalPosition::new(14., 14.));
        builder.build().map_err(err)?;
    }
    Ok(())
}
#[tauri::command]
fn menu_bar(window: tauri::WebviewWindow, visible: bool) -> Result<()> {
    if window.label() != "main" || !cfg!(target_os = "macos") {
        return Err("不支持此设置".into());
    }
    window
        .app_handle()
        .tray_by_id("nook")
        .ok_or("菜单栏不可用")?
        .set_visible(visible)
        .map_err(err)
}
#[tauri::command]
fn finish(app: AppHandle, hide: bool) {
    let updates = app.state::<crate::updates::Updates>();
    let Ok(_guard) = updates.lifecycle.try_lock() else {
        return;
    };
    if hide {
        if let Some(w) = app.get_webview_window("main") {
            let _ = w.hide();
        }
    } else {
        app.exit(0);
    }
}

// Only a local request from the main window can arm the next camera prompt.
#[tauri::command]
fn mirror_camera(window: tauri::WebviewWindow, pending: bool, camera: State<MirrorCamera>) {
    if window.label() == "main" {
        camera.0.store(pending, Ordering::Relaxed);
    }
}

fn media_permission(
    label: &str,
    camera: &MirrorCamera,
    kind: PermissionKind,
) -> PermissionResponse {
    match kind {
        PermissionKind::Microphone => PermissionResponse::Deny,
        PermissionKind::Camera => {
            if label != "main" || !camera.0.swap(false, Ordering::Relaxed) {
                return PermissionResponse::Deny;
            }
            // WebView2 prompts the user. WebKitGTK needs an explicit decision,
            // and macOS still requires the system camera authorization.
            if cfg!(windows) {
                PermissionResponse::Default
            } else {
                PermissionResponse::Allow
            }
        }
        _ => PermissionResponse::Default,
    }
}

pub fn run() {
    let app = tauri::Builder::default()
        .manage(MirrorCamera::default())
        .on_page_load(|view, _| {
            if view.label() == "main" {
                view.state::<MirrorCamera>()
                    .0
                    .store(false, Ordering::Relaxed);
            }
        })
        .on_permission_request(|view, kind| {
            media_permission(view.label(), &view.state::<MirrorCamera>(), kind)
        })
        .plugin(tauri_plugin_single_instance::init(|app, _, _| reveal(app)))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(crate::updates::Updates::default())
        .plugin(tauri_plugin_autostart::Builder::new().build())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .manage(crate::meeting::Engine::default())
        .manage(crate::ai::Requests::default())
        .manage(crate::cloud::CloudRequests::default())
        .manage(crate::ai::QuickSelection::default())
        .invoke_handler(tauri::generate_handler![
            store,
            load,
            index,
            save_file,
            confirm_restore,
            pick_backup,
            capture,
            set_language,
            menu_bar,
            mirror_camera,
            crate::meeting::meeting_engine,
            crate::meeting::meeting_samples,
            crate::meeting::meeting_window,
            #[cfg(target_os = "macos")]
            crate::camera::meeting_microphone,
            #[cfg(target_os = "macos")]
            crate::camera::camera_access,
            #[cfg(target_os = "macos")]
            crate::camera::camera_settings,
            crate::updates::check_update,
            crate::updates::download_update,
            crate::updates::install_update,
            crate::reminders::schedule,
            crate::notifications::notification_status,
            crate::notifications::notification_settings,
            crate::notifications::test_notification,
            crate::cloud::cloud_request,
            crate::cloud::cloud_cancel,
            crate::ai::ai_secret,
            crate::ai::ai_keys,
            crate::ai::ai_request,
            crate::ai::ai_cancel,
            crate::ai::ask,
            crate::ai::ask_refs,
            crate::ai::ask_handoff,
            finish
        ])
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            fs::create_dir_all(&dir)?;
            let conn = Connection::open(dir.join("nook.sqlite3"))?;
            init(&conn)?;
            let settings = conn
                .query_row(
                    "SELECT content FROM entries WHERE id='nook:settings'",
                    [],
                    |r| r.get::<_, String>(0),
                )
                .optional()?
                .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
                .unwrap_or_default();
            #[cfg(target_os = "macos")]
            let menu_visible = settings["menuBar"].as_bool().unwrap_or(false);
            // An explicit choice applies at once; "system" is settled when the webview reports.
            let en = settings["language"].as_str() == Some("en");
            app.manage(English(AtomicBool::new(en)));
            app.manage(Store(Mutex::new(conn)));
            crate::reminders::install(app.handle().clone());
            let [show, task, note, quit] = labels(en);
            let show = MenuItem::with_id(app, "show", show, true, None::<&str>)?;
            let task = MenuItem::with_id(app, "task", task, true, None::<&str>)?;
            let note = MenuItem::with_id(app, "note", note, true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", quit, true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &task, &note, &quit])?;
            app.manage(TrayItems([show, task, note, quit]));
            if let Some(w) = app.get_webview_window("main") {
                w.set_title(title(en))?;
                #[cfg(target_os = "linux")]
                w.with_webview(|view| {
                    use webkit2gtk::{SettingsExt, WebViewExt};
                    if let Some(settings) = view.inner().settings() {
                        settings.set_enable_media_stream(true);
                    }
                })?;
            }
            let _tray = TrayIconBuilder::with_id("nook")
                .icon(app.default_window_icon().unwrap().clone())
                .tooltip(title(en))
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "show" => reveal(app),
                    "quit" => {
                        let _ = app.emit_to("main", "closing", true);
                    }
                    kind => {
                        let _ = app.emit_to("main", "quick", kind);
                    }
                })
                .on_tray_icon_event(|tray, event| {
                    if matches!(
                        event,
                        TrayIconEvent::Click {
                            button: MouseButton::Left,
                            button_state: MouseButtonState::Up,
                            ..
                        }
                    ) {
                        reveal(tray.app_handle())
                    }
                })
                .build(app)?;
            #[cfg(target_os = "macos")]
            _tray.set_visible(menu_visible)?;
            Ok(())
        })
        .on_window_event(|w, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if w.label() == "main" {
                    api.prevent_close();
                    let _ = w.emit_to("main", "closing", false);
                } else if w.label() == "ask" {
                    // Hidden, not closed, so a reply keeps streaming.
                    api.prevent_close();
                    let _ = w.emit_to("ask", "ask-hidden", ());
                    let _ = w.hide();
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("无法启动间白");
    app.run(|_app, event| {
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Reopen { .. } = event {
            reveal(_app);
        }
        let _ = event;
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_the_main_window_can_consume_a_camera_request() {
        use PermissionKind::{Camera, Microphone};
        use PermissionResponse::{Allow, Default, Deny};
        let gate = MirrorCamera::default();
        assert_eq!(media_permission("main", &gate, Camera), Deny);
        gate.0.store(true, Ordering::Relaxed);
        assert_eq!(media_permission("main", &gate, Microphone), Deny);
        assert_eq!(media_permission("ask", &gate, Camera), Deny);
        assert_eq!(media_permission("capture", &gate, Camera), Deny);
        assert_eq!(
            media_permission("main", &gate, Camera),
            if cfg!(windows) { Default } else { Allow }
        );
        assert_eq!(media_permission("main", &gate, Camera), Deny);
    }

    #[test]
    fn transaction_rolls_back_all_rows() {
        let mut db = Connection::open_in_memory().unwrap();
        init(&db).unwrap();
        db.execute_batch("CREATE TRIGGER stop BEFORE INSERT ON entries WHEN new.id='bad' BEGIN SELECT RAISE(ABORT,'fail'); END;").unwrap();
        let change = |s: &str| Change {
            id: s.into(),
            content: Some("data".into()),
        };
        assert!(write(&mut db, vec![change("ok"), change("bad")]).is_err());
        assert_eq!(
            db.query_row("SELECT count(*) FROM entries", [], |r| r.get::<_, i32>(0))
                .unwrap(),
            0
        );
        write(&mut db, vec![change("ok")]).unwrap();
        assert_eq!(
            db.query_row("SELECT content FROM entries", [], |r| r.get::<_, String>(0))
                .unwrap(),
            "data"
        );
    }
    #[test]
    fn replace_backup() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.json");
        save_atomic(&path, b"old").unwrap();
        save_atomic(&path, b"new").unwrap();
        assert_eq!(fs::read(path).unwrap(), b"new");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }
}
