use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// 统一 IPC 错误: HTTP 失败 / Go `{"error":...}` / 反序列化失败 全部归一
#[derive(Debug, Clone, Serialize)]
pub struct ApiError {
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<serde_json::Value>,
}

impl ApiError {
    pub fn new(msg: impl Into<String>) -> Self {
        Self { message: msg.into(), status: None, code: None, details: None }
    }
}

impl std::fmt::Display for ApiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.message)
    }
}

/// 原始响应体 → T: 先探测 Go 错误载荷, 再反序列化目标类型
pub(crate) fn parse_body<T: serde::de::DeserializeOwned>(body: &str) -> Result<T, ApiError> {
    if let Some(error) = response_error(body) {
        return Err(error);
    }
    serde_json::from_str(body).map_err(|e| ApiError::new(format!("parse response: {e}")))
}

pub(crate) fn response_error(body: &str) -> Option<ApiError> {
    let value: serde_json::Value = serde_json::from_str(body).ok()?;
    let err = value.get("error")?;
    let message = err.as_str().or_else(|| err.get("message")?.as_str())?;
    let mut result = ApiError::new(message);
    result.code = err.get("code").and_then(|code| code.as_str()).map(str::to_owned);
    Some(result)
}

// ============ services ============

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct ModuleState {
    pub name: String,
    pub state: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HealthResponse {
    #[serde(default)]
    pub degraded: bool,
    #[serde(default)]
    pub failed_modules: Vec<String>,
    pub status: String,
    pub version: String,
    pub modules: HashMap<String, ModuleState>,
    pub time: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub instance_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackendStatus {
    pub running: bool,
    pub restarts: u32,
    pub error: Option<String>,
    pub data_dir: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StartBackendResponse {
    pub status: String,
}

// ============ gateway ============

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Capability {
    pub supported: bool,
    pub available: bool,
    pub code: String,
    pub reason: String,
    pub verification: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelCapabilities {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fingerprint: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub local_endpoint: Option<bool>,
    pub schema_version: u32,
    pub source: String,
    pub chat: Capability,
    pub agent_tools: Capability,
    pub native_evaluation: Capability,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelConfig {
    pub id: String,
    pub name: String,
    pub provider: String,
    pub base_url: String,
    pub model_name: String,
    #[serde(default)]
    pub vendor: Option<String>,
    #[serde(default)]
    pub model_family: Option<String>,
    #[serde(default)]
    pub deployment: Option<String>,
    #[serde(default)]
    pub context_length: Option<u64>,
    #[serde(default)]
    pub metadata: Option<serde_json::Value>,
    pub enabled: Option<bool>,
    pub is_default: Option<bool>,
    #[serde(default)]
    pub api_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub capabilities: Option<ModelCapabilities>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub credential: Option<CredentialStatus>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_tokens_field: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supports_temperature: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reset_temperature_support: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub temperature: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_tokens: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_transport: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub protocol_options: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CredentialStatus {
    pub provider: String,
    pub status: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelsResponse {
    #[serde(default)]
    pub models: Vec<ModelConfig>,
    pub count: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deepseek_ocr_available: Option<bool>,
}

#[cfg(test)]
mod capability_transport_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn model_list_preserves_deepseek_ocr_availability() {
        let response: ModelsResponse = serde_json::from_value(json!({
            "models": [], "deepseek_ocr_available": true,
        }))
        .unwrap();
        assert_eq!(serde_json::to_value(response).unwrap()["deepseek_ocr_available"], true);
        let response: ModelsResponse = serde_json::from_value(json!({ "models": [] })).unwrap();
        assert!(serde_json::to_value(response).unwrap().get("deepseek_ocr_available").is_none());
    }

    #[test]
    fn model_list_preserves_server_capabilities_and_legacy_unknown() {
        let capability=json!({"supported":true,"available":true,"code":"ADAPTER_SUPPORTED","reason":"协议已接入，未验证具体模型","verification":"not_checked"});
        let input=json!({"models":[{"id":"local","name":"Local","provider":"ollama","base_url":"http://127.0.0.1:11434","model_name":"test","enabled":true,"is_default":false,"capabilities":{"schema_version":1,"source":"gateway-adapter-policy-v1","chat":capability,"agent_tools":capability,"native_evaluation":{"supported":false,"available":false,"code":"LOCAL_ENDPOINT_REQUIRED","reason":"需要本机核验","verification":"not_applicable"}}}],"count":1});
        let response:ModelsResponse=serde_json::from_value(input.clone()).unwrap();
        for local in [true, false] {
            let mut scoped = input.clone();
            scoped["models"][0]["capabilities"]["local_endpoint"] = json!(local);
            scoped["models"][0]["capabilities"]["fingerprint"] = json!("pinned");
            let result: ModelsResponse = serde_json::from_value(scoped).unwrap();
            let transported = serde_json::to_value(result).unwrap();
            assert_eq!(transported["models"][0]["capabilities"]["local_endpoint"], local);
            assert_eq!(transported["models"][0]["capabilities"]["fingerprint"], "pinned");
        }
        let output=serde_json::to_value(response).unwrap();
        assert_eq!(output["models"][0]["capabilities"],input["models"][0]["capabilities"]);
        let mut legacy=input;legacy["models"][0].as_object_mut().unwrap().remove("capabilities");
        let response:ModelsResponse=serde_json::from_value(legacy).unwrap();
        assert!(serde_json::to_value(response).unwrap()["models"][0].get("capabilities").is_none());
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatMessageParam {
    pub role: String,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatResponse {
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub provider: Option<String>,
    #[serde(default)]
    pub content: String,
    #[serde(default)]
    pub tokens_used: Option<u64>,
    #[serde(default)]
    pub latency_ms: Option<f64>,
    #[serde(default)]
    pub timestamp: Option<String>,
}

/// 流式 Channel 消息 (替代旧的 JSON 字符串透传)
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StreamChunk {
    pub request_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning_content: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attachment_citations: Option<Vec<serde_json::Value>>,
    /// Final authoritative text; replace accumulated text rather than append.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content: Option<String>,
    /// 累计 token 数 (进度指示)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub count: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// 流结束标记
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub done: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<StreamStatus>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StreamStatus {
    Completed,
    Cancelled,
    Failed,
}

// ============ nebula ============

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionInfo {
    pub id: String,
    pub name: String,
    pub created_at: String,
    pub memory_count: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionsResponse {
    #[serde(default)]
    pub sessions: Vec<SessionInfo>,
    pub count: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateSessionResponse {
    pub session_id: String,
    #[serde(default)]
    pub name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MemoryRecord {
    pub id: String,
    pub session_id: String,
    pub content: String,
    #[serde(default, rename = "type")]
    pub memory_type: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub metadata: HashMap<String, String>,
    #[serde(default)]
    pub importance: Option<f64>,
    #[serde(default)]
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchHit {
    pub key: String,
    pub score: f64,
    #[serde(default)]
    pub record: Option<MemoryRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchResponse {
    #[serde(default)]
    pub results: Vec<SearchHit>,
    #[serde(default)]
    pub count: Option<u64>,
    #[serde(default)]
    pub query: Option<String>,
}

// ============ devops ============

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CpuMetrics {
    pub usage_percent: f64,
    pub cores: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MemoryMetrics {
    pub total_gb: f64,
    pub used_gb: f64,
    pub usage_percent: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiskMetrics {
    pub total_gb: f64,
    pub free_gb: f64,
    pub usage_percent: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SystemMetrics {
    #[serde(default)]
    pub samples: Option<std::collections::BTreeMap<String, MetricSample>>,
    pub cpu: CpuMetrics,
    pub memory: MemoryMetrics,
    pub disk: DiskMetrics,
    pub process_count: u32,
    #[serde(default)]
    pub goroutines: Option<u32>,
    pub timestamp: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MetricSample {
    pub value: Option<f64>,
    pub unit: String,
    pub source: String,
    pub quality: String,
    pub missing_reason: Option<String>,
}
