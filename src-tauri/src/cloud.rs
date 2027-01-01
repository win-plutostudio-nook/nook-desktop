use reqwest::{redirect::Policy, Client, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::HashMap, sync::Mutex, time::Duration};
use tauri::{State, WebviewWindow};

type Result<T> = std::result::Result<T, String>;
const VAULT: &str = "System credential store unavailable";
const INVALID: &str = "Invalid Nook server response";
const OFFLINE: &str = "Cannot reach Nook server";
const MISMATCH: &str = "Nook workspace changed";

#[derive(Serialize, Deserialize)]
struct Credential {
    origin: String,
    workspace: String,
    device: String,
    token: String,
}

fn origin(raw: &str) -> Result<String> {
    let invalid = "Use an HTTPS origin";
    let url = Url::parse(raw).map_err(|_| invalid)?;
    let rest = raw.strip_prefix("https://").ok_or(invalid)?;
    let authority = rest.strip_suffix('/').unwrap_or(rest);
    if authority.is_empty()
        || authority.contains(['/', '\\', '@', '?', '#'])
        || raw.chars().any(|c| c.is_whitespace() || c.is_control())
        || url.scheme() != "https"
        || url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(invalid.into());
    }
    Ok(url.origin().ascii_serialization())
}

fn allowed(path: &str, post: bool) -> bool {
    if post {
        matches!(
            path,
            "/pair/invite"
                | "/admin/approve"
                | "/admin/deny"
                | "/admin/revoke"
                | "/admin/backup"
                | "/admin/config"
                | "/today"
                | "/chat"
                | "/sync"
        )
    } else {
        matches!(
            path,
            "/session"
                | "/admin/pending"
                | "/admin/devices"
                | "/admin/audit"
                | "/admin/config"
                | "/today"
        ) || path
            .strip_prefix("/sync?since=")
            .map(|s| s.strip_suffix("&meetings=1").unwrap_or(s))
            .map(|s| s.strip_suffix("&chats=1").unwrap_or(s))
            .is_some_and(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
    }
}

async fn vault<T: Send + 'static>(
    f: impl FnOnce(keyring::Entry) -> Result<T> + Send + 'static,
) -> Result<T> {
    tauri::async_runtime::spawn_blocking(move || {
        let entry = keyring::Entry::new("app.nook.jianbai", "cloud:device").map_err(|_| VAULT)?;
        f(entry)
    })
    .await
    .map_err(|_| VAULT)?
}

fn read(entry: &keyring::Entry) -> Result<Option<Credential>> {
    match entry.get_password() {
        Ok(text) => serde_json::from_str(&text)
            .map(Some)
            .map_err(|_| VAULT.into()),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err(VAULT.into()),
    }
}

#[derive(Serialize)]
pub struct Reply {
    status: u16,
    data: Value,
    origin: String,
}

fn transport_error(error: reqwest::Error) -> String {
    if error.is_timeout() {
        "Sync timeout".into()
    } else {
        OFFLINE.into()
    }
}

