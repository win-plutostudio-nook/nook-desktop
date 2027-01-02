use std::{collections::HashMap, net::IpAddr, sync::Mutex, time::Duration};
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::multipart::{Form, Part};
use serde::{Deserialize, Serialize};
use tauri::{ipc::Channel, AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

type Result<T> = std::result::Result<T, String>;

const SERVICE: &str = "app.nook.jianbai";
// The webview names the endpoint; Rust joins it to the base URL stored next to the key.
const PATHS: [&str; 5] = ["/responses", "/chat/completions", "/models", "/v1/messages", "/v1/models"];

#[derive(Default)]
pub struct Requests(Mutex<HashMap<String, Box<dyn Fn() + Send>>>);

#[derive(Serialize, Deserialize)]
struct Secret {
    base: String,
    key: String,
}

fn allowed(window: &WebviewWindow) -> Result<()> {
    match window.label() {
        "main" | "ask" => Ok(()),
        _ => Err("窗口无权访问".into()),
    }
}

fn valid_id(id: &str) -> Result<()> {
    if id.is_empty() || id.len() > 64 || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err("无效服务".into());
    }
    Ok(())
}

// Keys travel over HTTPS, or plain HTTP only to this machine or the local network.
pub fn valid_base(base: &str) -> Result<reqwest::Url> {
    let url = reqwest::Url::parse(base).map_err(|_| "地址无效")?;
    let local = match url.host() {
        Some(url::Host::Domain(d)) => d == "localhost" || d.ends_with(".local"),
        Some(url::Host::Ipv4(ip)) => {
            let ip = IpAddr::V4(ip);
            ip.is_loopback() || matches!(ip, IpAddr::V4(v) if v.is_private() || v.is_link_local())
        }
        Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
        None => return Err("地址无效".into()),
    };
    match url.scheme() {
        "https" => {}
        "http" if local => {}
        _ => return Err("请使用 HTTPS 地址".into()),
    }
    if url.query().is_some() || url.fragment().is_some() || !url.username().is_empty() {
        return Err("地址无效".into());
    }
    Ok(url)
}

pub fn endpoint(base: &str, path: &str) -> Result<String> {
    let mut url = valid_base(base)?;
    if !PATHS.contains(&path) && !(path == "/files" && url.host_str() == Some("api.deepseek.com")) {
        return Err("无效接口".into());
    }
    let joined = url.path().trim_end_matches('/').to_string() + path;
    url.set_path(&joined);
    if path == "/v1/models" {
        url.set_query(Some("limit=1000"));
    }
    Ok(url.to_string())
}

fn entry(provider: &str) -> Result<keyring::Entry> {
    valid_id(provider)?;
    keyring::Entry::new(SERVICE, &format!("ai:{provider}")).map_err(|_| "系统钥匙串不可用".to_string())
}

fn read(provider: &str) -> Result<Option<Secret>> {
    match entry(provider)?.get_password() {
        Ok(text) => Ok(serde_json::from_str(&text).ok()),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err("无法读取钥匙串".into()),
    }
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|_| "钥匙串操作失败".to_string())?
}

/// Saves the base URL with the key. `key: None` keeps the saved key; an empty key deletes it.
#[tauri::command]
pub async fn ai_secret(window: WebviewWindow, provider: String, base: String, key: Option<String>) -> Result<bool> {
    allowed(&window)?;
    valid_base(&base)?;
    blocking(move || {
        let key = match key {
            Some(k) if k.trim().is_empty() => {
                return match entry(&provider)?.delete_credential() {
                    Ok(()) | Err(keyring::Error::NoEntry) => Ok(false),
                    Err(_) => Err("无法删除密钥".into()),
                };
            }
            Some(k) => k.trim().to_string(),
            None => match read(&provider)? {
                Some(s) => s.key,
                None => return Ok(false),
            },
        };
        let text = serde_json::to_string(&Secret { base, key }).map_err(|_| "无法保存密钥")?;
        entry(&provider)?.set_password(&text).map_err(|_| "无法写入钥匙串".to_string())?;
        Ok(true)
    })
    .await
}

