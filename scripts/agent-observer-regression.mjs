import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { readRunSnapshot } from '../frontend/src/lib/run-observation.ts';
import { createAgentTransport } from '../frontend/src/features/chat/agent-transport.ts';
import { waitForWorkspaceRun } from '../frontend/src/lib/task-client.ts';
import { createStreamRunner } from '../frontend/src/features/chat/stream-runner.ts';

const run = { id: 'run-1', workspace_id: 'ws', engine_version: 2, status: 'completed' };

test('cursor pagination drains a terminal run and tolerates duplicates', async () => {
  const history = Array.from({ length: 203 }, (_, i) => ({ run_id: run.id, seq: i + 1 }));
  const source = { getWorkspaceRun: async () => run, getRunEvents: async (_id, cursor) =>
    ({ events: history.filter(e => e.seq >= Math.max(1, cursor)).slice(0, 200) }) };
  const first = await readRunSnapshot(source, 'ws', run.id);
  assert.equal(first.more, true);
  const final = await readRunSnapshot(source, 'ws', run.id, first);
  assert.equal(final.more, false);
  assert.deepEqual(final.events, history);
  await assert.rejects(readRunSnapshot(source, 'wrong', run.id), /工作区/);
});

test('a v2 task detaches after durable registration and never cancels on observer disconnect', async () => {
  const updates = [], events = [];
  const client = { submit: async () => run, get: assert.fail, events: assert.fail, cancel: assert.fail };
  const transport = createAgentTransport(client, { cancelError: assert.fail });
  await transport.start('request', 'ws', 'session', 'model', 'goal', event => events.push(event), patch => updates.push(patch));
  await wait(10);
  assert.equal(updates[0].agentEngine, 2);
  assert.equal(updates[0].agentRunId, run.id);
  assert.equal(events[0].done, true);
  assert.equal(transport.has('request'), false);
});

test('explicit stop during v2 registration cancels the matching run once', async () => {
  const cancelled = [], received = [];
  const client = { submit: async () => run, get: assert.fail, events: assert.fail, cancel: id => cancelled.push(id) };
  const transport = createAgentTransport(client, { cancelError: assert.fail });
  await transport.start('request', 'ws', 'session', 'model', 'goal', event => received.push(event));
  await transport.cancel('request');
  await wait(10);
  assert.deepEqual(cancelled, [run.id]);
  assert.deepEqual(received, []);
});

test('registration does not claim the worker has completed', async () => {
  const events = [];
  const client = { submit: async () => ({ ...run, status: 'queued' }), get: assert.fail, events: assert.fail, cancel: assert.fail };
  const transport = createAgentTransport(client, { cancelError: assert.fail });
  await transport.start('req', 'ws', 'session', 'model', 'goal', event => events.push(event));
  await wait(10);
  assert.deepEqual(events, [{ request_id: 'req', done: true, registered: true }]);
});

test('a stop before ACK and a simultaneous second click issue one cancellation and suppress late answers', async () => {
  const ack = Promise.withResolvers();
  const cancelled = [], received = [];
  const client = { submit: () => ack.promise, get: assert.fail, events: assert.fail, cancel: async id => { cancelled.push(id); } };
  const transport = createAgentTransport(client, { cancelError: assert.fail });
  const start = transport.start('slow', 'ws', 'session', 'model', 'goal', event => received.push(event));
  const requests = [start, transport.cancel('slow'), transport.cancel('slow')];
  ack.resolve(run);
  await Promise.all(requests);
  await wait(10);
  assert.deepEqual(cancelled, [run.id]);
  assert.deepEqual(received, []);
  assert.equal(transport.has('slow'), false);
});

test('a terminal legacy task drains 405 events across sparse sequence numbers without borrowing another run', async () => {
  const history = Array.from({ length: 405 }, (_, i) => ({ run_id: run.id, seq: 2 * i + 2, message: String(i) }));
  const cursors = [], received = [];
  const legacy = { ...run, engine_version: 1, result: { answer: '真实结果' } };
  const transport = createAgentTransport({
    submit: async () => legacy, get: async () => legacy, cancel: assert.fail,
    events: async (_id, after) => {
      cursors.push(after);
      return { events: history.filter(event => event.seq >= after).slice(0, 200) };
    },
  }, { cancelError: assert.fail }, 1);
  await transport.start('reader', 'ws', 'session', 'model', 'goal', event => received.push(event));
  await wait(30);
  assert.deepEqual(cursors, [0, 400, 798]);
  assert.equal(received.length, 1);
  assert.equal(received[0].content, '真实结果');
  const source = { getWorkspaceRun: async () => legacy, getRunEvents: async () =>
    ({ events: [history[4], history[1], history[4], history[3]] }) };
  const snapshot = await readRunSnapshot(source, 'ws', run.id);
  assert.deepEqual(snapshot.events, [history[1], history[3], history[4]]);
  await assert.rejects(readRunSnapshot({ ...source, getRunEvents: async () => ({
    events: [{ ...history[0], run_id: 'another' }],
  }) }, 'ws', run.id), /事件/);
});

