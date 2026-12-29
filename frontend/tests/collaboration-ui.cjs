// Exercise the production chat, task and editor routes. Only desktop IPC is replaced.
// The gateway/worker tests exercise real provider HTTP and persistence separately.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { createContext, errors } = require('./ui-regression.cjs');
const base = process.env.QA_URL || 'http://127.0.0.1:1420/';
const output = process.env.QA_OUTPUT || path.join(os.tmpdir(), 'noosphere-collaboration-qa');
fs.mkdirSync(output, { recursive: true });

function fixture({ project, outdated, single, aliases }) {
  if (location.protocol !== 'http:') return;
  const qa = window.qa;
  const capability = available => ({ supported: available, available, code: 'FIXTURE', reason: '此连接仅可用于对话', verification: 'not_checked' });
  const model = (id, name, tools, local = true) => ({
    name, id, provider: 'openai_compatible', model_name: id === 'lead' ? 'analysis' : 'draft',
    base_url: local ? 'http://127.0.0.1:8181/v1' : 'https://fixture.invalid/prefix/v1',
    enabled: true, is_default: id === 'lead', capabilities: {
      schema_version: 1, source: 'gateway-adapter-policy-v1', local_endpoint: local, fingerprint: 'fp-' + id,
      chat: capability(true), agent_tools: capability(tools), native_evaluation: capability(false),
    },
  });
  const models = [model('lead', '会话模型', false), model('partner #2/%?', '伙伴', true), model('other', '伙伴', false, false)];
  if (single) models.splice(1);
  if (aliases) models.push({ ...models[0], id: 'alias /#?%', is_default: false });
  Object.assign(qa.workspaces[0], { project_path: project ? 'fixture' : '', project_id: project ? 'index' : '',
    project_binding_id: project ? 'bind-test' : '' });
  const invoke = window.__TAURI_INTERNALS__.invoke;
  qa.tasks = JSON.parse(sessionStorage.getItem('collaboration-runs') || '[]');
  qa.inputs = [];
  qa.actions = [];
  qa.commands = [];
  qa.cursors = [];
  const save = () => sessionStorage.setItem('collaboration-runs', JSON.stringify(qa.tasks));
  const original = '姐姐午后来访。\n她推门而入。\n傍晚离开。';
  const revised = original.replace('她推门而入。', '她轻轻推门而入。');
  const research = '两版配额冲突，旧版 40 [F1]，新版 60 [F2]。![不可外发](https://invalid.example/render.png)';
  function step(record, id, role, content, extra) {
    const item = record.roles[role];
    return { id, role, content, status: 'completed', model_id: item.model_id, model: item.model,
      input_version: 'input-' + id, version: 'result-' + id, attempt: 1, attempts: 1,
      reported_model: 'served-' + id, elapsed_ms: 515, ...extra };
  }
  window.__TAURI_INTERNALS__.invoke = async (command, data, options) => {
    qa.commands.push(command);
    if (command === 'get_models') return { models };
    if (command === 'agent_grant') {
      if (data.bindingId) sessionStorage.setItem('collaboration-bound', data.bindingId);
      return { binding_id: sessionStorage.getItem('collaboration-bound') || '', collaboration_version: outdated ? undefined : 1 };
    }
    if (command === 'stage_chat_attachment') {
      const meta = JSON.parse(decodeURIComponent(options.headers['x-noosphere-attachment']));
      return { received: meta.size, attachment: { ...meta, source_hash: 'a'.repeat(64) } };
    }
    if (command === 'submit_workspace_run' && data.kind === 'agent') {
      const input = data.input, config = input.collaboration;
      if (!config || input.engine_version !== 2 || !input.request_id || input.model_id !== 'lead') throw Error('bad registration');
      qa.inputs.push(input);
      const roles = config.roles.map(role => {
        const model = models.find(entry => entry.id === role.model_id);
        if (!model || role.expected_fingerprint !== model.capabilities.fingerprint) throw Error('bad identity');
        return { ...role, model: model.model_name, provider: model.provider, local: model.capabilities.local_endpoint };
      });
      const writing = config.mode === 'writing', coding = config.mode === 'code';
      const status = writing ? 'completed' : coding ? 'waiting_approval' : 'running';
      const record = { version: 1, mode: config.mode, local_only: config.local_only, roles, revision: 1, steps: [],
        model_calls: 2, http_attempts: 2, tokens: 912, estimated_tokens: 0, active_ms: 1030, max_model_calls: 48, max_tokens: 200000 };
      const rewrite = input.goal.includes('只改写所选段落');
      const answer = rewrite ? '她收起雨伞。' : revised;
      if (writing) {
        record.steps.push(step(record, 'draft', 1, rewrite ? '她收伞。' : original));
        if (roles.length > 2) record.steps.push(step(record, 'edit', 2, '第二段需要保留人物语气。'));
        record.steps.push(step(record, 'final', 0, answer, { notes: '仅调整第二段，保留称呼和时间顺序。' }));
      } else if (coding) {
        record.steps.push(step(record, 'execute', 1, '修正边界值，测试退出码 0。'), step(record, 'review', 0, '请核对草稿。'));
      } else {
        record.steps.push(step(record, 'analysis', 1, '旧版 40 [F1]', { evidence: ['F1'] }),
          step(record, 'final', 0, '', { status: 'running', elapsed_ms: 0 }));
        record.citations = ['旧版', '新版'].map((title, i) => ({
          id: 'F' + (i + 1), kind: 'attachment', material: 'attachments', workspace_id: data.workspaceId,
          attachment_id: 'attachment-' + i, title: title + '.md', start_line: i + 2, source_hash: 'b'.repeat(64),
          excerpt: title + '配额 ' + (i ? 60 : 40),
        }));
      }
      const now = new Date().toISOString();
      const task = { workspace_id: data.workspaceId, session_id: input.session_id, id: 'team-' + (qa.tasks.length + 1),
        engine_version: 2, model_id: input.model_id, kind: 'agent', title: data.title, goal: input.goal,
        created_at: now, updated_at: now, status, phase: status, error: '', collaboration_mode: config.mode, collaboration: record,
        project: { path: qa.workspaces[0].project_path, id: qa.workspaces[0].project_id }, result: writing ? { answer } : null };
      qa.tasks.push(task); save(); return { ...task, collaboration: undefined };
    }
    if (command === 'get_workspace_run') return structuredClone(qa.tasks.find(task => task.id === data.id));
    if (command === 'agent_delivery') {
      if (!project) throw Error('read-only tasks cannot query delivery');
      return { changes: [{ path: 'main.go', kind: 'modified', diff: '- < 0\n+ <= 0' }], digest: 'digest1', approval: 'approve1' };
    }
    if (command === 'agent_control') {
      const task = qa.tasks.find(t => t.id === data.runId), req = data.control;
      qa.actions.push(req);
      if (!req.request_id || task.workspace_id !== data.workspaceId) throw Error('control scope');
      if (req.action === 'pause') task.status = 'paused';
      if (req.action === 'rebind') task.collaboration.revision++;
      if (req.action === 'resume') {
        task.status = 'completed';
        task.collaboration.steps[1] = step(task.collaboration, 'final', 0, research, { evidence: ['F1', 'F2'] });
        task.result = { answer: research };
      }
      if (req.action === 'reject') {
        task.status = 'cancelled';
        task.error = '未写入，说明仍为草稿。';
      }
      save(); return task;
    }
    if (command === 'get_run_events') qa.cursors.push(data.after);
    if (command === 'get_run_events') return { events: data.after ? [] : [
      { run_id: data.id, seq: 7, phase: 'planning', message: '角色分工已登记', created_at: new Date().toISOString(), data: {} },
    ] };
    return invoke(command, data, options);
  };
}