#[tauri::command]
pub async fn ai_keys(window: WebviewWindow, providers: Vec<String>) -> Result<Vec<bool>> {
    allowed(&window)?;
    blocking(move || providers.iter().map(|p| read(p).map(|s| s.is_some())).collect()).await
}

#[derive(Deserialize)]
pub struct Call {
    id: String,
    provider: String,
    relay: Option<crate::cloud::Relay>,
    kind: String,
    path: String,
    body: Option<serde_json::Value>,
}

// Keep the provider URL and bearer token on the keychain side of the IPC boundary.
fn document(body: &serde_json::Value) -> Result<Form> {
    let field = |key: &str| body.get(key).and_then(|v| v.as_str()).ok_or("请求无效");
    let purpose = field("purpose")?;
    let name = field("name")?;
    let limit: usize = match purpose {
        "rich_layout_recognition" => 100,
        "user_data" => 32,
        _ => return Err("请求无效".into()),
    } * 1024 * 1024;
    if name.is_empty() || name.contains(['\r', '\n', '\0', '/', '\\']) {
        return Err("请求无效".into());
    }
    let data = field("data")?;
    if data.len() > limit.div_ceil(3) * 4 {
        return Err("附件过大".into());
    }
    let bytes = STANDARD.decode(data).map_err(|_| "附件无法读取")?;
    if bytes.is_empty() || bytes.len() > limit {
        return Err("附件无法读取".into());
    }
    // DeepSeek needs purpose before the bytes. Without expires_after files never expire.
    Ok(Form::new()
        .text("purpose", purpose.to_owned())
        .text("expires_after[anchor]", "created_at")
        .text("expires_after[seconds]", "86400")
        .part("file", Part::bytes(bytes).file_name(name.to_owned())))
}

fn request(client: &reqwest::Client, call: &Call, secret: &Secret) -> Result<reqwest::RequestBuilder> {
    let url = endpoint(&secret.base, &call.path)?;
    if call.path == "/files" {
        if call.kind != "openai" {
            return Err("无效接口".into());
        }
        let form = document(call.body.as_ref().ok_or("请求无效")?)?;
        return Ok(client.post(url).bearer_auth(&secret.key).multipart(form));
    }
    let mut req = match &call.body {
        Some(body) => client
            .post(url)
            .header("content-type", "application/json")
            .body(serde_json::to_vec(body).map_err(|_| "请求无效")?),
        None => client.get(url),
    };
    req = match call.kind.as_str() {
        "anthropic" => req
            .header("x-api-key", &secret.key)
            .header("anthropic-version", "2026-10-21"),
        "openai" => req.bearer_auth(&secret.key),
        _ => return Err("无效接口".into()),
    };
    Ok(req)
}

async fn local_request(call: Call) -> Result<reqwest::Response> {
    let provider = call.provider.clone();
    let secret = blocking(move || read(&provider)).await?.ok_or("未设置密钥")?;
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(300))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "网络不可用")?;
    let res = request(&client, &call, &secret)?
        .send()
        .await
        .map_err(|e| if e.is_timeout() { "连接超时".to_string() } else { "无法连接服务".to_string() })?;
    let status = res.status();
    if !status.is_success() {
        let text = res.text().await.unwrap_or_default();
        let detail: String = text.chars().take(600).collect();
        return Err(format!("HTTP {} {}", status.as_u16(), detail.trim()));
    }
    Ok(res)
}

async fn run(call: Call, chunks: Channel<String>) -> Result<()> {
    let mut res = if let Some(relay) = call.relay {
        if !matches!(call.path.as_str(), "/responses" | "/chat/completions" | "/v1/messages") {
            return Err("无效接口".into());
        }
        crate::cloud::stream(relay, &call.provider, call.body).await?
    } else {
        local_request(call).await?
    };
    let mut rest = Vec::new();
    while let Some(bytes) = res.chunk().await.map_err(|_| "连接中断".to_string())? {
        rest.extend_from_slice(&bytes);
        // Hand over only whole UTF-8 sequences.
        let cut = match std::str::from_utf8(&rest) {
            Ok(_) => rest.len(),
            Err(e) if e.error_len().is_none() => e.valid_up_to(),
            Err(_) => return Err("响应编码无效".into()),
        };
        if cut > 0 {
            let text = String::from_utf8(rest.drain(..cut).collect()).unwrap_or_default();
            chunks.send(text).map_err(|_| "窗口已关闭")?;
        }
    }
    // An empty message marks the end, since channel delivery may trail the command result.
    chunks.send(String::new()).map_err(|_| "窗口已关闭")?;
    Ok(())
}