test('temporary and persistent observation failures never cancel durable work, retries stop at the limit', { timeout: 5000 }, async () => {
  for (const failures of [1, Infinity]) {
    const received = [], cancelled = [];
    const finished = Promise.withResolvers();
    const legacy = { ...run, engine_version: 1, result: { answer: 'delivered' } };
    let reads = 0;
    const transport = createAgentTransport({
      submit: async () => legacy,
      get: async () => {
        if (++reads <= failures) throw new Error('connection reset');
        return legacy;
      },
      events: async () => ({ events: [] }),
      cancel: async id => { cancelled.push(id); },
    }, { cancelError: assert.fail }, 1);
    await transport.start('observe', 'ws', 'session', 'model', 'goal', event => { received.push(event); finished.resolve(); });
    await finished.promise;
    assert.deepEqual(cancelled, []);
    assert.equal(transport.has('observe'), false);
    assert.equal(reads, failures === 1 ? 2 : 3);
    assert.equal(received.length, 1);
    if (failures === 1) assert.equal(received[0].content, 'delivered');
    else assert.match(received[0].error, /观察已断开/);
  }
});

test('a late legacy read cannot publish after explicit cancellation', async () => {
  const delayed = Promise.withResolvers();
  const cancelled = [], received = [], reads = [];
  const legacy = { ...run, engine_version: 1, result: { answer: 'stale' } };
  const transport = createAgentTransport({
    submit: async () => legacy,
    get: () => { reads.push(run.id); return delayed.promise; },
    events: async () => ({ events: [] }),
    cancel: async id => { cancelled.push(id); },
  }, { cancelError: assert.fail }, 1);
  await transport.start('late', 'ws', 'session', 'model', 'goal', event => received.push(event));
  await wait(10);
  await transport.cancel('late');
  delayed.resolve(legacy);
  await wait(10);
  assert.deepEqual(reads, [run.id]);
  assert.deepEqual(cancelled, [run.id]);
  assert.deepEqual(received, []);
});

test('shared task waiter recovers once, bounds retries and keeps native IPC error details', async () => {
  let reads = 0;
  const latest = await waitForWorkspaceRun(run.id, async () => {
    if (++reads === 1) throw { message: 'temporary' };
    return run;
  }, { intervalMs: 1 });
  assert.equal(latest, run);
  assert.equal(reads, 2);
  reads = 0;
  await assert.rejects(waitForWorkspaceRun(run.id, async () => {
    reads++;
    throw { message: '后台服务不可用' };
  }, { intervalMs: 1 }), /观察已断开.*后台服务不可用/);
  assert.equal(reads, 3);
  await assert.rejects(waitForWorkspaceRun(run.id, async () => ({ ...run, id: 'other' })), /任务与当前记录不匹配/);
});

test('closing during preparation waits for durable registration without awaiting delivery or issuing a stop', async () => {
  const preparation = Promise.withResolvers(), ack = Promise.withResolvers();
  const order = [];
  const runner = createStreamRunner({
    start: async (_input, _messages, receive) => {
      order.push('submit');
      await ack.promise;
      order.push('ack');
      receive({ done: true, registered: true });
    },
    active() {}, finish: (_run, status) => order.push(status),
    append: assert.fail, cancel: assert.fail, cancelError: assert.fail,
  });
  runner.start({ requestId: 'req', sessionId: 's', messageId: 'm', modelId: 'model',
    agentMode: true, authorization: { engine_version: 2 }, begin() {}, prepare: () => preparation.promise });
  const closing = runner.waitForRegistration().then(() => order.push('close'));
  await wait(0);
  assert.deepEqual(order, []);
  preparation.resolve([{ role: 'user', content: 'goal' }]);
  await wait(0);
  assert.deepEqual(order, ['submit']);
  ack.resolve();
  await closing;
  assert.deepEqual(order, ['submit', 'ack', 'registered', 'close']);
  assert.equal(runner.active, null);
});
