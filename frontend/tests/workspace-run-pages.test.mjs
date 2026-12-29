import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSource } from './load-source.mjs';
import { QueryClient, QueryObserver } from '@tanstack/react-query';

const queries = await loadSource('../src/features/chat/workspace-run-query.ts');
const task = (id, status = 'completed') => ({ id, workspace_id: 'ws', kind: 'agent', status, project: { path: '/project' } });
const rows = Array.from({ length: 105 }, (_, i) => task('run-' + (105 - i)));
const counts = { 'run-1': { '/project': 3 }, 'run-90': { '/project': 1 } };
const mock = invoke => { globalThis.window = { __TAURI_INTERNALS__: { invoke } }; };

test('IPC requests explicit limits and joins scoped pending summaries to every page', async () => {
  const calls = [];
  mock(async (command, payload) => {
    calls.push({ command, ...payload });
    if (payload.cursor) return { runs: rows.slice(100), pending_approvals: { 'run-1': counts['run-1'] } };
    return {
      runs: rows.slice(0, 100), next_cursor: 'run-6', pending_approvals: { 'run-90': counts['run-90'] },
      activity: { runs: [task('run-90'), task('run-2', 'waiting_approval'), task('run-1')], pending_approvals: counts },
    };
  });
  const options = queries.workspaceRunQuery('ws');
  const page = await options.queryFn();
  assert.equal(calls[0].command, 'list_workspace_runs');
  assert.equal(calls[0].tasksOnly, true);
  assert.equal(calls[0].limit, 100);
  assert.equal(calls[0].summary, true);
  assert.equal(page.nextCursor, 'run-6');
  assert.deepEqual(page.runs[15].pendingByPath, counts['run-90']);
  assert.equal(page.activity.length, 3);
  assert.equal(page.approvalsComplete, true);
  assert.equal(options.select(page).length, 102, 'shared consumers still receive a deduplicated array');
  const tail = await queries.readTaskPage('ws', page.nextCursor);
  assert.equal(calls[1].cursor, 'run-6');
  assert.equal(calls[1].summary, false, 'older pages never reload the work queue');
  const combined = queries.appendTaskPage(page, tail);
  assert.deepEqual(combined.runs.map(run => run.id), rows.map(run => run.id));
  assert.deepEqual(combined.runs.at(-1).pendingByPath, counts['run-1']);
  assert.equal(combined.nextCursor, undefined);
  const updated = queries.refreshTaskPage({
    ...page, runs: [task('new'), ...page.runs.slice(0, 99)], nextCursor: 'run-7',
    activity: [task('run-2', 'running')],
  }, combined);
  assert.equal(updated.nextCursor, undefined);
  assert.deepEqual(updated.runs.map(run => run.id), ['new', ...rows.map(run => run.id)]);
  assert.equal(updated.runs.at(-2).status, 'running');
  assert.deepEqual(updated.runs.at(-1).pendingByPath, {});
  assert.notDeepEqual(options.queryKey, queries.workspaceRunQuery('foreign').queryKey);
});

test('empty, malformed or foreign pages never become another workspace’s history', async () => {
  for (const response of [
    { runs: null }, { runs: [{ ...task('x'), workspace_id: 'other' }] },
    { runs: [], activity: { runs: [{ ...task('x'), workspace_id: 'other' }] } },
    { runs: [task('a')], next_cursor: 'a&limit=0' }, { runs: [task('cursor')], next_cursor: 'cursor' },
    { runs: [task('a')], next_cursor: 'foreign' },
  ]) {
    mock(async () => response);
    await assert.rejects(queries.readTaskPage('ws', 'cursor'));
  }
  mock(async () => ({ runs: [task('chat'), task('chat'), { ...task('ignore'), kind: 'chat' }] }));
  const old = await queries.readTaskPage('ws');
  assert.deepEqual(old.runs.map(run => run.id), ['chat']);
  assert.equal(old.runs[0].pendingByPath, undefined, 'preserve action-list fallback for old backends');
  assert.equal(old.approvalsComplete, false);
});

test('two simultaneous stops share one IPC request and a failed stop can be retried', async () => {
  const { api } = await loadSource('../src/lib/api.ts');
  const first = Promise.withResolvers();
  const calls = [];
  mock(async (command, { id }) => {
    calls.push([command, id]);
    return calls.length === 1 ? first.promise : task(id, 'cancelled');
  });
  const a = api.cancelWorkspaceRun('run-1'), b = api.cancelWorkspaceRun('run-1');
  first.reject(new Error('temporary'));
  await Promise.all([assert.rejects(a, /temporary/), assert.rejects(b, /temporary/)]);
  assert.deepEqual(calls, [['cancel_workspace_run', 'run-1']]);
  assert.equal((await api.cancelWorkspaceRun('run-1')).status, 'cancelled');
  assert.equal(calls.length, 2);
});

test('concurrent task views share one in-flight read and unmounting drops late event pages without cancelling work', async () => {
  const { runRecordQuery } = await loadSource('../src/hooks/useRunRecord.ts');
  const cache = new QueryClient();
  const options = runRecordQuery(cache, 'ws', 'run-1', true);
  const first = Promise.withResolvers(), late = Promise.withResolvers(), ready = Promise.withResolvers();
  const cursors = [], reads = [];
  mock(async (command, args) => {
    if (command === 'get_workspace_run') {
      reads.push(args.id);
      return reads.length === 1 ? first.promise : late.promise;
    }
    assert.equal(command, 'get_run_events');
    cursors.push(args.after);
    return { events: [{ seq: 303, run_id: 'run-1' }] };
  });
  const card = new QueryObserver(cache, options), detail = new QueryObserver(cache, options);
  const unmountCard = card.subscribe(() => {});
  const unmountDetail = detail.subscribe(result => { if (result.isSuccess) ready.resolve(result.data); });
  assert.deepEqual(reads, ['run-1']);
  unmountCard();
  first.resolve(task('run-1', 'running'));
  assert.equal((await ready.promise).cursor, 303);
  assert.deepEqual(cursors, [0]);
  const second = detail.refetch();
  unmountDetail();
  late.resolve(task('run-1'));
  await second;
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(reads, ['run-1', 'run-1']);
  assert.deepEqual(cursors, [0], 'detached view must never fetch subsequent pages');
  assert.equal(cache.getQueryData(options.queryKey).run.status, 'running');
  assert.equal(cache.getQueryData(runRecordQuery(cache, 'other', 'run-1', true).queryKey), undefined);
  await cache.fetchQuery({ ...options, staleTime: 0 });
  assert.deepEqual(cursors, [0, 303]);
  const snapshot = cache.getQueryData(options.queryKey);
  assert.equal(snapshot.run.status, 'completed');
  assert.equal(snapshot.events.length, 1, 'the same boundary event appears only once when reconnecting');
  cache.clear();
});
