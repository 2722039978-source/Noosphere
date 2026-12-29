import assert from 'node:assert/strict';
import test from 'node:test';
import { loadSource } from './load-source.mjs';

const { suggestMode, initialTeam, updateMode, buildPlan, destinationName, localDestination } = await loadSource('../src/features/chat/collaboration/plan.ts');
const { writePreset, readPresets } = await loadSource('../src/features/chat/collaboration/presets.ts');
const { recipientScope, shareableMessages, collaborationHistory } = await loadSource('../src/features/chat/collaboration/history.ts');
const { writingSource, versions, commitWriting, rewriteText, validWritingHistory, writingDiff } = await loadSource('../src/features/chat/collaboration/writing.ts');
const { chatModelChoices } = await loadSource('../src/features/gateway/local-model-match.ts');

const capability = allowed => ({ available: allowed, supported: allowed, reason: 'fixture', code: 'CAPABILITY', verification: 'not_checked' });
const model = (id, local, tools = false) => ({ id, name: '同名连接', model_name: 'same', enabled: true,
  base_url: local ? 'http://127.0.0.1:8001/v1' : 'https://invalid.example/prefix/v1', provider: 'openai_compatible',
  capabilities: { schema_version: 1, source: 'gateway-adapter-policy-v1', fingerprint: 'fp:' + id, local_endpoint: local, chat: capability(true), agent_tools: capability(tools) },
});
const lead = model('primary', true), helper = model('实验 / 2 ? %25#', true, true), cloud = model('cloud', false);
const models = [lead, helper, cloud];
const scope = { models, controller: lead, text: '阅读文档，说明版本冲突', files: [], sources: [], workspaceId: 'a', ocr: false };
const draft = () => initialTeam(models, lead);

test('the chat picker preserves distinct configured IDs on one endpoint across A → B → A', () => {
  for (const selected of [lead, helper, lead]) {
    const choices = chatModelChoices([...models, { ...cloud, id: 'same-cloud' }], [], selected.id);
    assert.equal(choices.length, 4);
    assert.equal(new Set(choices.map(item => item.key)).size, 4);
    assert.equal(new Set(choices.map(item => item.name)).size, 4);
    assert.equal(choices.find(item => item.config.id === selected.id).config, selected);
  }
});

test('managed engine aliases stay one weight in the picker and use the preferred binding', () => {
  const alias = { ...lead, id: 'alias', base_url: 'http://localhost:8001/v1/' };
  const managed = { id: 'bonsai', provider: lead.provider, base_url: lead.base_url, models: [{ id: lead.model_name, name: lead.name }] };
  for (const current of [lead, alias, lead]) {
    const choices = chatModelChoices([lead, alias], [managed], current.id);
    assert.equal(choices.length, 1);
    assert.equal(choices[0].name, current.name);
    assert.equal(choices[0].config.id, current.id);
  }
});

test('automatic mode never enables writing to a project, even for a clear command', () => {
  assert.equal(suggestMode('你好', false).simple, true);
  assert.equal(suggestMode('请续写三段', false).mode, 'writing');
  const request = buildPlan({ ...scope, text: '修复 Go 项目并运行测试' }, draft());
  assert.equal(request.mode, 'research');
  assert.equal(request.suggestion.code, true);
  assert.equal(request.authorization.authorized_binding_id, '');
  assert.deepEqual(request.authorization.collaboration.roles.map(r => r.model_id), [lead.id, helper.id]);
  assert.deepEqual(request.authorization.collaboration.roles.map(r => r.expected_fingerprint), ['fp:' + lead.id, 'fp:' + helper.id]);
  assert.notEqual(destinationName(lead), destinationName(helper));
});

