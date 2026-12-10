import assert from 'node:assert/strict';
import test from 'node:test';
import { loadSource } from './load-source.mjs';

const { runTimelineSteps } = await loadSource('../src/components/workbench/run-timeline-steps.ts');
const event = (seq, phase, message, data) => ({ seq, run_id: 'run-a', phase, message, data, created_at: `2026-12-10T10:00:0${seq}Z` });

test('tool starts and results share a chronological row without dropping real metadata', () => {
  const first = { number: 1, call_id: 'call-a', tool: 'project_read_file' };
  const finished = { ...first, arguments: { path: 'main.go' }, result: { success: true, output: 'package main' }, duration_ms: 42 };
  const rows = runTimelineSteps([
    event(4, 'tool_completed', '工具完成', finished),
    event(1, 'planning', '保存的任务阶段'),
    event(2, 'tool_started', '启动工具', first),
    event(3, 'agent_model', '分析项目'),
    event(4, 'tool_completed', '重复事件', finished),
  ], { steps: [finished] }, false);
  assert.deepEqual(rows.map(row => row.label), ['保存的任务阶段', 'project_read_file', '分析项目']);
  assert.equal(rows[1].key, 'event:2');
  assert.equal(rows[1].time, '2026-12-10T10:00:02Z');
  assert.equal(rows[1].status, '已完成');
  assert.equal(rows[1].duration, 42);
  assert.deepEqual(rows[1].payload, finished);
});

test('older persisted steps recover details without inventing completion, time or duration', () => {
  const pending = { number: 1, tool: 'project_search' };
  const recovered = { ...pending, call_id: 'saved-a', result: { success: false, error: '未找到文件' } };
  const missing = { number: 2, call_id: 'call-b', tool: 'read' };
  const savedOnly = { number: 3, call_id: 'saved-c', tool: 'validate', result: { success: true }, duration_ms: 0 };
  const rows = runTimelineSteps([event(1, 'tool_started', '启动搜索', pending), event(2, 'tool_started', '启动读取', missing)], { steps: [recovered, savedOnly] }, false);
  assert.deepEqual(rows.map(row => row.status), ['失败', '未记录结果', '已完成']);
  assert.deepEqual(rows[0].payload, recovered);
  assert.equal(rows[1].duration, undefined);
  assert.equal(rows[2].duration, 0);
  assert.equal(rows[2].time, undefined);
  assert.equal(runTimelineSteps([event(2, 'tool_started', '启动读取', missing)], null, true)[0].status, '运行中');
});

test('diagnostic calls use the saved action payload and do not gain synthetic identifiers', () => {
  const payload = { action: 'service_status', args: { name: 'Spooler' }, result: { success: true, output: 'RUNNING' } };
  const rows = runTimelineSteps([event(2, 'tool', '第一步', payload), event(3, 'tool', '第二步', { ...payload, result: undefined })], { steps: 2 }, false);
  assert.deepEqual(rows.map(row => row.key), ['event:2', 'event:3']);
  assert.deepEqual(rows.map(row => row.status), ['已完成', '已记录']);
  assert.deepEqual(rows[0].payload, payload);
});
