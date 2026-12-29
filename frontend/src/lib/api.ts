import { tr } from './language.ts';
/**
 * 类型安全的 Tauri IPC 客户端
 * 类型与 src-tauri/src/commands/types.rs 一一对齐 (Rust serde 直接返回结构化对象)
 */
import { invoke as desktopInvoke, type Channel, type InvokeArgs, type InvokeOptions } from "@tauri-apps/api/core";
import type { CollaborationMode, CollaborationRecord, CollaborationRequest } from './collaboration';

export function invoke<T>(command: string, args?: InvokeArgs, options?: InvokeOptions): Promise<T> {
  if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) return Promise.reject(new Error(tr("当前为浏览器预览，请在 Noosphere 桌面应用中连接本地服务。")));
  return desktopInvoke<T>(command, args, options);
}

// ============ 错误 ============

/** Rust ApiError: { message } */
export interface ApiError {
  message: string;
}

export function errMessage(e: unknown): string {
  if (typeof e === "string") return e;
  if (e && typeof e === "object" && "message" in e) return String((e as ApiError).message);
  return String(e);
}

// ============ 类型定义 (对齐 types.rs) ============

export interface ModuleState {
  name: string;
  state?: string | null;
  error?: string | null;
}

export interface HealthResponse {
  degraded?: boolean;
  failed_modules?: string[];
  status: string;
  version: string;
  modules: Record<string, ModuleState>;
  time: string;
}

export interface BackendStatus {
  running: boolean;
  restarts: number;
  error?: string | null;
  data_dir?: string | null;
}

export interface ModelConfig {
  id: string;
  name: string;
  provider: string;
  base_url: string;
  model_name: string;
  vendor?: string;
  model_family?: string;
  deployment?: 'local'|'api'|'';
  context_length?: number;
  metadata?: { vendor?:string;family?:string;architecture?:string;parameter_size?:string;quantization?:string;context_length?:number;source?:string;features?: Partial<Record<'vision' | 'tools' | 'reasoning', 'supported' | 'unsupported'>> };
  enabled?: boolean | null;
  is_default?: boolean | null;
  api_key?: string | null;
  capabilities?: ModelCapabilities | null;
  credential?: { provider: string; status: string; reason: string } | null;
  max_tokens?: number;
  max_tokens_field?: string;
  temperature?: number;
  supports_temperature?: boolean | null;
  protocol_options?: ProtocolOptions;
  reset_temperature_support?: boolean;
  tool_transport?: string;
}

export interface ProtocolOptions {
  vision?: boolean;
  tools?: boolean;
  streaming?: boolean;
  reasoning?: boolean;
  structured_output?: boolean;
  top_p?: number;
}

export interface Capability {
  supported: boolean; available: boolean; code: string; reason: string;
  verification: 'not_checked' | 'requires_discovery' | 'not_applicable';
}
export interface ModelCapabilities {
  schema_version: number; source: string;
  local_endpoint?: boolean;
  fingerprint?: string;
  chat: Capability; agent_tools: Capability; native_evaluation: Capability;
}

export interface ModelsResponse {
  models: ModelConfig[];
  count?: number | null;
  deepseek_ocr_available?: boolean;
}

export interface ModelSelection {
  scope: 'session' | 'workspace' | 'global';
  workspace_id: string;
  session_id: string;
  model_id: string;
}
export interface ModelSelectionResult {
  workspace_id: string;
  session_id: string;
  model_id: string;
  bound: boolean;
}

export interface DiscoveredModel { id: string; name: string; loaded?: boolean; downloaded?: boolean; vision?: boolean; launch_identity?: string; needs_restart?: boolean }
export interface ModelDiagnostic {
  status: 'ok' | 'error'; model: string; provider: string; endpoint: string;
  service: 'online' | 'offline' | 'unknown'; model_discovery: 'found' | 'missing' | 'unknown';
  model_loaded: 'loaded' | 'not_loaded' | 'unknown'; inference: 'succeeded' | 'failed' | 'skipped';
  stage: string; code?: string; error?: string; http_status?: number; latency_ms?: number;
  reported_model?: string; temperature_omitted?: boolean;
  models?: DiscoveredModel[]; checks?: { stage: string; endpoint: string; status: string; http_status?: number; code?: string }[];
}
export type LocalEngineId = 'ollama' | 'lm_studio' | 'bonsai' | 'deepseek_local' | 'custom_llama';
export type LocalEngineAction = 'start' | 'stop' | 'restart' | 'switch';
export interface LocalEngine {
  id: LocalEngineId; name: string; provider: string; base_url: string;
  installed: boolean; can_start?: boolean; managed: boolean; state: 'missing' | 'stopped' | 'starting' | 'online' | 'unavailable';
  models: DiscoveredModel[]; version?: string; code?: string; error?: string; log_path?: string; directory?: string;
  supported?: boolean; available?: boolean; verification?: 'service_identity' | 'not_checked';
}