test('only the coding executor needs tools, and stale or missing project grants are blocked', () => {
  const team = updateMode(draft(), 'code', models);
  const project = { ...scope, projectBinding: 'binding' };
  assert.equal(buildPlan(scope, team).authorization, undefined);
  assert.equal(buildPlan(project, team).authorization, undefined);
  assert.equal(buildPlan({ ...project, grant: { authorized_binding_id: 'other' } }, team).authorization, undefined);
  const grant = { mode: 'review', engine_version: 2, authorized_binding_id: 'binding' };
  const ok = buildPlan({ ...project, grant }, team);
  assert.equal(ok.authorization.mode, 'review');
  assert.equal(ok.authorization.authorized_binding_id, 'binding');
  assert.deepEqual(ok.roles.map(r => r.materials), [['draft'], ['draft']]);
  const unsupported = { ...helper, capabilities: undefined };
  assert.match(buildPlan({ ...project, grant, models: [lead, unsupported] }, team).blocker, /工具/);
  assert.equal(buildPlan({ ...project, grant, controller: helper }, team).authorization, undefined);
});

test('same connection and cloud transfers require independent, version-sensitive approval', () => {
  const single = initialTeam([lead], lead);
  assert.equal(buildPlan(scope, single).authorization, undefined);
  const ok = buildPlan(scope, { ...single, allowSameModel: true });
  assert.equal(ok.authorization.collaboration.same_model, true);
  const remote = { ...draft(), roles: [{ modelId: lead.id }, { modelId: cloud.id }] };
  assert.equal(buildPlan(scope, remote).authorization, undefined);
  const team = { ...remote, localOnly: false };
  const first = buildPlan(scope, team);
  assert.equal(first.authorization, undefined);
  const approved = { ...team, consent: first.consentKey };
  assert.equal(buildPlan(scope, approved).roles[1].allow_remote, true);
  for (const change of [
    { workspaceId: 'b' }, { projectBinding: 'new' }, { indexId: 'v2' },
    { files: [{ id: 'file', source_hash: 'hash', name: '材料.txt' }] },
    { sources: [{ file: 'main.ts', start_line: 8, end_line: 10 }] },
    { models: [lead, { ...cloud, capabilities: { ...cloud.capabilities, fingerprint: 'changed' } }] },
    { models: [lead, { ...cloud, base_url: 'https://renamed.example/v1' }] },
  ]) assert.equal(buildPlan({ ...scope, ...change }, approved).authorization, undefined);
  assert.equal(localDestination({ ...cloud, base_url: 'http://127.0.0.1:11434' }), false);
});

test('derived sources propagate to editors, project extras are opt-in and original images require vision', () => {
  const vision = { ...helper, protocol_options: { vision: true } };
  const input = { ...scope, models: [lead, vision], files: [{ name: '图.png' }, { name: '资料.md' }],
    sources: [{ file: 'src.ts' }], projectBinding: 'binding', indexId: 'index', history: 'prior' };
  const team = { ...draft(), mode: 'writing', allowSameModel: true,
    roles: [{ modelId: lead.id }, { modelId: helper.id, omit: ['sources'] }, { modelId: lead.id, omit: ['attachments', 'images', 'sources'] }] };
  const plan = buildPlan(input, team);
  assert.ok(plan.authorization);
  assert.deepEqual(plan.roles[0].materials, ['attachments', 'images', 'sources']);
  assert.deepEqual(plan.roles[1].materials, ['attachments', 'images']);
  assert.deepEqual(plan.roles[2].materials, ['attachments', 'images']);
  assert.equal(plan.authorization.collaboration.history, undefined);
  const wider = buildPlan(input, { ...team, extras: ['memory', 'history', 'index'] });
  assert.equal(wider.authorization.collaboration.history, 'prior');
  assert.ok(wider.roles.every(r => r.materials.includes('memory')));
  assert.match(buildPlan({ ...input, models }, team).blocker, /视觉/);
  assert.equal(buildPlan({ ...input, ocr: true }, team).authorization, undefined);
});