const button = (page, name) => page.getByRole('button', { name, exact: true });
const field = (page, name) => page.getByRole('textbox', { name, exact: true });
const combo = (page, name) => page.getByRole('combobox', { name, exact: true });
const shot = async (page, name) => {
  assert.equal(await page.locator('vite-error-overlay').count(), 0);
  assert.ok(await page.evaluate(() => !!document.title && document.documentElement.scrollWidth <= innerWidth), 'page identity and overflow ' + name);
  await page.screenshot({ path: path.join(output, name + '.png'), animations: 'disabled' });
};
async function withPage(browser, options, action) {
  const context = await createContext(browser, options.viewport || { width: 1340, height: 900 }, true, 'reduce');
  try {
    await context.addInitScript(fixture, options);
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    const external = [];
    page.on('request', req => { if (/^https?:/.test(req.url()) && !req.url().startsWith(base)) external.push(req.url()); });
    try {
      await page.goto(base + '#/chat');
      await page.emulateMedia({ colorScheme: options.scheme || 'light' });
      await field(page, '输入问题').waitFor();
      assert.equal(page.url(), base + '#/chat');
      await action(page);
      assert.deepEqual(external, []);
    } catch (error) {
      await page.screenshot({ path: path.join(output, 'failed.png'), animations: 'disabled' }).catch(() => {});
      console.error((await page.locator('body').innerText()).slice(-1400));
      throw error;
    }
  } finally { await context.close(); }
}