export interface LibraryModel {
  id: string;
  name: string;
  path: string;
  size: number;
  architecture?: string | null;
  trained_context?: number | null;
  projector?: string | null;
  runtime_id?: string | null;
  effective_runtime_id?: string | null;
  context?: number | null;
  gpu_layers?: number | null;
  device?: string | null;
  suggested_context: number;
  launch_identity: string;
  fit?: 'tight' | 'likely' | 'unknown';
  status: 'ready' | 'file_missing' | 'file_changed' | 'runtime_missing' | 'runtime_changed' | 'projector_missing';
}

export interface LibraryRuntime {
  id: string;
  path: string;
  version: string;
  devices: string[];
  device_details?: { id: string; description: string; total_mib: number | null; free_mib: number | null }[];
  status: 'ready' | 'missing' | 'changed';
}

export interface ModelLibrary {
  version: number; install_options?: { backend: string; size: number }[]; available_ram_bytes?: number | null; models: LibraryModel[]; runtimes: LibraryRuntime[]; candidates: string[]; warnings: string[];
}

export type LibraryChange =
  | { action: 'import'; paths: string[] }
  | { action: 'scan' | 'authorize_runtime'; path: string }
  | { action: 'forget' | 'forget_runtime' | 'diagnose_runtime'; id: string }
  | { action: 'relocate'; id: string; path: string }
  | { action: 'configure'; id: string; name: string; projector: string | null; runtime_id: string | null;
      context: number | null; gpu_layers: number | null; device: string | null }
  | { action: 'install_runtime'; backend?: string };

export interface DesktopPlatform {
  os: string; arch: string; native_titlebar: boolean;
  supported: boolean; available: boolean; verification: 'target_manifest';
  minimum_os?: string | null; abi?: string | null; reason?: string | null;
}

export interface ChatMessageParam {
  role: string;
  content: string;
}

export interface ChatResponse {
  id?: string | null;
  model?: string | null;
  provider?: string | null;
  content: string;
  tokens_used?: number | null;
  latency_ms?: number | null;
  timestamp?: string | null;
}

/** 流式 Channel 消息 (Rust StreamChunk) */
export interface StreamChunk {
  request_id?: string;
  token?: string;
  reasoning_content?: string;
  attachment_citations?: ContextCitation[];
  content?: string;
  count?: number;
  error?: string;
  done?: boolean;
  status?: "completed" | "cancelled" | "failed";
}

export interface SessionInfo {
  id: string;
  name: string;
  created_at: string;
  memory_count?: number | null;
}

export interface SessionsResponse {
  sessions: SessionInfo[];
  count?: number | null;
}

export interface CreateSessionResponse {
  session_id: string;
  name?: string | null;
}

export interface MemoryRecord {
  id: string;
  session_id: string;
  content: string;
  type?: string | null;
  tags: string[];
  metadata: Record<string, string>;
  importance?: number | null;
  created_at: string;
}

export interface SearchHit {
  key: string;
  score: number;
  record?: MemoryRecord | null;
}

export interface SearchResponse {
  results: SearchHit[];
  count?: number | null;
  query?: string | null;
}

export interface SystemMetrics {
  samples?: Record<string, {
    value: number | null;
    unit: string;
    source: string;
    quality: string;
    missing_reason?: string | null;
  }> | null;
  cpu: { usage_percent: number; cores: number };
  memory: { total_gb: number; used_gb: number; usage_percent: number };
  disk: { total_gb: number; free_gb: number; usage_percent: number };
  process_count: number;
  goroutines?: number | null;
  timestamp: string;
}

