use std::{
    fs::File,
    io::{BufRead, BufReader, Read, Seek, SeekFrom, Write},
    process::{Child, Command, Stdio},
    sync::Mutex,
};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

#[derive(Default)]
pub struct Engine(Mutex<Option<Child>>);

type Result<T> = std::result::Result<T, String>;

fn main_only(w: &WebviewWindow) -> Result<()> {
    if w.label() != "main" {
        return Err("Main window required".into());
    }
    Ok(())
}

fn launch(app: &AppHandle) -> Result<Child> {
    let dir = std::env::current_exe()
        .map_err(|e| e.to_string())?
        .parent()
        .ok_or("Missing directory")?
        .to_owned();
    let mut command = Command::new(dir.join(if cfg!(windows) {
        "nook-speech.exe"
    } else {
        "nook-speech"
    }));
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command
        .arg(
            app.path()
                .app_data_dir()
                .map_err(|e| e.to_string())?
                .join("meetings"),
        )
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    let reader = BufReader::new(child.stdout.take().ok_or("No speech pipe")?);
    let handle = app.clone();
    std::thread::spawn(move || {
        for line in reader.lines().map_while(std::result::Result::ok) {
            if let Ok(value) = serde_json::from_str::<serde_json::Value>(&line) {
                let _ = handle.emit_to("main", "meeting-engine", value);
            }
        }
        let _ = handle.emit_to(
            "main",
            "meeting-engine",
            serde_json::json!({"event":"exit"}),
        );
    });
    Ok(child)
}

#[tauri::command]
pub fn meeting_engine(
    window: WebviewWindow,
    engine: State<Engine>,
    msg: serde_json::Value,
) -> Result<()> {
    main_only(&window)?;
    let mut guard = engine.0.lock().map_err(|_| "Speech busy")?;
    if let Some(child) = guard.as_mut() {
        if child.try_wait().map_err(|e| e.to_string())?.is_some() {
            *guard = None;
        }
    }
    if guard.is_none() {
        *guard = Some(launch(window.app_handle())?);
    }
    let input = guard
        .as_mut()
        .and_then(|c| c.stdin.as_mut())
        .ok_or("Missing speech pipe")?;
    writeln!(input, "{msg}").map_err(|e| e.to_string())
}

// Read bounded PCM slices. No whole-file IPC copies or web-accessible file URLs.
#[tauri::command]
pub fn meeting_samples(
    window: WebviewWindow,
    id: String,
    offset: u64,
) -> Result<tauri::ipc::Response> {
    main_only(&window)?;
    if id.len() != 36 || !id.bytes().all(|c| c.is_ascii_hexdigit() || c == b'-') {
        return Err("Invalid ID".into());
    }
    let path = window
        .app_handle()
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("meetings")
        .join(format!("{id}.pcm"));
    let mut file = File::open(path).map_err(|e| e.to_string())?;
    file.seek(SeekFrom::Start(
        offset.checked_mul(2).ok_or("Invalid offset")?,
    ))
    .map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    file.take(160000)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub async fn meeting_window(window: WebviewWindow, action: String) -> Result<()> {
    main_only(&window)?;
    let app = window.app_handle();
    if action == "main" {
        crate::desktop::reveal(app);
    }
    if let Some(w) = app.get_webview_window("meeting") {
        match action.as_str() {
            "close" | "main" => w.destroy(),
            "small" => w.set_size(tauri::LogicalSize::new(320., 54.)),
            "large" => w.set_size(tauri::LogicalSize::new(440., 294.)),
            _ => w.show(),
        }
        .map_err(|e| e.to_string())?;
    } else if action == "open" {
        WebviewWindowBuilder::new(
            app,
            "meeting",
            WebviewUrl::App("index.html?meeting=1".into()),
        )
        .title("Nook")
        .inner_size(440., 294.)
        .always_on_top(true)
        .decorations(false)
        .resizable(false)
        .skip_taskbar(true)
        .build()
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}