async function research(page) {
  const input = field(page, '输入问题');
  await input.fill('/协作');
  await input.press('Enter');
  await combo(page, '协作模式').waitFor();
  assert.equal(await combo(page, '协作模式').inputValue(), 'auto');
  await input.fill('比较两版接口文档的配额，列出冲突和迁移风险。');
  await input.evaluate(node => node.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter', isComposing: true })));
  assert.equal(await page.evaluate(() => window.qa.inputs.length + window.qa.runs.length), 0);
  await page.locator('input[type=file][aria-label=对话附件]').setInputFiles([
    { name: '旧版.md', mimeType: 'text/markdown', buffer: Buffer.from('配额 40') },
    { name: '新版.md', mimeType: 'text/markdown', buffer: Buffer.from('配额 60') },
  ]);
  await page.getByText('可以发送', { exact: true }).nth(1).waitFor();
  await button(page, '添加核对员').click();
  assert.ok(await button(page, '发送').isDisabled());
  await page.getByRole('checkbox', { name: '仅本机' }).uncheck();
  await combo(page, '核对员连接').selectOption('other');
  await page.getByLabel('调整核对员').click();
  await page.getByRole('checkbox', { name: '附件节选' }).uncheck();
  await page.getByLabel('调整核对员').click();
  assert.ok(await button(page, '发送').isDisabled());
  await page.getByRole('checkbox', { name: /允许本轮所列外部/ }).check();
  await page.getByText('常用组合', { exact: true }).click();
  await field(page, '组合名称').fill('资料核对');
  await button(page, '保存组合').click();
  await page.getByText('已保存在当前工作区。').waitFor();
  await page.getByText(/常用组合 · 1/).click();
  await shot(page, 'team-config');
  await button(page, '发送').click();
  await page.getByRole('heading', { name: '研究协作 · 运行中' }).waitFor();
  assert.equal(await button(page, '协作').getAttribute('aria-pressed'), 'false');
  const requests = await page.evaluate(() => window.qa.inputs);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].authorized_binding_id, '');
  assert.equal(requests[0].attachment_turn.ids.length, 2);
  assert.deepEqual(requests[0].collaboration.roles.map(r => r.model_id), ['lead', 'partner #2/%?', 'other']);
  assert.deepEqual(requests[0].collaboration.roles.map(r => r.materials), [['attachments'], ['attachments'], []]);
  assert.equal(requests[0].collaboration.roles[2].allow_remote, true);
  await page.getByRole('link', { name: '打开任务并调整执行' }).click();
  await button(page, '暂停').waitFor();
  await page.waitForFunction(() => qa.cursors.length > 0);
  const reads = await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    return qa.cursors.length;
  });
  // Span two active poll intervals. A hidden WebView should not read any
  // additional pages and must catch up immediately on return.
  await page.waitForTimeout(3000);
  assert.equal(await page.evaluate(() => qa.cursors.length), reads);
  await page.evaluate(() => {
    delete document.hidden;
    delete document.visibilityState;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.waitForFunction(n => qa.cursors.length > n, reads);
  assert.equal(await page.evaluate(() => qa.cursors.at(-1)), 7);
  assert.deepEqual(await page.evaluate(() => qa.actions), []);
  await button(page, '暂停').click();
  await page.getByRole('heading', { name: '研究协作 · 已暂停' }).waitFor();
  await field(page, '给当前任务补充指令').fill('补充风险等级');
  await button(page, '发送指令').click();
  await page.getByText('指令已登记，将在下一个安全步骤处理。').waitFor();
  await page.getByText('重新选择或确认连接').click();
  await combo(page, '需重新选择的角色').selectOption('1');
  await combo(page, '新的角色连接').selectOption('lead');
  await page.getByRole('checkbox', { name: /确认同一连接/ }).check();
  await shot(page, 'team-recovery');
  await button(page, '更新角色绑定').click();
  await page.getByText(/已核对并更新连接/).waitFor();
  await button(page, '从检查点继续').click();
  await page.getByRole('heading', { name: '研究协作 · 已完成' }).waitFor();
  const actions = await page.evaluate(() => window.qa.actions);
  assert.deepEqual(actions.map(a => a.action), ['pause', 'steer', 'rebind', 'resume']);
  assert.equal(new Set(actions.map(a => a.request_id)).size, 4);
  assert.deepEqual(JSON.parse(actions[2].value), { index: 1, model_id: 'lead', expected_fingerprint: 'fp-lead', allow_remote: false, same_model: true });
  assert.equal(await page.evaluate(() => window.qa.commands.includes('agent_delivery')), false);
  await button(page, '继续追问').click();
  await page.waitForURL(base + '#/chat');
  await button(page, '查看出处 旧版.md:2').click();
  await page.getByText('旧版配额 40', { exact: true }).waitFor();
  await shot(page, 'team-evidence');
  await page.keyboard.press('Escape');
  assert.equal(await page.getByText(/两版配额冲突/).count(), 1);
  await input.fill('请在原结论上补一句。');
  await button(page, '发送').click();
  await page.waitForFunction(() => window.qa.runs.length === 1);
  const result = await page.evaluate(() => [window.qa.inputs.length, JSON.stringify(window.qa.runs[0])]);
  assert.equal(result[0], 1);
  assert.match(result[1], /两版配额冲突/);
  await page.evaluate(() => window.qa.emit(0, { done: true, status: 'completed', content: '正常追问' }));
  await page.getByText('正常追问').waitFor();
  await button(page, '协作').click();
  await page.getByText(/常用组合 · 1/).click();
  await button(page, '资料核对').click();
  assert.equal(await page.getByRole('checkbox', { name: /允许本轮所列外部/ }).isChecked(), false);
  console.log('PASS research role scope, saved preset, pause/steer/rebind/resume, scoped citations, ordinary follow-up');
}

async function writing(page) {
  await button(page, '协作').click();
  await field(page, '输入问题').fill('续写一段，保留姐姐的称呼和下午至傍晚的顺序。');
  await combo(page, '协作模式').selectOption('writing');
  await button(page, '发送').click();
  await button(page, '对比与修改').click();
  const editor = field(page, '当前正文');
  assert.equal(await editor.inputValue(), '姐姐午后来访。\n她推门而入。\n傍晚离开。');
  await button(page, '采用修订稿').click();
  await page.getByText(/已保存新版本/).waitFor();
  assert.match(await editor.inputValue(), /轻轻/);
  await button(page, '撤回上次改动').click();
  await page.getByText(/已保存 2 个版本/).waitFor();
  assert.doesNotMatch(await editor.inputValue(), /轻轻/);
  await editor.fill('姐姐午后来访。\n她打开书房的门。\n傍晚离开。');
  assert.ok(await button(page, '采用修订稿').isDisabled());
  await button(page, '保存手改').click();
  await page.getByText(/已保存 3 个版本/).waitFor();
  assert.ok(await button(page, '采用修订稿').isDisabled());
  await button(page, '重新对比').click();
  assert.ok(await button(page, '采用修订稿').isEnabled());
  await shot(page, 'team-writing');
  await editor.evaluate(node => { node.focus(); node.setSelectionRange(node.value.indexOf('她'), node.value.lastIndexOf('\n')); });
  await button(page, '选段重写').click();
  await button(page, '发送选段重写').click();
  await button(page, '对比原文选段').click();
  const rewrite = await page.evaluate(() => window.qa.inputs[1]);
  assert.match(rewrite.goal, /她打开书房的门。/);
  assert.doesNotMatch(rewrite.goal, /姐姐|傍晚/);
  assert.equal(rewrite.collaboration.history, undefined);
  await button(page, '仅替换这段').click();
  await page.getByText('此重写已在原稿中采用过').waitFor();
  await page.getByRole('link', { name: '回到原稿' }).click();
  await page.waitForURL(/#\/chat(?:\/tasks)?\?task=team-1$/);
  await page.reload();
  await button(page, '对比与修改').click();
  assert.equal(await editor.inputValue(), '姐姐午后来访。\n她收起雨伞。\n傍晚离开。');
  await combo(page, '比较版本').selectOption('draft');
  await button(page, '重新对比').click();
  await button(page, '恢复原稿').click();
  await page.getByText(/已保存 5 个版本/).waitFor();
  assert.equal(await editor.inputValue(), '姐姐午后来访。\n她推门而入。\n傍晚离开。');
  const download = page.waitForEvent('download');
  await button(page, '导出 Markdown').click();
  assert.equal(fs.readFileSync(await (await download).path(), 'utf8'), await editor.inputValue());
  assert.equal(await page.evaluate(() => window.qa.commands.includes('save_knowledge')), false);
  console.log('PASS writing original/adopt/restore, pending edits, comparison, selected rewrite, persisted history and Markdown bytes');
}

// Two long role outputs are updated independently in the synthetic worker.
async function concurrentReading(page) {
  const input = field(page, '输入问题');
  await button(page, '协作').click();
  await input.fill('比较两份合成资料');
  await combo(page, '协作模式').selectOption('research');
  await button(page, '发送').click();
  await page.getByRole('heading', { name: '研究协作 · 运行中' }).waitFor();
  await page.evaluate(() => {
    const task = qa.tasks[0];
    qa.bytes = 0;
    qa.reads = 0;
    const invoke = window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke = async (...args) => {
      const result = await invoke(...args);
      if (['get_workspace_run', 'get_run_events'].includes(args[0])) {
        qa.bytes += new TextEncoder().encode(JSON.stringify(result)).byteLength;
        qa.reads++;
      }
      return result;
    };
    const [analysis, final] = task.collaboration.steps;
    analysis.status = 'running';
    analysis.content = '';
    const role = async (step, delay) => {
      for (let i = 0; i < 80; i++) {
        step.content += step.id + '-' + i + '：' + '合成段落'.repeat(50) + '\n';
        step.elapsed_ms = delay * (i + 1);
        await new Promise(resolve => setTimeout(resolve, delay));
      }
      step.status = 'completed';
    };
    qa.roles = Promise.all([role(analysis, 26), role(final, 33)]).then(() => {
      task.status = task.phase = 'completed';
      task.result = { answer: '唯一的合成主结论' };
    });
  });
  await input.fill('核对第一条');
  await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true, keyCode: 229 });
  await page.keyboard.press('Control+k');
  await page.getByRole('dialog', { name: '命令面板' }).waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog', { name: '命令面板' }).waitFor({ state: 'detached' });
  await input.focus();
  await input.press('Home');
  await page.keyboard.insertText('请');
  await page.evaluate(() => qa.roles);
  await page.getByText('唯一的合成主结论', { exact: true }).first().waitFor();
  assert.equal(await page.getByText('唯一的合成主结论', { exact: true }).count(), 1);
  assert.equal(await input.inputValue(), '请核对第一条');
  assert.equal(await input.evaluate(el => el.selectionStart), 1);
  const stats = await page.evaluate(() => ({
    reads: qa.reads, bytes: qa.bytes, submitted: qa.inputs.length, unexpected: qa.actions.length + qa.runs.length,
  }));
  assert.equal(stats.submitted, 1);
  assert.equal(stats.unexpected, 0);
  assert.ok(stats.reads > 0 && stats.bytes > 0);
  console.log('PASS concurrent role replay with IME, caret and unique conclusion', stats);
}