export interface Workspace {
  id: string;
  name: string;
  project_path: string;
  project_binding_id?: string;
  project_id: string;
  default_model_id: string;
  created_at: string;
  updated_at: string;
}
export interface KnowledgeSource {
  kind: 'note' | 'chat' | 'file'; file?: string; start_line?: number; end_line?: number;
  source_hash?: string; project_path?: string; session_id?: string; message_id?: string; excerpt?: string;
}
export interface KnowledgeMemory {
  id: string; workspace_id: string; content: string;
  category: 'convention' | 'decision' | 'preference' | 'solution';
  status: 'proposed' | 'confirmed' | 'paused' | 'rejected' | 'superseded'; revision: number;
  source: KnowledgeSource; created_at: string; updated_at: string;
  valid_until?: string; supersedes?: string; supersedes_revision?: number; superseded_by?: string; inactive_reason?: string;
}
interface KnowledgeRevisionScope {
  revision: number;
  expected_project_path: string;
}
export interface KnowledgeRevisionProposal {
  before: KnowledgeMemory;
  after: string;
}
export interface ContextCitation {
  id: string; kind: 'code' | 'memory' | 'artifact' | 'attachment'; title: string; excerpt: string; workspace_id: string;
  project_id?: string; file?: string; start_line?: number; end_line?: number;
  source_hash?: string; symbol?: string; memory_id?: string; revision?: number; artifact_id?: string;
  attachment_id?: string; page?: number;
}

export interface ChatAttachment {
  id: string; name: string; size: number; source_hash: string;
  ocr_required?: boolean;
}
export type AttachmentOCRPurpose = 'rich_layout_recognition' | 'text_recognition';
export interface ChatAttachmentTurn {
  message_id: string; ids: string[]; question: string;
  ocr_purpose?: AttachmentOCRPurpose;
}

export interface SourceLocation {
  symbol?: string;
  file: string;
  start_line: number;
  end_line: number;
  source_hash?: string;
}

export interface SourceExcerpt extends SourceLocation {
  matches_version: boolean;
  excerpt?: string;
}

export interface ProjectSourceSearch {
  results: (SourceLocation & { excerpt: string })[] | null;
  partial: boolean;
}

export interface SourceTrace {
  revision: string;
  matches: SourceLocation[];
  relations: {
    kind: string;
    source: SourceLocation;
    target?: SourceLocation;
    candidates?: SourceLocation[];
    status: 'resolved' | 'candidate' | 'unresolved';
    reason?: string;
  }[];
  warnings: string[];
}

export type ArtifactTool = 'inspect-pe-imports' | 'inspect-go-binary';
export interface ArtifactRecord {
  id: string;
  tool: ArtifactTool;
  path: string;
  source_hash: string;
  observed_at: string;
  evidence: { normalized_result: Record<string, unknown>; limitations?: string[] };
}
export interface PreparedContext {
  workspace_id: string; project_id: string; context: string;
  citations: ContextCitation[]; warnings: string[]; mode: 'lexical' | 'semantic';
}
export type AgentMode = 'auto' | 'review';
export interface AgentAuthorization {
  engine_version: 2;
  mode: AgentMode;
  authorized_binding_id: string;
  budget?: { model_calls: number; tool_calls: number; active_seconds: number };
  collaboration?: CollaborationRequest;
}
export interface AgentArtifact { id: string; name: string; path: string; mime: string; size: number; sha256: string; checks?: string[]; preview?: boolean }
export interface AgentChange { path: string; kind: string; before_hash?: string; after_hash?: string; diff?: string }
export interface AgentServiceEffect { id: string; name: string; before: string; after: string; status: string; digest: string }
export interface AgentFileConflict { path: string; before_hash?: string; proposal_hash?: string; current_hash?: string; diff?: string }
export interface AgentDelivery { conflicts?: AgentFileConflict[]; effects?: AgentServiceEffect[]; can_restore_services?: boolean; changes: AgentChange[]; change_offset?: number; change_total?: number; next_change_offset?: number | null; digest: string; artifacts: AgentArtifact[]; published: boolean; undone: boolean; undo_receipt_pending?: boolean; history?: boolean; publication_state?: 'draft' | 'publishing' | 'published' | 'undoing' | 'undoing_partial' | 'undone'; can_undo?: boolean; approval?: string }
export interface AgentControl { action: 'steer' | 'pause' | 'resume' | 'approve' | 'reject' | 'mode' | 'extend' | 'undo' | 'restore_service' | 'rebind'; value?: string; request_id: string; expected?: string }
export interface WorkspaceRun {
  engine_version?: number;
  collaboration_mode?: CollaborationMode;
  collaboration?: CollaborationRecord;
  id: string;
  workspace_id: string;
  session_id: string;
  kind: 'chat' | 'index' | 'diagnosis' | 'agent' | 'evaluation' | 'release_simulation' | (string & {});
  reference_id?: string;
  reference_generation?: number;
  title: string;
  goal?: string;
  project?: { path: string; id: string };
  status: 'queued' | 'running' | 'paused' | 'waiting_approval' | 'budget_exhausted' | 'completed' | 'failed' | 'cancelled' | 'interrupted';
  phase: string;
  error: string;
  model_id: string;
  created_at: string;
  updated_at: string;
  result: unknown;
}
export interface WorkspaceRunList {
  runs: WorkspaceRun[];
  pending_approvals?: Record<string, Record<string, number>>;
}
export interface WorkspaceRunPage extends WorkspaceRunList {
  next_cursor?: string;
  activity?: WorkspaceRunList;
}
export interface AgentAction {
 id:string;workspace_id:string;run_id:string;project_path:string;kind:'file'|'test'|'service';status:string;reason:string;path?:string;before?:string;after?:string;existed:boolean;before_hash?:string;after_hash?:string;runner?:string;command?:string;service?:string;target?:string;previous?:string;output?:string;error?:string;
 blocked_reason?: string;
 exit_code?: number;
 restored_history?: boolean;
 restored_status?: string;
}
export interface RunEvent {
  seq: number;
  run_id: string;
  phase: string;
  message: string;
  data: unknown;
  created_at: string;
}