#[tauri::command]
pub async fn ai_request(
    window: WebviewWindow,
    state: State<'_, Requests>,
    call: Call,
    chunks: Channel<String>,
) -> Result<()> {
    allowed(&window)?;
    valid_id(&call.id)?;
    let id = call.id.clone();
    let task = {
        let mut requests = state.0.lock().unwrap();
        if requests.contains_key(&id) {
            return Err("请求无效".into());
        }
        let task = tauri::async_runtime::spawn(run(call, chunks));
        let abort = task.inner().abort_handle();
        requests.insert(id.clone(), Box::new(move || abort.abort()));
        task
    };
    let result = task.await.unwrap_or_else(|_| Err("已停止".into()));
    state.0.lock().unwrap().remove(&id);
    result
}

#[tauri::command]
pub fn ai_cancel(window: WebviewWindow, state: State<'_, Requests>, id: String) -> Result<()> {
    allowed(&window)?;
    if let Some(abort) = state.0.lock().unwrap().get(&id) {
        abort();
    }
    Ok(())
}

#[derive(Default)]
pub struct QuickSelection(Mutex<Vec<serde_json::Value>>);

#[tauri::command]
pub fn ask_refs(
    window: WebviewWindow,
    selection: State<'_, QuickSelection>,
) -> Result<Vec<serde_json::Value>> {
    if window.label() != "ask" {
        return Err("Quick window required".into());
    }
    Ok(selection
        .0
        .lock()
        .map_err(|_| "Selection unavailable")?
        .clone())
}

#[tauri::command]
pub async fn ask(
    window: WebviewWindow,
    app: AppHandle,
    dark: bool,
    lang: String,
    refs: Option<Vec<serde_json::Value>>,
) -> Result<()> {
    if window.label() != "main" {
        return Err("Main window required".into());
    }
    let lang = if lang == "en" { "en" } else { "zh" };
    let existing = app.get_webview_window("ask");
    // Refocusing a visible pin keeps the current conversation and its context.
    if !existing
        .as_ref()
        .is_some_and(|w| w.is_visible().unwrap_or(false))
    {
        let current = if window.is_focused().unwrap_or(false) {
            refs.unwrap_or_default()
        } else {
            vec![]
        };
        *app.state::<QuickSelection>()
            .0
            .lock()
            .map_err(|_| "Selection unavailable")? = current;
    }
    if let Some(w) = existing {
        if w.is_visible().unwrap_or(false) && w.is_focused().unwrap_or(false) {
            let _ = w.emit_to("ask", "ask-hidden", ());
            return w.hide().map_err(|e| e.to_string());
        }
        w.emit_to("ask", "mode", (dark, lang))
            .map_err(|e| e.to_string())?;
        w.show().map_err(|e| e.to_string())?;
        w.set_focus().map_err(|e| e.to_string())?;
        return Ok(());
    }
    let builder = WebviewWindowBuilder::new(
        &app,
        "ask",
        WebviewUrl::App(format!("index.html?ask&dark={dark}&lang={lang}").into()),
    )
    .inner_size(560., 600.)
    .min_inner_size(420., 360.)
    .center()
    .always_on_top(true)
    .title("Nook AI")
    .skip_taskbar(true)
    .disable_drag_drop_handler();
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(tauri::LogicalPosition::new(14., 14.));
    builder.build().map_err(|e| e.to_string())?;
    Ok(())
}