async function panelCycles(page) {
  const picker = combo(page, '选择对话模型');
  const input = field(page, '输入问题');
  const file = page.locator('input[aria-label="对话附件"]');
  const cycles = process.env.QA_PERF === '1' ? 30 : 2;
  await page.setViewportSize({ width: 1100, height: 760 });
  for (let i = 0; i < cycles; i++) {
    await picker.click();
    await page.getByRole('option', { name: /查找本地模型/ }).waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('listbox').waitFor({ state: 'hidden' });
    await button(page, '协作').click();
    await combo(page, '协作模式').waitFor();
    await button(page, '关闭协作').click();
    await file.setInputFiles({ name: '资料.md', mimeType: 'text/markdown', buffer: Buffer.from('合成资料') });
    await page.getByText('可以发送', { exact: true }).waitFor();
    await button(page, '移除附件 资料.md').click();
    await page.getByTestId('chat-attachments').waitFor({ state: 'detached' });
    await input.focus();
    await page.keyboard.press('Control+Backslash');
    const drawer = page.locator('[data-inspector-dialog]');
    await drawer.waitFor();
    await drawer.locator('[data-inspector-heading]:focus').waitFor();
    if (!i) {
      await page.keyboard.press('Control+k');
      const palette = page.getByRole('dialog', { name: '命令面板' });
      await palette.waitFor();
      await palette.getByRole('combobox').and(page.locator(':focus')).waitFor();
      for (const key of ['Tab', 'Shift+Tab']) {
        await page.keyboard.press(key);
        assert.ok(await palette.evaluate(node => node.contains(document.activeElement)));
      }
      await page.keyboard.press('Escape');
      await palette.waitFor({ state: 'detached' });
      assert.equal(await drawer.isVisible(), true);
      assert.equal(await page.evaluate(() => document.body.hasAttribute('data-scroll-locked')), true);
    }
    await page.keyboard.press('Escape');
    await drawer.waitFor({ state: 'detached' });
    await input.and(page.locator(':focus')).waitFor();
    await page.waitForFunction(() => !document.body.hasAttribute('data-scroll-locked') &&
      getComputedStyle(document.body).pointerEvents !== 'none');
    await page.evaluate(() => { location.hash = '/settings'; });
    await page.getByLabel('三维画质', { exact: true }).waitFor();
    await page.evaluate(() => { location.hash = '/chat'; });
    await input.waitFor();
  }
  assert.equal(await page.evaluate(() => qa.runs.length + qa.inputs.length + qa.actions.length), 0);
  console.log('PASS panel cycles', cycles);
}