// ============ IPC 封装 (零 JSON.parse) ============

// The task card and full record can both be visible. Coalesce simultaneous
// stop clicks while allowing a failed request to be retried explicitly.
const stoppingRuns = new Map<string, Promise<WorkspaceRun>>();
function cancelWorkspaceRun(id: string) {
  const pending = stoppingRuns.get(id);
  if (pending) return pending;
  const request = invoke<WorkspaceRun>('cancel_workspace_run', { id }).finally(() => stoppingRuns.delete(id));
  stoppingRuns.set(id, request);
  return request;
}

export const api = {
  agentRenderPacks: (kind?: 'html' | 'office') => invoke<{ packs: { kind: 'html' | 'office'; name: string; description: string; installed: boolean; available: boolean; size_bytes: number; version: string }[] }>('agent_render_packs', { kind }),
  agentToolpack: (install = false) => invoke<{ installed: boolean; available: boolean; version: string; size_bytes: number; description: string; formats?: string[]; renderer?: string }>('agent_toolpack', { install }),
  agentGrant: (workspaceId: string, bindingId?: string) => invoke<{ binding_id: string; collaboration_version?: number }>('agent_grant', { workspaceId, bindingId }),
  agentDelivery: (workspaceId: string, runId: string, changeOffset = 0) => invoke<AgentDelivery>('agent_delivery', { workspaceId, runId, changeOffset }),
  agentControl: (workspaceId: string, runId: string, control: AgentControl) => invoke('agent_control', { workspaceId, runId, control }),
  agentPreview: (workspaceId: string, runId: string, artifactId: string) => invoke<ArrayBuffer>('agent_preview', { workspaceId, runId, artifactId }),
  exportAgentArtifact: (workspaceId: string, runId: string, artifact: AgentArtifact) => invoke<boolean>('export_agent_artifact', { workspaceId, runId, artifactId: artifact.id, name: artifact.name, size: artifact.size, sha256: artifact.sha256 }),
  listAgentActions: (workspaceId:string,runId:string) => invoke<{actions:AgentAction[]}>('list_agent_actions',{workspaceId,runId}),
  decideAgentAction: (workspaceId:string,id:string,decision:string) => invoke<AgentAction>('decide_agent_action',{workspaceId,id,decision}),
  listKnowledge: (workspaceId: string) => invoke<{ memories: KnowledgeMemory[] }>('list_knowledge', { workspaceId }),
  countKnowledge: (workspaceId: string) => invoke<
    { workspace_id: string; project_path: string; count: number } | { memories: KnowledgeMemory[] }
  >('list_knowledge', { workspaceId, countOnly: true }),
  saveKnowledge: (workspaceId: string, memory: Partial<KnowledgeMemory> & Pick<KnowledgeMemory, 'content' | 'category' | 'source'> & { expected_project_path?: string }) => invoke<KnowledgeMemory>('save_knowledge', { workspaceId, memory }),
  suggestKnowledgeRevision: (workspaceId: string, memoryId: string, input: KnowledgeRevisionScope & { instruction: string; session_id?: string; model_id?: string }) => invoke<KnowledgeRevisionProposal>('suggest_knowledge_revision', { workspaceId, memoryId, input }),
  deleteKnowledge: (workspaceId: string, memoryId: string, input: KnowledgeRevisionScope) => invoke<{ deleted: boolean }>('delete_knowledge', { workspaceId, memoryId, input }),
  prepareContext: (workspaceId: string, query: string) => invoke<PreparedContext>('prepare_context', { workspaceId, query }),
  listWorkspaces: () => invoke<{ workspaces: Workspace[] }>('list_workspaces'),
  projectLaunchCandidate: () => invoke<string | null>('project_launch_candidate'),
  pickProjectFolder: () => invoke<string | null>('pick_project_folder'),
  desktopPlatform: () => invoke<DesktopPlatform>('desktop_platform'),
  revealProjectFolder: (path: string) => invoke<void>('reveal_project_folder', { path }),
  openProjectWorkspace: (path: string) => invoke<Workspace>('open_project_workspace', { path }),
  saveWorkspace: (workspace: Partial<Workspace> & Pick<Workspace, 'name' | 'project_path' | 'default_model_id'>) => invoke<Workspace>('save_workspace', { workspace }),
  listWorkspaceRuns: (workspaceId: string, tasksOnly = false, limit?: number, cursor?: string, summary?: boolean) =>
    invoke<WorkspaceRunPage>('list_workspace_runs', { workspaceId, tasksOnly, limit, cursor, summary }),
  submitWorkspaceRun: (workspaceId: string, kind: WorkspaceRun['kind'], title: string, input: unknown) => invoke<WorkspaceRun>('submit_workspace_run', { workspaceId, kind, title, input }),
  getWorkspaceRun: (id: string) => invoke<WorkspaceRun>('get_workspace_run', { id }),
  getRunEvents: (id: string, after = 0) => invoke<{ events: RunEvent[] }>('get_run_events', { id, after }),
  cancelWorkspaceRun,
  // services
  checkHealth: () => invoke<HealthResponse>("check_health"),
  getBackendStatus: () => invoke<BackendStatus>("get_backend_status"),
  startBackend: () => invoke<{ status: string }>("start_backend"),

  // gateway
  getModels: () => invoke<ModelsResponse>("get_models"),
  selectModel: (selection: ModelSelection) => invoke<ModelSelectionResult>('select_model', { selection }),
  getModelSelection: (workspaceId: string, sessionId: string) => invoke<ModelSelectionResult>('get_model_selection', { workspaceId, sessionId }),
  testModel: (id: string) => invoke<ModelDiagnostic>("test_model", { id }),
  probeModel: (model: ModelConfig, infer = true) => invoke<ModelDiagnostic>('probe_model', { model, infer }),
  listLocalEngines: (workspacePath = '') => invoke<{ engines: LocalEngine[] }>('list_local_engines', { workspacePath }),
  controlLocalEngine: (engineId: LocalEngineId, action: LocalEngineAction, directory?: string, model?: string, expectedIdentity?: string) => invoke<LocalEngine>('control_local_engine', { engineId, action, directory, model, expectedIdentity }),
  modelLibrary: () => invoke<ModelLibrary>('model_library_snapshot'),
  changeModelLibrary: (change: LibraryChange) => invoke<ModelLibrary>('modify_model_library', { change }),
  pickModelLibraryFiles: (kind: 'models' | 'model' | 'projector' | 'runtime' | 'directory') =>
    invoke<string[]>('pick_model_library_files', { kind }),
  localEngineLog: (engineId: LocalEngineId) => invoke<{ path: string; content: string }>('local_engine_log', { engineId }),
  addModel: (model: ModelConfig) => invoke("add_model", { model }),
  deleteModel: (id: string) => invoke("delete_model", { id }),
  chat: (
    messages: ChatMessageParam[],
    modelId?: string,
    project?: string,
    systemPrompt?: string
  ) =>
    invoke<ChatResponse>("gateway_chat", {
      messages,
      modelId: modelId ?? null,
      project: project ?? null,
      systemPrompt: systemPrompt ?? null,
    }),
  gatewayStats: () => invoke("gateway_stats"),

  // nebula
  listSessions: () => invoke<SessionsResponse>("list_sessions"),
  createSession: (name: string) => invoke<CreateSessionResponse>("create_session", { name }),
  storeMemory: (
    sessionId: string,
    content: string,
    memoryType?: string,
    tags?: string[],
    metadata?: Record<string, string>
  ) =>
    invoke("store_memory", {
      sessionId,
      content,
      memoryType: memoryType ?? null,
      tags: tags ?? null,
      metadata: metadata ?? null,
    }),
  searchMemories: (sessionId: string, query: string, topK?: number) =>
    invoke<SearchResponse>("search_memories", {
      sessionId,
      query,
      topK: topK ?? null,
    }),
  nebulaStats: () => invoke("nebula_stats"),

  // devops
  devopsStatus: () => invoke("get_status"),
  metrics: () => invoke<SystemMetrics>("get_metrics"),
  diagnose: (issue: string) => invoke("diagnose", { issue }),
  executeTool: (name: string, args?: Record<string, unknown>) =>
    invoke("execute_tool", { name, args: args ?? null }),
  listTools: () => invoke("list_tools"),
  devopsLoop: (requestId: string, issue: string) => invoke<{answer:string; trace: {action:string;thought:string;result?:{success:boolean;output:string;error?:string}}[]}>("devops_loop", {requestId, issue}),

  // codelens
  codelensIndex: (projectPath: string, exclude?: string[]) =>
    invoke("codelens_index", { projectPath, exclude: exclude ?? null }),
  codelensSearch: (projectPath: string, query: string) =>
    invoke("codelens_search", { projectPath, query }),
  codelensAnalyze: (projectPath: string, file: string) =>
    invoke("codelens_analyze", { projectPath, file }),
  codelensHealth: () => invoke("codelens_health"),
  codelensTrace: (workspaceId: string, query: string) =>
    invoke<SourceTrace>('codelens_trace', { workspaceId, query }),
  codelensProjectSearch: (workspaceId: string, query: string) =>
    invoke<ProjectSourceSearch>('codelens_project_search', { workspaceId, query }),
  codelensSource: (workspaceId: string, location: SourceLocation) =>
    invoke<SourceExcerpt>('codelens_source', { workspaceId, file: location.file, startLine: location.start_line, endLine: location.end_line, sourceHash: location.source_hash ?? null }),
  codelensInspectArtifact: (workspaceId: string, path: string, tool: ArtifactTool) =>
    invoke<ArtifactRecord>('codelens_inspect_artifact', { workspaceId, path, tool }),
  codelensGetArtifact: (workspaceId: string, id: string) =>
    invoke<ArtifactRecord>('codelens_get_artifact', { workspaceId, id }),

  stageChatAttachment: (metadata: { workspace_id: string; session_id: string; project_path: string; id: string; name: string; offset: number; size: number }, bytes: ArrayBuffer) =>
    invoke<{ received: number; attachment?: ChatAttachment }>('stage_chat_attachment', bytes, { headers: { 'x-noosphere-attachment': encodeURIComponent(JSON.stringify(metadata)) } }),
  discardChatAttachment: (workspaceId: string, sessionId: string, id: string) =>
    invoke('discard_chat_attachment', { workspaceId, sessionId, id }),
  prepareChatAttachments: (workspaceId: string, sessionId: string, turn: ChatAttachmentTurn) =>
    invoke<{ citations: ContextCitation[] }>('prepare_chat_attachments', { workspaceId, sessionId, turn }),
  deleteSessionAttachments: (workspaceId: string, sessionId: string) =>
    invoke('delete_session_attachments', { workspaceId, sessionId }),

  // 流式对话: Channel 直接传递结构化 StreamChunk
  chatStream: (
    requestId: string,
    messages: ChatMessageParam[],
    onEvent: Channel<StreamChunk>,
    modelId?: string,
    workspaceId?: string,
    sessionId?: string,
    attachmentTurn?: ChatAttachmentTurn,
    preview?: boolean,
  ) => invoke("gateway_chat_stream", { requestId, messages, onEvent, modelId: modelId ?? null, workspaceId: workspaceId ?? null, sessionId: sessionId ?? null, attachmentTurn: attachmentTurn ?? null, ...(preview ? { preview } : {}) }),
  cancelChat: (requestId: string) => invoke("gateway_chat_cancel", { requestId }),
};

export type { Channel };