test('preset aliases are workspace scoped, reject malformed profiles and never carry grants or raw evidence', () => {
  const values = new Map();
  const storage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) };
  writePreset('alpha', '两人', { ...draft(), extras: ['history'], allowSameModel: true, consent: 'PRIVATE', history: 'RAW' }, storage);
  assert.deepEqual(readPresets('beta', storage), []);
  const [preset] = readPresets('alpha', storage);
  assert.deepEqual(preset.team.roles.map(r => r.modelId), [lead.id, helper.id]);
  assert.doesNotMatch(JSON.stringify(preset), /consent|extras|allowSameModel|PRIVATE|RAW/);
  assert.throws(() => writePreset('alpha', '空', { ...draft(), roles: [] }, storage));
  writePreset('alpha', '两人', undefined, storage);
  assert.deepEqual(readPresets('alpha', storage), []);
});

test('normal follow-ups and selected prior turns cannot export local-only tasks or reasoning', () => {
  const target = recipientScope(lead);
  const pair = [{ role: 'user', content: '需求' }, { role: 'assistant', content: '本机结果', reasoningContent: 'private' }]
    .map(m => ({ ...m, sourceProjectPath: 'project', shareScope: target }));
  assert.equal(shareableMessages(pair, recipientScope(helper), 'project').length, 0);
  assert.equal(shareableMessages(pair, { ...target, fingerprint: 'changed' }, 'project').length, 0);
  assert.equal(shareableMessages(pair, target, 'other').length, 0);
  assert.equal(shareableMessages(pair, target, 'project').length, 2);
  assert.equal(collaborationHistory(pair, lead, 'project', false), '');
  assert.equal(collaborationHistory(pair, lead, 'project', true), 'user: 需求\nassistant: 本机结果');
  assert.equal(collaborationHistory([...pair, { ...pair[0], content: '文'.repeat(20000) }, pair[1]], lead, 'project', true), '');
});

test('writing changes are immutable, version bound, reversible and survive serialization', () => {
  const original = '姐姐在午后到达。\n走进书房。\n傍晚离开。';
  const revised = original.replace('走进书房', '推门走进书房');
  const source = writingSource({ status: 'completed', result: { answer: revised }, collaboration: {
    mode: 'writing', steps: [{ id: 'draft', content: original, status: 'completed' }, { id: 'final', status: 'completed', version: 'r1' }],
  } });
  assert.equal(versions(source).current.text, original);
  const adopted = commitWriting(source, undefined, 'draft', 'adopt', revised);
  assert.equal(adopted.entries[0].ref, 'final');
  const current = versions(source, adopted).current;
  const selected = { source: 'r1', current: current.id, runId: 'task', start: revised.indexOf('推门'), end: revised.indexOf('书房') };
  const replacement = rewriteText(source, adopted, selected, '走入');
  assert.equal(replacement, '姐姐在午后到达。\n走入书房。\n傍晚离开。');
  const hand = commitWriting(source, { ...adopted, pending: '手改' }, current.id, 'manual', '手改');
  assert.throws(() => commitWriting(source, hand, current.id, 'adopt', revised), /重新对比/);
  assert.throws(() => rewriteText(source, hand, selected, '旧建议'), /原文已变化/);
  assert.throws(() => rewriteText(source, { ...adopted, pending: '手改' }, selected, '旧建议'), /原文已变化/);
  const restored = commitWriting(source, hand, versions(source, hand).current.id, 'restore', original);
  const view = versions(source, JSON.parse(JSON.stringify(restored)));
  assert.equal(view.current.text, original);
  assert.equal(view.previous.text, '手改');
  assert.equal(adopted.entries.length, 1);
  assert.equal(validWritingHistory({ source: 'x', entries: [{ id: 'cycle', ref: 'cycle', kind: 'manual', at: 1 }] }), false);
  assert.deepEqual(writingDiff(original, revised).map(block => block.kind), ['same', 'remove', 'add', 'same']);
  assert.equal(writingDiff('x\n'.repeat(600), 'y\n'.repeat(600)).length, 2);
});