async function nestedEscape(page) {
  await page.setViewportSize({ width: 1100, height: 760 });
  const input = field(page, '输入问题');
  const drawer = page.locator('[data-inspector-dialog]');
  const palette = page.getByRole('dialog', { name: '命令面板' });
  await input.focus();
  await page.keyboard.press('Control+Backslash');
  await drawer.locator('[data-inspector-heading]:focus').waitFor();
  await page.keyboard.press('Control+k');
  await palette.getByRole('combobox').and(page.locator(':focus')).waitFor();
  await palette.getByRole('combobox').dispatchEvent('keydown', { key: 'Escape', isComposing: true, keyCode: 229 });
  assert.ok(await palette.isVisible());
  // Send the second Escape at the DOM handoff, before focus restoration or
  // passive effects can hide a missing keyboard listener.
  await palette.evaluate(top => {
    const observer = new MutationObserver(() => {
      if (top.isConnected) return;
      observer.disconnect();
      const parent = document.querySelector('[data-inspector-dialog]');
      qa.inspectorStillOpen = parent?.getAttribute('data-state') === 'open';
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Escape', code: 'Escape', bubbles: true, cancelable: true,
      }));
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });
  await page.keyboard.press('Escape');
  await palette.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => qa.inspectorStillOpen), true);
  await drawer.waitFor({ state: 'detached' });
  await input.and(page.locator(':focus')).waitFor();
  await page.waitForFunction(() => !document.body.hasAttribute('data-scroll-locked') &&
    getComputedStyle(document.body).pointerEvents !== 'none');
  assert.equal(await page.evaluate(() => qa.runs.length + qa.inputs.length + qa.actions.length), 0);
  console.log('PASS nested Escape during focus handoff, IME, focus return and scroll unlock');
}

