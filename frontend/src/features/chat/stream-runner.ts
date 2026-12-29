import { tr } from '../../lib/language.ts';
import type { AgentAuthorization, ChatAttachmentTurn, ContextCitation } from '@/lib/api';

export const maxReasoningContentUnits = 1024 * 1024;

export type RunPhase = "preparing" | "waiting" | "streaming";
export type RunStatus = "registered" | "disconnected" | "completed" | "cancelled" | "failed";
export interface RunIdentity { requestId: string; sessionId: string; messageId: string; workspaceId?: string; projectId?: string }
export interface RunEvent {
  request_id?: string;
  /** The send has ended; the durable worker owns execution status. */
  registered?: boolean;
  token?: string;
  reasoning_content?: string;
  attachment_citations?: ContextCitation[];
  content?: string;
  error?: string;
  done?: boolean;
  status?: RunStatus;
}
export interface RunInput extends RunIdentity {
  agentMode?: boolean;
  authorization?: AgentAuthorization;
  goalText?: string;
  attachmentTurn?: ChatAttachmentTurn;
  reviewedActions?: boolean;
  modelId: string;
  begin: () => void;
  prepare: (signal: AbortSignal) => Promise<{ role: string; content: string }[]>;
}
interface RunnerOptions {
  start: (input: RunInput, messages: { role: string; content: string }[], receive: (event: RunEvent) => void) => Promise<void>;
  cancel: (requestId: string) => Promise<unknown>;
  active: (run: (RunIdentity & { phase: RunPhase }) | null) => void;
  append: (run: RunIdentity, text: string, reasoning?: string) => void;
  attachmentCitations?: (run: RunInput, citations: ContextCitation[]) => void;
  finish: (run: RunIdentity, status: RunStatus, error?: string, content?: string) => void;
  cancelError: (requestId: string, error: unknown) => void;
  immediateFirstToken?: boolean;
  batchMs?: number;
  timeoutMs?: number;
}
interface Running {
  starting: boolean;
  input: RunInput;
  controller: AbortController;
  phase: RunPhase;
  ended: boolean;
  visibleText?: boolean;
  buffer: string;
  reasoningBuffer: string;
  reasoningUnits: number;
  batch?: ReturnType<typeof setTimeout>;
  deadline?: ReturnType<typeof setTimeout>;
  registration?: Promise<void>;
  acknowledged?: Promise<void>;
}

/** Request-owned lifecycle, independent of which page or session is currently visible. */
export function createStreamRunner(options: RunnerOptions) {
  let current: Running | null = null;
  const cancellations = new Set<Promise<unknown>>();
  function flush(run = current) {
    if (!run) return;
    clearTimeout(run.batch);
    run.batch = undefined;
    const text = run.buffer;
    const reasoning = run.reasoningBuffer;
    run.buffer = "";
    run.reasoningBuffer = "";
    if (text || reasoning) options.append(run.input, text, reasoning || undefined);
  }
  function finish(run: Running, status: RunStatus, error?: string, content?: string) {
    if (run.ended) return;
    run.ended = true;
    clearTimeout(run.deadline);
    if (content !== undefined) run.buffer = "";
    flush(run);
    run.controller.abort();
    if (current === run) { current = null; options.active(null); }
    options.finish(run.input, status, error, content);
  }
  function cancelTransport(run: Running) {
    if (!run.acknowledged) return Promise.resolve();
    // Register first, cancel second: a fast stop must not miss a command still in flight.
    const pending = run.acknowledged.then(() => options.cancel(run.input.requestId));
    cancellations.add(pending);
    void pending.then(
      () => cancellations.delete(pending),
      (error) => { cancellations.delete(pending); options.cancelError(run.input.requestId, error); },
    );
    return pending;
  }
  function resetIdleDeadline(run: Running, initial = false) {
    if (run.input.agentMode || run.ended) return;
    clearTimeout(run.deadline);
    // First output can include OCR (180s), queue admission (60s), and
    // upstream setup (120s). After progress only the model idle budget applies.
    const timeout = initial ? (run.input.attachmentTurn?.ocr_purpose ? 375_000 : 195_000) : 130_000;
    run.deadline = setTimeout(() => {
      if (run.ended) return;
      finish(run, "failed", tr("等待模型输出超时，请重试。"));
      void cancelTransport(run).catch(() => {});
    }, options.timeoutMs ?? timeout);
  }
  function receive(run: Running, event: RunEvent) {
    if (current !== run || run.ended || (event.request_id && event.request_id !== run.input.requestId)) return;
    if (event.token || event.reasoning_content) resetIdleDeadline(run);
    if (event.attachment_citations && run.input.attachmentTurn?.ocr_purpose) {
      options.attachmentCitations?.(run.input, event.attachment_citations);
    }
    if (event.reasoning_content && run.reasoningUnits < maxReasoningContentUnits) {
      const delta = event.reasoning_content.slice(0, maxReasoningContentUnits - run.reasoningUnits);
      const lastUnit = delta.charCodeAt(delta.length - 1);
      const splitsCharacter = delta.length < event.reasoning_content.length && lastUnit >= 0xd800 && lastUnit <= 0xdbff;
      run.reasoningUnits += delta.length;
      run.reasoningBuffer += splitsCharacter ? delta.slice(0, -1) : delta;
    }
    if (event.token) run.buffer += event.token;
    if (run.buffer || run.reasoningBuffer) {
      if (run.phase !== "streaming") {
        run.phase = "streaming";
        options.active({ ...run.input, phase: "streaming" });
      }
      // Reasoning can start well before the first visible answer.
      if (options.immediateFirstToken && event.token && !run.visibleText && !event.done && !event.error && !event.status) {
        run.visibleText = true;
        flush(run);
      } else {
        run.batch ??= setTimeout(() => flush(run), options.batchMs ?? 32);
      }
    }
    if (event.error || event.done || event.status) {
      const status = event.status ?? (event.error ? "failed" : run.input.agentMode && event.registered ? "registered" : "completed");
      finish(run, status, event.error, event.content);
    }
  }
  return {
    get active() { return current && !current.starting ? current.input : null; },
    flush,
    async waitForRegistration() { await current?.registration; },
    start(input: RunInput): boolean {
      if (current) return false;
      const run: Running = { input, starting: true, controller: new AbortController(), phase: "preparing", ended: false, buffer: "", reasoningBuffer: "", reasoningUnits: 0 };
      current = run;
      options.active({ ...input, phase: "preparing" });
      try { input.begin(); } catch (error) {
        finish(run, "failed", String(error));
        return false;
      }
      run.starting = false;
      // Native close waits through asynchronous preparation. An explicit
      // stop only needs the IPC acknowledgement when a command was sent.
      run.registration = (async () => {
        const messages = await input.prepare(run.controller.signal);
        if (run.ended) return;
        run.phase = "waiting";
        options.active({ ...input, phase: "waiting" });
        // Agent 的执行期限由后台任务管理，排队和多轮请求继续读取任务状态。
        resetIdleDeadline(run, true);
        run.acknowledged = options.start(input, messages, (event) => receive(run, event));
        await run.acknowledged;
      })();
      void run.registration.catch(error => {
        if (!run.ended) finish(run, "failed", error instanceof Error ? error.message : String(error));
      });
      return true;
    },
    cancel(): Promise<unknown> {
      const run = current;
      if (!run) return Promise.resolve();
      finish(run, "cancelled");
      return cancelTransport(run);
    },
    async settleCancellations() { await Promise.allSettled([...cancellations]); },
  };
}
