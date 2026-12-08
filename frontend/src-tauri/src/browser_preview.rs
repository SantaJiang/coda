use serde::Serialize;
use tauri::webview::{NewWindowResponse, PageLoadEvent, WebviewBuilder};
use tauri::{
    AppHandle, Emitter, EventTarget, LogicalPosition, LogicalSize, Manager, Url, Webview,
    WebviewUrl,
};

const PREFIX: &str = "browser-preview-";

pub(crate) fn is_preview_label(label: &str) -> bool {
    label.starts_with(PREFIX)
}

pub(crate) fn is_preview_url(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
        && url.username().is_empty()
        && url.password().is_none()
        && url.host_str().is_some_and(|host| {
            !host
                .trim_end_matches('.')
                .eq_ignore_ascii_case("tauri.localhost")
                && !host
                    .trim_end_matches('.')
                    .eq_ignore_ascii_case("ipc.localhost")
        })
        && !matches!(url.port_or_known_default(), Some(1420 | 4096))
        && url.port_or_known_default() != crate::backend::port().parse().ok()
}

fn label(id: &str) -> Result<String, String> {
    let id = uuid::Uuid::parse_str(id).map_err(|_| "无效的浏览器标签页")?;
    Ok(format!("{PREFIX}{id}"))
}

fn view(app: &AppHandle, id: &str) -> Result<Webview, String> {
    app.get_webview(&label(id)?)
        .ok_or_else(|| "浏览器页面已关闭".into())
}

fn page_url(address: &str) -> Result<Url, String> {
    Url::parse(address)
        .ok()
        .filter(is_preview_url)
        .ok_or_else(|| "无法在 Coda 浏览器中打开此地址".into())
}

fn native_error(error: tauri::Error) -> String {
    error.to_string()
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PageEvent<'a> {
    id: &'a str,
    url: &'a str,
    loading: bool,
}

// Creating WebView2 from a synchronous command can deadlock the main thread.
#[tauri::command]
pub async fn browser_preview_open(app: AppHandle, id: String, url: String) -> Result<(), String> {
    let label = label(&id)?;
    let url = page_url(&url)?;
    let isolated = tauri::async_runtime::spawn_blocking(crate::backend::preview_api_is_isolated)
        .await
        .map_err(|error| error.to_string())?;
    if !isolated {
        return Err("Coda 后端未就绪或版本不支持网页预览，请重启 Coda".into());
    }
    let window = app.get_window("main").ok_or("Coda 窗口已关闭")?;
    let builder = WebviewBuilder::new(label, WebviewUrl::External(url))
        .incognito(true)
        .devtools(false)
        .disable_drag_drop_handler()
        .on_navigation(is_preview_url)
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_download(|_, _| false)
        .on_page_load(move |webview, page| {
            if is_preview_url(page.url()) {
                let _ = webview.emit_to(
                    EventTarget::webview("main"),
                    "coda-browser-page",
                    PageEvent {
                        id: &id,
                        url: page.url().as_str(),
                        loading: page.event() == PageLoadEvent::Started,
                    },
                );
            }
        });
    window
        .add_child(
            builder,
            LogicalPosition::new(-10., -10.),
            LogicalSize::new(1., 1.),
        )
        .map_err(native_error)?;
    Ok(())
}

#[tauri::command]
pub fn browser_preview_layout(
    app: AppHandle,
    id: String,
    bounds: Option<[f64; 4]>,
) -> Result<(), String> {
    let webview = view(&app, &id)?;
    if let Some([x, y, width, height]) = bounds {
        webview
            .set_bounds(tauri::Rect {
                position: LogicalPosition::new(x, y).into(),
                size: LogicalSize::new(width, height).into(),
            })
            .map_err(native_error)?;
        webview.show().map_err(native_error)
    } else {
        webview.hide().map_err(native_error)
    }
}

#[tauri::command]
pub fn browser_preview_action(
    app: AppHandle,
    id: String,
    action: String,
    url: Option<String>,
) -> Result<(), String> {
    if action == "close" {
        if let Some(webview) = app.get_webview(&label(&id)?) {
            webview.close().map_err(native_error)?;
        }
        return Ok(());
    }
    let webview = view(&app, &id)?;
    match action.as_str() {
        "navigate" => webview.navigate(page_url(url.as_deref().unwrap_or_default())?),
        "reload" => webview.reload(),
        "back" => webview.eval("history.back()"),
        "forward" => webview.eval("history.forward()"),
        _ => return Err("不支持的浏览器操作".into()),
    }
    .map_err(native_error)
}

#[tauri::command]
pub async fn browser_preview_read(
    app: AppHandle,
    id: String,
    origin: String,
    max_chars: usize,
) -> Result<String, String> {
    let webview = view(&app, &id)?;
    let url = webview.url().map_err(native_error)?;
    if !is_preview_url(&url) || url.origin().ascii_serialization() != origin {
        return Err("页面已离开允许 Agent 访问的网站".into());
    }
    let origin = serde_json::to_string(&origin).map_err(|error| error.to_string())?;
    let max_chars = max_chars.min(100_000);
    // The check also runs inside the document to cover navigation after the native URL check.
    let script = format!(
        "(location.origin === {origin} ? (document.body?.innerText ?? '').slice(0, {max_chars}).replace(/[\\uD800-\\uDBFF]$/, '') : null)"
    );
    let (send, receive) = std::sync::mpsc::sync_channel(1);
    webview
        .eval_with_callback(script, move |value| {
            let _ = send.try_send(value);
        })
        .map_err(native_error)?;
    let result = tauri::async_runtime::spawn_blocking(move || {
        receive.recv_timeout(std::time::Duration::from_secs(3))
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|_| "网页未返回内容")?;
    serde_json::from_str::<String>(&result).map_err(|_| "无法读取当前页面".into())
}

#[cfg(test)]
mod tests {
    use super::page_url;

    #[test]
    fn preview_accepts_http_and_keeps_app_origins_out() {
        for address in ["https://example.org/docs", "http://127.0.0.1:5173/"] {
            assert!(page_url(address).is_ok(), "{address}");
        }

        for address in [
            "file:///etc/hosts",
            "javascript:alert(1)",
            "tauri://localhost",
            "http://tauri.localhost./",
            "https://ipc.localhost/",
            "http://localhost:1420/",
            "http://127.0.0.1:4096/",
            "https://user:password@example.org/",
        ] {
            assert!(page_url(address).is_err(), "{address}");
        }
    }
}