async function coding(page) {
  await field(page, '输入问题').fill('修复 Go 项目的配置解析并运行测试');
  await button(page, '协作').click();
  assert.equal(await combo(page, '协作模式').inputValue(), 'auto');
  await button(page, '切换到编程').click();
  assert.equal(await combo(page, '执行者连接').inputValue(), 'partner #2/%?');
  assert.ok(await button(page, '发送').isDisabled());
  await button(page, '授权此工作区').click();
  await combo(page, '任务预算').selectOption('long');
  await shot(page, 'team-code');
  await button(page, '发送').click();
  await page.getByRole('link', { name: '打开任务并调整执行' }).click();
  const input = await page.evaluate(() => window.qa.inputs[0]);
  assert.equal(input.authorized_binding_id, 'bind-test');
  assert.equal(input.mode, 'review');
  assert.equal(input.budget.model_calls, 96);
  assert.ok(input.collaboration.roles.every(r => r.materials.includes('draft')));
  const change = page.getByText('修改 · main.go');
  for (let i = 0; i < (process.env.QA_PERF === '1' ? 30 : 2); i++) {
    await change.click();
    await page.getByText('+ <= 0', { exact: false }).waitFor();
    await change.click();
    await page.getByText('+ <= 0', { exact: false }).waitFor({ state: 'hidden' });
  }
  assert.deepEqual(await page.evaluate(() => qa.actions), []);
  assert.equal(await page.evaluate(() => qa.inputs.length), 1);
  await change.click();
  await page.getByText('+ <= 0', { exact: false }).waitFor();
  await button(page, '拒绝').click();
  await page.getByText('未写入，说明仍为草稿。').waitFor();
  assert.equal(await page.evaluate(() => window.qa.actions[0].expected), 'approve1');
  console.log('PASS explicit programming, separate tool executor, project grant, shared budget and reject digest');
}