/// Follow a Quick Ask reference or continue a chat in the main window.
#[tauri::command]
pub fn ask_handoff(window: WebviewWindow, target: String) -> Result<()> {
    if window.label() != "ask" {
        return Err("窗口无权访问".into());
    }
    let (kind, id) = target.split_once(':').ok_or("无效目标")?;
    if !matches!(
        kind,
        "chat" | "task" | "note" | "board" | "schedule" | "loan" | "date" | "settings"
    ) {
        return Err("无效目标".into());
    }
    valid_id(id)?;
    let app = window.app_handle();
    crate::desktop::reveal(app);
    app.emit_to("main", "ai-open", target)
        .map_err(|e| e.to_string())?;
    let _ = window.emit_to("ask", "ask-hidden", ());
    window.hide().map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bases_keep_keys_off_plain_remote_http() {
        assert!(valid_base("https://api.openai.com/v1").is_ok());
        assert!(valid_base("http://localhost:11434/v1").is_ok());
        assert!(valid_base("http://127.0.0.1:1234").is_ok());
        assert!(valid_base("http://192.168.1.20:8080/v1").is_ok());
        assert!(valid_base("http://studio.local/v1").is_ok());
        assert!(valid_base("http://api.example.com/v1").is_err());
        assert!(valid_base("ftp://localhost").is_err());
        assert!(valid_base("https://user@api.example.com").is_err());
        assert!(valid_base("https://api.example.com/v1?x=1").is_err());
    }

    #[test]
    fn endpoints_join_known_paths_only() {
        assert_eq!(
            endpoint("https://api.openai.com/v1/", "/responses").unwrap(),
            "https://api.openai.com/v1/responses"
        );
        assert_eq!(
            endpoint("https://api.anthropic.com", "/v1/messages").unwrap(),
            "https://api.anthropic.com/v1/messages"
        );
        assert!(endpoint("https://api.openai.com/v1", "/files").is_err());
        assert_eq!(endpoint("https://api.deepseek.com/", "/files").unwrap(), "https://api.deepseek.com/files");
        assert!(endpoint("https://api.deepseek.com.example.org", "/files").is_err());
        assert!(endpoint("https://api.openai.com/v1", "/../x").is_err());
    }

    #[test]
    fn deepseek_files_use_multipart_and_reject_invalid_uploads() {
        let secret = Secret { base: "https://api.deepseek.com".into(), key: "test".into() };
        let mut call = Call {
            id: "test".into(),
            provider: "ds".into(),
            relay: None,
            kind: "openai".into(),
            path: "/files".into(),
            body: Some(serde_json::json!({
                "purpose": "rich_layout_recognition", "name": "résumé.pdf", "data": "JVBERg=="
            })),
        };
        let client = reqwest::Client::new();
        let mut req = request(&client, &call, &secret).unwrap().build().unwrap();
        assert_eq!(req.method(), reqwest::Method::POST);
        assert_eq!(req.headers()["authorization"], "Bearer test");
        assert!(req.headers()["content-type"].to_str().unwrap().starts_with("multipart/form-data; boundary="));
        let body = tauri::http::Response::new(req.body_mut().take().unwrap());
        let bytes = tauri::async_runtime::block_on(reqwest::Response::from(body).bytes()).unwrap();
        let form = std::str::from_utf8(&bytes).unwrap();
        let purpose = form.find("name=\"purpose\"\r\n\r\nrich_layout_recognition").unwrap();
        let file = form.find("name=\"file\"; filename=\"résumé.pdf\"").unwrap();
        assert!(purpose < file);
        assert!(form.contains("name=\"expires_after[anchor]\"\r\n\r\ncreated_at"));
        assert!(form.contains("name=\"expires_after[seconds]\"\r\n\r\n86400"));
        assert!(form.contains("\r\n\r\n%PDF\r\n"));
        for (field, val) in [("purpose", "unknown"), ("name", "x\r\ny"), ("data", "!!")] {
            let original = call.body.clone();
            call.body.as_mut().unwrap()[field] = val.into();
            assert!(request(&client, &call, &secret).is_err());
            call.body = original;
        }
        call.body = None;
        assert!(request(&client, &call, &secret).is_err());
    }

    #[test]
    fn provider_ids_are_plain() {
        assert!(valid_id("3f1c2a9e-1b2c-4d5e-8f90-123456789abc").is_ok());
        assert!(valid_id("").is_err());
        assert!(valid_id("a/b").is_err());
        assert!(valid_id(&"a".repeat(65)).is_err());
    }
}
