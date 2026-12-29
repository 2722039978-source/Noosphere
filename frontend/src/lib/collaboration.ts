import type { ContextCitation, SourceLocation } from './api';

export type CollaborationMode = 'writing' | 'research' | 'code';
export type Material = 'attachments' | 'images' | 'sources' | 'index' | 'memory' | 'history' | 'draft';

export interface CollaborationRole {
  model_id: string;
  duty: string;
  preference?: string;
  materials: Material[];
  optional?: boolean;
  allow_remote?: boolean;
  expected_fingerprint?: string;
}

export interface CollaborationRequest {
  version: 1;
  mode: CollaborationMode;
  local_only: boolean;
  roles: CollaborationRole[];
  same_model?: boolean;
  history?: string;
  sources?: SourceLocation[];
  project_binding_id?: string;
}

export interface CollaborationStep {
  id: string;
  role: number;
  attempt: number;
  status: 'running' | 'completed' | 'failed' | 'stale' | 'unknown';
  input_version: string;
  version?: string;
  content?: string;
  error?: string;
  reported_model?: string;
  model_id: string;
  model: string;
  elapsed_ms: number;
  attempts: number;
  tokens?: number;
  estimated_tokens?: number;
  usage_known?: boolean;
  dependencies?: string[];
  evidence?: string[];
  received?: string[];
  notes?: string;
  warning?: string;
}

export interface CollaborationRecord {
  version: 1;
  mode: CollaborationMode;
  local_only: boolean;
  revision: number;
  history?: boolean;
  roles: (CollaborationRole & { local: boolean; model: string; provider: string; vision?: boolean; fingerprint?: string })[];
  steps: CollaborationStep[];
  citations?: (ContextCitation & { material?: Material })[];
  model_calls: number;
  http_attempts: number;
  tokens: number;
  estimated_tokens: number;
  active_ms: number;
  max_model_calls: number;
  max_tokens: number;
  max_active_seconds?: number;
}