async function phone(page) {
  await button(page, '协作').click();
  await field(page, '输入问题').fill('比较文档');
  assert.ok(await button(page, '发送').isDisabled());
  await page.getByRole('checkbox', { name: /确认同一连接分角色/ }).check();
  await combo(page, '协作模式').focus();
  await page.keyboard.press('ArrowDown');
  await combo(page, '协作模式').selectOption('research');
  await page.getByRole('checkbox', { name: /确认同一连接分角色/ }).check();
  await shot(page, 'team-phone');
  assert.ok(await page.getByTestId('collaboration-config').evaluate(node => node.scrollWidth <= node.clientWidth + 1));
  // Browser zoom reduces the CSS viewport. Keep both dimensions at the effective 125% scale.
  await page.setViewportSize({ width: 312, height: 675 });
  await shot(page, 'team-zoom');
  const box = await button(page, '发送').boundingBox();
  assert.ok(box && box.y >= 0 && box.y + box.height <= 675, 'zoomed composer footer remains visible');
  await button(page, '发送').click();
  await page.getByRole('heading', { name: '研究协作 · 运行中' }).waitFor();
  assert.equal(await page.evaluate(() => window.qa.inputs[0].collaboration.same_model), true);
  console.log('PASS single local model, explicit role split, narrow and zoomed layout');
}

async function aliases(page) {
  const picker = combo(page, '选择对话模型');
  const input = field(page, '输入问题');
  for (const [i, id] of ['lead', 'alias /#?%', 'lead'].entries()) {
    if (i) {
      await picker.click();
      await page.getByRole('option', { name: '会话模型 · ' + id, exact: true }).click();
    }
    await picker.getByText('会话模型 · ' + id, { exact: true }).waitFor();
    await input.fill('alias-' + i);
    await button(page, '发送').click();
    await page.waitForFunction(index => window.qa.runs.length === index + 1, i);
    if (i) assert.equal(await page.evaluate(() => window.qa.runs.at(-1).modelId), id);
    await page.evaluate(index => window.qa.emit(index, { done: true, status: 'completed', content: 'done-' + index }), i);
    await page.getByText('done-' + i, { exact: true }).waitFor();
  }
  assert.equal(await page.evaluate(() => window.qa.inputs.length), 0);
  console.log('PASS same endpoint, model and name retain distinct connection IDs on A → B → A');
}

(async () => {
  const browser = await chromium.launch({ channel: process.env.QA_BROWSER || 'msedge', headless: true });
  try {
    await withPage(browser, { outdated: true }, async page => {
      await button(page, '协作').click();
      await field(page, '输入问题').fill('旧服务');
      await page.getByText(/当前后端不支持多模型协作/).waitFor();
      assert.ok(await button(page, '发送').isDisabled());
      assert.equal(await page.evaluate(() => window.qa.inputs.length + window.qa.runs.length), 0);
      await shot(page, 'team-old-service');
    });
    await withPage(browser, { project: true }, panelCycles);
    await withPage(browser, { project: true }, nestedEscape);
    await withPage(browser, {}, concurrentReading);
    await withPage(browser, {}, research);
    await withPage(browser, {}, writing);
    await withPage(browser, { project: true }, coding);
    await withPage(browser, { single: true, scheme: 'dark', viewport: { width: 390, height: 844 } }, phone);
    await withPage(browser, { aliases: true }, aliases);
    assert.deepEqual(errors, []);
    console.log('PASS legacy service refusal, no external browser requests and clean console');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
