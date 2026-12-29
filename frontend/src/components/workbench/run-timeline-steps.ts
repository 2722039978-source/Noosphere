import { tr } from '../../lib/language.ts';
import type { RunEvent } from '@/lib/api';

export interface RunTimelineStep {
  key: string;
  label: string;
  time?: string;
  status?: string;
  duration?: number;
  payload?: unknown;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function nonempty(value: unknown) {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function toolStatus(data: Record<string, unknown> | undefined) {
  const success = record(data?.result)?.success;
  if (success === true) return tr("已完成");
  if (success === false) return tr("失败");
  return tr("已记录");
}

function duration(data: Record<string, unknown> | undefined) {
  const value = data?.duration_ms;
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** The persisted tool result fills older or incomplete event histories. */
export function runTimelineSteps(events: readonly RunEvent[], result: unknown, active: boolean) {
  const rows: RunTimelineStep[] = [];
  const toolRows = new Map<string, number>();
  const seen = new Set<number>();

  function appendTool(key: string, payload: unknown, options: { time?: string; label: string; started?: boolean; diagnosis?: boolean; saved?: boolean }) {
    const data = record(payload);
    const tool = nonempty(options.diagnosis ? data?.action : data?.tool);
    const callId = options.diagnosis ? undefined : nonempty(data?.call_id);
    const number = options.diagnosis ? undefined : data?.number;
    const callKey = callId ? `call:${callId}` : undefined;
    const numberKey = typeof number === 'number' && Number.isSafeInteger(number) && number > 0 ? `number:${number}` : undefined;
    const previousByNumber = numberKey ? toolRows.get(numberKey) : undefined;
    const previousCallId = previousByNumber === undefined ? undefined : nonempty(record(rows[previousByNumber].payload)?.call_id);
    const compatibleNumber = !callId || !previousCallId || callId === previousCallId ? previousByNumber : undefined;
    const previousIndex = (callKey ? toolRows.get(callKey) : undefined) ?? compatibleNumber;
    const previous = previousIndex === undefined ? undefined : rows[previousIndex];
    const status = options.started ? active ? tr("运行中") : tr("未记录结果") : toolStatus(data);

    // Keep a completed event's actual timestamp and data when the same step is also saved in the result.
    if (options.saved && previous && record(record(previous.payload)?.result)) return;
    const row = {
      key: previous?.key ?? key,
      label: tool ?? options.label,
      time: previous?.time || options.time,
      status,
      duration: duration(data),
      payload,
    };
    const index = previousIndex ?? rows.length;
    rows[index] = row;
    if (callKey) toolRows.set(callKey, index);
    if (numberKey) toolRows.set(numberKey, index);
  }

  for (const event of [...events].sort((left, right) => left.seq - right.seq)) {
    if (!Number.isSafeInteger(event.seq) || event.seq < 1 || seen.has(event.seq)) continue;
    seen.add(event.seq);
    const key = `event:${event.seq}`;
    const label = nonempty(event.message) ?? nonempty(event.phase);
    if (!label) continue;
    if (event.phase === 'tool_started' || event.phase === 'tool_completed' || event.phase === 'tool') {
      appendTool(key, event.data, { label, time: event.created_at, started: event.phase === 'tool_started', diagnosis: event.phase === 'tool' });
      continue;
    }
    // The durable result already appears in the final section; keep its event label in the history.
    rows.push({ key, label, time: event.created_at, payload: event.phase === 'agent_result' ? undefined : event.data });
  }

  const saved = record(result)?.steps;
  if (Array.isArray(saved)) saved.forEach((payload, index) => {
    const label = nonempty(record(payload)?.tool);
    if (label) appendTool(`saved:${index}`, payload, { label, saved: true });
  });
  return rows;
}
