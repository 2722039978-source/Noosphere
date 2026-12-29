import { api, invoke } from './api';
import { waitForWorkspaceRun } from './task-client';
import { MODEL_IDENTITY_UPDATED } from './model-identity-events';
import { tr } from './language.ts';
import type { ModelEngineeringError, ModelEngineeringRequest, ModelEngineeringResponses } from './model-engineering-types';

// Keep the wire keys explicit. The live canary endpoints use "releases"
// and "requests", independently of their operation names.
type ListOperation = Extract<keyof ModelEngineeringResponses, `list_${string}`>;
const listFields: { [K in ListOperation]: keyof ModelEngineeringResponses[K] } = {
  list_models: 'models',
  list_profiles: 'profiles',
  list_datasets: 'datasets',
  list_evaluations: 'evaluations',
  list_policies: 'policies',
  list_releases: 'releases',
  list_live_canaries: 'releases',
  list_live_canary_requests: 'requests',
};

/** The idempotency key belongs to the caller's intent; an explicit retry reuses this request unchanged. */
export async function modelEngineering<R extends ModelEngineeringRequest>(request: R): Promise<ModelEngineeringResponses[R['operation']]> {
  const result = await invoke<ModelEngineeringResponses[R['operation']]>('model_engineering', { request });
  // A missing list is a failed read. Reject before a page replaces its last
  // usable collection or iterates over an incomplete response.
  if (request.operation in listFields) {
    const field = listFields[request.operation as ListOperation];
    const rows = result && typeof result === 'object' ? Reflect.get(result, field) : undefined;
    if (!Array.isArray(rows) || rows.some(item => !item || typeof item !== 'object' || Array.isArray(item))) {
      throw new Error(tr("服务返回的列表不完整，请重新读取。"));
    }
  }
  if (request.operation === 'discover' || request.operation === 'register_model') {
    window.dispatchEvent(new Event(MODEL_IDENTITY_UPDATED));
  }
  return result;
}

/** Keep HTTP code, status, current revision, and gate decisions visible after IPC rejection. */
export function asModelEngineeringError(error: unknown): ModelEngineeringError {
  if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') {
    return error as ModelEngineeringError;
  }
  return { message: String(error) };
}

/** Observing a run never owns or cancels the durable backend task. */
export function waitForModelEngineeringRun(runId: string, options: Parameters<typeof waitForWorkspaceRun>[2] = {}) {
  return waitForWorkspaceRun(runId, api.getWorkspaceRun, options);
}
