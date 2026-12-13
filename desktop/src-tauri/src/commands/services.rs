use crate::commands::types::{
    parse_body, ApiError, BackendStatus, HealthResponse, StartBackendResponse,
};
use serde::de::DeserializeOwned;
use std::time::Duration;
use tauri::State;

pub use crate::runtime::BackendService as ServiceState;

pub(crate) async fn blocking<T: Send + 'static>(
    task: impl FnOnce() -> Result<T, ApiError> + Send + 'static,
) -> Result<T, ApiError> {
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|err| ApiError::new(format!("后台请求未完成：{err}")))?
}

fn response_text(response: Result<ureq::Response, ureq::Error>) -> Result<String, ApiError> {
    match response {
        Ok(resp) => resp.into_string().map_err(|e| ApiError::new(format!("读取响应失败：{e}"))),
        Err(ureq::Error::Status(status, resp)) => {
            let body = resp.into_string().unwrap_or_default();
            let mut error = crate::commands::types::response_error(&body)
                .unwrap_or_else(|| ApiError::new(format!("后端请求失败（HTTP {status}）")));
            error.status = Some(status);
            Err(error)
        }
        Err(error) => Err(ApiError::new(format!("后端连接失败：{error}"))),
    }
}

pub(crate) fn api_get<T: DeserializeOwned>(path: &str) -> Result<T, ApiError> {
    let connection = crate::runtime::backend_connection()?;
    let response = crate::runtime::local_agent().get(&format!("{}{path}", connection.base))
        .set("Authorization", &connection.authorization())
        .timeout(Duration::from_secs(5)).call();
    parse_body(&response_text(response)?)
}

pub(crate) fn api_post<T: DeserializeOwned>(path: &str, body: &str) -> Result<T, ApiError> {
    parse_body(&api_post_response(path, body)?)
}

pub(crate) fn api_post_response(path: &str, body: &str) -> Result<String, ApiError> {
    let connection = crate::runtime::backend_connection()?;
    response_text(crate::runtime::local_agent().post(&format!("{}{path}", connection.base))
        .set("Authorization", &connection.authorization())
        .set("Content-Type", "application/json")
        .timeout(Duration::from_secs(180)).send_string(body))
}

pub(crate) fn api_delete<T: DeserializeOwned>(path: &str) -> Result<T, ApiError> {
    let connection = crate::runtime::backend_connection()?;
    let response = crate::runtime::local_agent().delete(&format!("{}{path}", connection.base))
        .set("Authorization", &connection.authorization())
        .timeout(Duration::from_secs(5)).call();
    parse_body(&response_text(response)?)
}

fn external_url(raw: &str) -> Result<reqwest::Url, ApiError> {
    let invalid = || ApiError::new("仅支持有效的 HTTP 或 HTTPS 外部链接");
    if raw.chars().any(|c| c.is_control() || c == '\\') ||
        !raw.split_once("://").is_some_and(|(scheme, host)| !host.is_empty() &&
            !host.starts_with('/') && (scheme.eq_ignore_ascii_case("https") || scheme.eq_ignore_ascii_case("http"))) {
        return Err(invalid());
    }
    let url = reqwest::Url::parse(raw).map_err(|_| invalid())?;
    if url.host_str().is_none() || !url.username().is_empty() || url.password().is_some() { return Err(invalid()); }
    Ok(url)
}

#[tauri::command]
pub async fn open_external_url(url: String) -> Result<(), ApiError> {
    let url = external_url(&url)?;
    blocking(move || crate::platform::open_target(std::ffi::OsStr::new(url.as_str()))
        .map_err(ApiError::new)).await
}

#[cfg(test)]
mod bridge_tests {
    use super::*;
    #[test]
    fn external_links_are_absolute_http_urls() {
        for raw in ["file:///local", "javascript:alert(1)", "https:foo", "https:///path", "https://", "https://user:pass@example.com", "http://x\\foo"] {
            assert!(external_url(raw).is_err(), "{raw}");
        }
        assert_eq!(external_url("https://example.com/chat?q=query").unwrap().host_str(), Some("example.com"));
    }
    #[test]
    fn preserve_backend_errors_and_http_status() {
        for body in [r#"{"error":"模型不可用"}"#, r#"{"error":{"message":"模型不可用","code":"UNAVAILABLE"}}"#] {
            let resp = ureq::Response::new(503, "Unavailable", body).unwrap();
            let error = response_text(Err(ureq::Error::Status(503, resp))).unwrap_err();
            assert_eq!(error.status, Some(503));
            assert_eq!(error.message, "模型不可用");
            assert_eq!(parse_body::<serde_json::Value>(body).unwrap_err().message, "模型不可用");
        }
    }
}

#[tauri::command]
pub async fn start_backend(
    app: tauri::AppHandle,
    state: State<'_, ServiceState>,
) -> Result<StartBackendResponse, ApiError> {
    let state = state.inner().clone();
    blocking(move || {
        // A missing resource may have been restored since the initial launch.
        state.initialize(crate::runtime::RuntimePaths::from_app(&app));
        let status = state.request_start().map_err(ApiError::new)?;
        Ok(StartBackendResponse { status })
    }).await
}

#[tauri::command]
pub async fn check_health(state: State<'_, ServiceState>) -> Result<HealthResponse, ApiError> {
    let state = state.inner().clone();
    blocking(move || {
        state.wait_for_initial_start();
        api_get("/health")
    }).await
}

#[tauri::command]
pub async fn get_backend_status(state: State<'_, ServiceState>) -> Result<BackendStatus, ApiError> {
    // The supervisor can hold its lifecycle lock through a health probe.
    let state = state.inner().clone();
    blocking(move || Ok(state.status())).await
}