async fn send(host: &str, path: &str, body: Option<Value>, token: Option<&str>) -> Result<Reply> {
    let host = origin(host)?;
    let url = format!("{host}/api/v1{path}");
    let client = Client::builder()
        .redirect(Policy::none())
        .https_only(true)
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(if matches!(path, "/chat" | "/today") {
            180
        } else {
            60
        }))
        .build()
        .map_err(transport_error)?;
    let mut req = if let Some(value) = body {
        let bytes = serde_json::to_vec(&value).map_err(|_| INVALID)?;
        if bytes.len() > 32 * 1024 * 1024 {
            return Err("Nook request exceeds 32 MiB".into());
        }
        client
            .post(url)
            .header("Content-Type", "application/json")
            .body(bytes)
    } else {
        client.get(url)
    };
    if let Some(t) = token {
        req = req.bearer_auth(t);
    }
    let mut res = req
        .header("X-Nook", "1")
        .send()
        .await
        .map_err(transport_error)?;
    let status = res.status().as_u16();
    if !res.status().is_success() {
        // Never relay arbitrary server error bodies or redirects into the webview.
        return Ok(Reply {
            status,
            data: Value::Null,
            origin: host,
        });
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(transport_error)? {
        if bytes.len() + chunk.len() > 128 * 1024 * 1024 {
            return Err("Nook response too large".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    let mut data: Value = serde_json::from_slice(&bytes).map_err(|_| INVALID)?;
    // A POST echoes the whole batch. The client verifies the authoritative
    // delta by GET, so never ship those duplicate bytes across the webview IPC.
    if path == "/sync" {
        data = json!({ "cursor": data.get("cursor") });
    }
    if path != "/pair/claim" {
        if let Some(fields) = data.as_object_mut() {
            for key in ["token", "todayKey", "chatKey"] {
                fields.remove(key);
            }
        }
    }
    Ok(Reply {
        status,
        data,
        origin: host,
    })
}

fn field(data: &Value, key: &str) -> Result<String> {
    data[key]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .ok_or_else(|| INVALID.into())
}

#[derive(Default)]
pub struct CloudRequests(Mutex<HashMap<String, Box<dyn Fn() + Send>>>);

#[tauri::command]
pub fn cloud_cancel(
    window: WebviewWindow,
    state: State<'_, CloudRequests>,
    request_id: String,
) -> Result<()> {
    if window.label() != "main" {
        return Err("Access denied".into());
    }
    if let Some(abort) = state.0.lock().map_err(|_| OFFLINE)?.get(&request_id) {
        abort();
    }
    Ok(())
}

#[tauri::command]
pub async fn cloud_request(
    window: WebviewWindow,
    state: State<'_, CloudRequests>,
    path: String,
    body: Option<Value>,
    host: Option<String>,
    device: Option<String>,
    request_id: Option<String>,
) -> Result<Reply> {
    if window.label() != "main" {
        return Err("Access denied".into());
    }
    let Some(id) = request_id else {
        return perform(path, body, host, device).await;
    };
    // A stopped sync must not cancel unrelated admin or pairing operations.
    if id.len() != 36
        || !(path == "/session"
            || path == "/sync"
            || path.starts_with("/sync?")
            || (path == "/today" && body.is_none()))
    {
        return Err(INVALID.into());
    }
    let task = {
        let mut requests = state.0.lock().map_err(|_| OFFLINE)?;
        if requests.contains_key(&id) {
            return Err(INVALID.into());
        }
        let task = tauri::async_runtime::spawn(perform(path, body, host, device));
        let handle = task.inner().abort_handle();
        requests.insert(id.clone(), Box::new(move || handle.abort()));
        task
    };
    let result = task.await.unwrap_or_else(|_| Err("Sync interrupted".into()));
    state.0.lock().map_err(|_| OFFLINE)?.remove(&id);
    result
}

async fn perform(
    path: String,
    body: Option<Value>,
    host: Option<String>,
    device: Option<String>,
) -> Result<Reply> {
    if matches!(path.as_str(), "/pair/start" | "/pair/claim") {
        let host = origin(&host.ok_or(INVALID)?)?;
        let input = body.ok_or(INVALID)?;
        let payload = if path == "/pair/start" {
            let mut value = json!({"name":field(&input,"name")?, "temporary":false});
            if let Some(invite) = input["invite"].as_str() {
                value["invite"] = json!(invite);
            }
            value
        } else {
            json!({"id":field(&input,"id")?, "secret":field(&input,"secret")?, "native":true})
        };
        let mut reply = send(&host, &path, Some(payload), None).await?;
        if path == "/pair/claim" && (200..300).contains(&reply.status) {
            if reply.data["pending"] == true {
                reply.data = json!({"pending":true});
            } else {
                let cred = Credential {
                    origin: host,
                    workspace: field(&reply.data, "workspace")?,
                    device: field(&reply.data, "id")?,
                    token: field(&reply.data, "token")?,
                };
                reply.data = json!({"id":cred.device, "workspace":cred.workspace});
                vault(move |entry| {
                    if read(&entry)?.is_some() {
                        return Err("Disconnect the current device first".into());
                    }
                    entry
                        .set_password(&serde_json::to_string(&cred).map_err(|_| VAULT)?)
                        .map_err(|_| VAULT.into())
                })
                .await?;
            }
        }
        return Ok(reply);
    }
    let logout = path == "/logout";
    if !logout && !allowed(&path, body.is_some()) {
        return Err("Invalid Nook API path".into());
    }
    let credential = vault(move |entry| {
        let old = read(&entry)?;
        if logout && old.is_some() {
            entry.delete_credential().map_err(|_| VAULT)?;
        }
        Ok(old)
    })
    .await?;
    let Some(cred) = credential else {
        return Ok(Reply {
            status: 401,
            data: Value::Null,
            origin: String::new(),
        });
    };
    if logout {
        let _ = send(&cred.origin, "/logout", Some(json!({})), Some(&cred.token)).await;
        return Ok(Reply {
            status: 200,
            data: Value::Null,
            origin: cred.origin,
        });
    }
    if path != "/session"
        && (host.as_ref() != Some(&cred.origin) || device.as_ref() != Some(&cred.device))
    {
        return Err(MISMATCH.into());
    }
    if path == "/sync"
        && body.as_ref().and_then(|v| v["workspace"].as_str()) != Some(cred.workspace.as_str())
    {
        return Err(MISMATCH.into());
    }
    let reply = send(&cred.origin, &path, body, Some(&cred.token)).await?;
    if reply.status == 401 {
        vault(move |entry| {
            if read(&entry)?.is_some_and(|current| current.token == cred.token) {
                entry.delete_credential().map_err(|_| VAULT)?;
            }
            Ok(())
        })
        .await?;
        return Ok(reply);
    }
    if (200..300).contains(&reply.status) {
        if (path == "/session" || path.starts_with("/sync?"))
            && field(&reply.data, "workspace")? != cred.workspace
        {
            return Err(MISMATCH.into());
        }
        if path == "/session" && field(&reply.data, "id")? != cred.device {
            return Err(MISMATCH.into());
        }
    }
    Ok(reply)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn origins_and_routes_are_closed() {
        assert_eq!(
            origin("https://Nook.example:9443/").unwrap(),
            "https://nook.example:9443"
        );
        for invalid in [
            "http://localhost",
            "https://user:p@host",
            "https://host/..",
            "https://host?x",
            "https://host#invite=x",
            "https://host\\@evil",
            "https:///evil",
        ] {
            assert!(origin(invalid).is_err());
        }
        assert!(allowed("/sync?since=42", false));
        assert!(allowed("/sync?since=42&chats=1&meetings=1", false));
        assert!(allowed("/sync?since=42&chats=1", false));
        assert!(allowed("/sync", true));
        for path in [
            "//evil",
            "/pair/claim",
            "/sync?since=0&x",
            "/admin/../session",
            "/sync?since=1\n",
        ] {
            assert!(!allowed(path, true) && !allowed(path, false));
        }
    }
}
