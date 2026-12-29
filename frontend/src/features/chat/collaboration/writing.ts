import { tr, localizeLabels } from '../../../lib/language.ts';
import type { WorkspaceRun } from '@/lib/api';

export interface WritingChange {
  id: string;
  at: number;
  kind: 'adopt' | 'manual' | 'restore' | 'rewrite';
  text?: string;
  ref?: string;
  fromRun?: string;
}

export interface WritingHistory {
  source: string;
  entries: WritingChange[];
  pending?: string;
}

/** This is a client-created selection. Model output can never specify the target or range. */
export interface RewriteTarget {
  runId: string;
  source: string;
  current: string;
  start: number;
  end: number;
}

export interface Version {
  id: string;
  title: string;
  text: string;
}
export interface WritingSource {
  source: string;
  original: string;
  revised: string;
}

const normalize = (text: string) => text.replace(/\r\n?/g, '\n');
export function writingSource(run: WorkspaceRun): WritingSource | undefined {
  const record = run.collaboration;
  if (record?.mode !== 'writing' || run.status !== 'completed') return;
  const steps = [...(record.steps || [])].reverse().filter(step => step.status === 'completed');
  const draft = steps.find(step => step.id === 'draft');
  const final = steps.find(step => step.id === 'final');
  const answer = (run.result as { answer?: unknown } | null)?.answer;
  if (!draft?.content || typeof answer !== 'string' || !answer.trim()) return;
  return { source: final?.version || String(record.revision), original: normalize(draft.content), revised: normalize(answer) };
}

export function validRewrite(value: RewriteTarget) {
  return value && typeof value.runId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value.runId) &&
    typeof value.source === 'string' && typeof value.current === 'string' &&
    Number.isSafeInteger(value.start) && value.start >= 0 && Number.isSafeInteger(value.end) && value.end > value.start;
}

const kindName = localizeLabels({ adopt: '采用修订稿', restore: '恢复', manual: '手动修改', rewrite: '采用选段重写' });
export function validWritingHistory(value: WritingHistory) {
  if (!value || typeof value.source !== 'string' || !value.source || !Array.isArray(value.entries) ||
    (value.pending !== undefined && typeof value.pending !== 'string')) return false;
  const seen = new Set(['draft', 'final']);
  for (const entry of value.entries) {
    if (!entry || typeof entry.id !== 'string' || !entry.id || seen.has(entry.id) || !Number.isFinite(entry.at) ||
      !Object.keys(kindName).includes(entry.kind) || entry.fromRun !== undefined && typeof entry.fromRun !== 'string' ||
      (typeof entry.text === 'string' ? entry.ref !== undefined : !entry.ref || !seen.has(entry.ref))) return false;
    seen.add(entry.id);
  }
  return true;
}

export function versions(source: WritingSource, log?: WritingHistory) {
  if (log && (source.source !== log.source || !validWritingHistory(log))) throw new Error(tr("来源版本已变化，请核对原稿。手改记录已保留。"));
  const all = new Map<string, Version>([
    ['draft', { id: 'draft', title: tr("原稿"), text: source.original }],
    ['final', { id: 'final', title: tr("修订稿"), text: source.revised }],
  ]);
  const edits = [all.get('draft')!];
  for (const entry of log?.entries ?? []) {
    const item = {
      id: entry.id, title: 'v' + edits.length + ' · ' + kindName[entry.kind],
      text: entry.ref ? all.get(entry.ref)!.text : entry.text!,
    };
    all.set(item.id, item);
    edits.push(item);
  }
  return { all, edits, current: edits[edits.length - 1], previous: edits[edits.length - 2] };
}

export function commitWriting(source: WritingSource, log: WritingHistory | undefined, expected: string,
  kind: WritingChange['kind'], text: string, fromRun?: string) {
  const { all, current } = versions(source, log);
  if (current.id !== expected || log?.pending !== undefined && (kind !== 'manual' || text !== log.pending)) {
    throw new Error(tr("原文已修改，请保存手改并重新对比。"));
  }
  if (!text.trim()) throw new Error(tr("正文不能为空。"));
  const existing = [...all.values()].find(snapshot => snapshot.text === text);
  const entry: WritingChange = { id: crypto.randomUUID(), at: Date.now(), kind, ...(existing ? { ref: existing.id } : { text }), ...(fromRun && { fromRun }) };
  return { source: source.source, entries: [...(log?.entries ?? []), entry] } satisfies WritingHistory;
}

export function rewriteText(source: WritingSource, log: WritingHistory | undefined, target: RewriteTarget, text: string) {
  const { current } = versions(source, log);
  if (!validRewrite(target) || target.source !== source.source || target.current !== current.id || target.end > current.text.length ||
    log?.pending !== undefined || !text.trim()) throw new Error(tr("原文已变化，旧建议不能直接应用。请在当前版本重新选择并对比。"));
  return current.text.slice(0, target.start) + text + current.text.slice(target.end);
}

interface DiffBlock { kind: 'same' | 'remove' | 'add'; text: string }
/** Line LCS. Bound memory for generated documents with pathological line counts. */
export function writingDiff(before: string, after: string): DiffBlock[] {
  if (before === after) return [{ kind: 'same', text: before }];
  const a = before.split('\n'), b = after.split('\n');
  if (a.length * b.length > 250000) return [{ kind: 'remove', text: before }, { kind: 'add', text: after }];
  const lcs = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const blocks: DiffBlock[] = [];
  function emit(kind: DiffBlock['kind'], text: string) {
    const last = blocks[blocks.length - 1];
    if (last?.kind === kind) last.text += '\n' + text;
    else blocks.push({ kind, text });
  }
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { emit('same', a[i++]); j++; }
    else if (j === b.length || i < a.length && lcs[i + 1][j] >= lcs[i][j + 1]) emit('remove', a[i++]);
    else emit('add', b[j++]);
  }
  return blocks;
}
