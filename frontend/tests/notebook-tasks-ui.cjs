// Isolated Tauri fixture. The browser proves the approved action identity without running any command.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { createContext, errors } = require('./ui-regression.cjs');

const base = process.env.QA_URL || 'http://127.0.0.1:1420/';
const output = process.env.QA_OUTPUT;
const date = '2026-12-07T10:12:00Z';

async function testTasks(browser) {
  const context = await createContext(browser, { width: 1440, height: 960 }, true, 'reduce');
  await context.addInitScript(created => {
    if (location.protocol !== 'http:') return;
    const invoke = window.__TAURI_INTERNALS__.invoke;
    const saved = JSON.parse(sessionStorage.getItem('notebook-tasks-fixture') || '{"tasks":[],"actions":[]}');
    window.qa.tasks = saved.tasks;
    window.qa.actions = saved.actions;
    window.qa.decisions = [];
    const persist = () => sessionStorage.setItem('notebook-tasks-fixture', JSON.stringify({
      tasks: window.qa.tasks, actions: window.qa.actions,
    }));
    window.__TAURI_INTERNALS__.invoke = async (command, input) => {
      const qa = window.qa;
      if (command === 'submit_workspace_run' && input.kind === 'agent') {
        const id = crypto.randomUUID();
        const task = {
          id, workspace_id: input.workspaceId, session_id: input.input.session_id,
          project: { path: 'fixture', id: 'code-fixture' }, kind: 'agent',
          title: input.title, goal: input.input.display_goal, status: 'completed',
          phase: 'completed', error: '', model_id: input.input.model_id, created_at: created, updated_at: created,
          result: { answer: '已整理变更和验证步骤。', tool_calls: 1, steps: [], evidence: [] },
        };
        qa.reviewedActions = input.input.reviewed_actions;
        qa.tasks.push(task);
        if (qa.reviewedActions) {
          const scope = { workspace_id: task.workspace_id, project_path: 'fixture', run_id: id, status: 'pending' };
          qa.actions.push(
            { ...scope, id: 'file-action', kind: 'file', reason: '补充启动函数的说明。', path: 'main.go',
              existed: true, before: '// 旧说明', after: '// 启动前读取项目配置', before_hash: 'a'.repeat(64), after_hash: 'b'.repeat(64) },
            { ...scope, id: 'test-action', kind: 'test', reason: '验证启动流程。', path: '.', command: 'go test ./...' },
            { ...scope, id: 'service-action', kind: 'service', reason: '应用新配置。', service: 'FixtureService',
              previous: 'stopped', target: 'running', command: 'sc start FixtureService' },
          );
        }
        persist();
        return task;
      }
      if (command === 'get_run_events' && qa.tasks.some(task => input.id === task.id)) {
        return { events: input.after ? [] : [{
          seq: 1, run_id: input.id, phase: 'tool_completed', message: '工具完成 · project_read_file', created_at: created,
          data: { number: 1, tool: 'project_read_file', duration_ms: 8, result: { success: true, output: '已读取启动配置' } },
        }] };
      }
      if (command === 'list_agent_actions') return { actions: qa.actions.filter(item => item.workspace_id === input.workspaceId && item.run_id === input.runId) };
      if (command === 'decide_agent_action') {
        const action = qa.actions.find(item => item.id === input.id && item.workspace_id === input.workspaceId);
        if (!action) throw new Error('审批记录不属于当前项目。');
        qa.decisions.push(input);
        if (input.decision === 'approve' && action.kind === 'file' && qa.conflict) throw new Error('文件已被外部修改，未覆盖。');
        const outcomes = { reject: 'rejected', cancel: 'cancelled', rollback: 'rolled_back' };
        action.status = outcomes[input.decision] || (action.kind === 'test' ? 'running' : 'applied');
        persist();
        return action;
      }
      return invoke(command, input);
    };
  }, date);

  const page = await context.newPage();
  await page.goto(base + '#/chat');
  const draft = page.getByRole('textbox', { name: '输入问题', exact: true });
  const send = page.getByRole('button', { name: '发送', exact: true });
  await draft.fill('先梳理启动位置');
  await send.click();
  await page.waitForFunction(() => window.qa.runs.length === 1);
  await page.evaluate(() => window.qa.emit(0, { done: true, status: 'completed', content: '启动代码在项目入口。' }));
  await page.getByText('启动代码在项目入口。', { exact: true }).waitFor();
  await draft.fill('补充启动函数说明并验证');
  await page.keyboard.press('Control+k');
  const commands = page.getByRole('combobox', { name: '搜索命令和项目内容' });
  await commands.fill('转为任务');
  await commands.press('Enter');
  await page.getByText('任务 · 只读', { exact: true }).waitFor();
  assert.equal(page.url(), base + '#/chat');
  assert.equal(await draft.inputValue(), '补充启动函数说明并验证');
  assert.equal(await page.evaluate(() => window.qa.tasks.length), 0);
  await page.getByRole('button', { name: '对话功能', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: '操作提案', exact: true }).click();
  await send.click();

  const approvals = page.getByRole('region', { name: 'Agent 操作审批' });
  const file = approvals.getByRole('article', { name: '文件修改', exact: true });
  await file.getByRole('button', { name: '批准', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.qa.reviewedActions), true);
  assert.equal(await page.evaluate(() => window.qa.decisions.length), 0);
  const taskLink = page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: /^任务/ });
  const badge = taskLink.locator('[data-slot=badge]');
  await badge.waitFor();
  assert.equal(await badge.innerText(), '1');
  const showDifferences = file.getByRole('button', { name: '在检查器查看改动' });
  await showDifferences.click();
  const inspector = page.getByRole('complementary', { name: '检查器' });
  const differences = inspector.getByRole('region', { name: '文件差异', exact: true });
  await differences.getByText('// 旧说明', { exact: true }).waitFor();
  await differences.getByText('// 启动前读取项目配置', { exact: true }).waitFor();
  assert.equal(await differences.locator('[data-change=removed] code').textContent(), '// 旧说明');
  assert.equal(await differences.locator('[data-change=added] code').textContent(), '// 启动前读取项目配置');
  if (output) await page.screenshot({ path: path.join(output, 'notebook-task-approval.png'), animations: 'disabled' });
  await page.keyboard.press('Escape');
  await inspector.waitFor({ state: 'hidden' });
  assert.equal(await showDifferences.evaluate(button => button === document.activeElement), true);

  await page.evaluate(() => { window.qa.conflict = true; });
  await file.getByRole('button', { name: '批准', exact: true }).click();
  await file.getByRole('alert').filter({ hasText: '文件已被外部修改' }).waitFor();
  assert.equal(await page.evaluate(() => window.qa.actions.find(action => action.id === 'file-action').status), 'pending');
  await page.evaluate(() => { window.qa.conflict = false; });
  await file.getByRole('button', { name: '批准', exact: true }).click();
  await file.getByText('已执行', { exact: true }).waitFor();
  await file.getByRole('button', { name: '恢复原文件', exact: true }).click();
  await file.getByText('已恢复', { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.qa.decisions.slice(0, 3).map(item => [item.id, item.decision])), [
    ['file-action', 'approve'], ['file-action', 'approve'], ['file-action', 'rollback'],
  ]);

  const test = approvals.getByRole('article', { name: '项目测试', exact: true });
  await test.getByText('go test ./...', { exact: true }).waitFor();
  await test.getByText(/测试会执行项目代码/).waitFor();
  await test.getByRole('button', { name: '批准', exact: true }).click();
  await test.getByRole('button', { name: '停止执行', exact: true }).click();
  await test.getByText('已取消', { exact: true }).waitFor();

  const service = approvals.getByRole('article', { name: '服务操作', exact: true });
  await service.getByRole('button', { name: '修改', exact: true }).click();
  await service.getByLabel('希望如何调整这项操作？').fill('先说明影响，再提出调整。');
  await service.getByRole('button', { name: '准备修改后的任务' }).click();
  await page.waitForURL(base + '#/chat/tasks?task=new');
  await page.getByRole('heading', { name: '新建任务', level: 1, exact: true }).waitFor();
  assert.match(await draft.inputValue(), /原提案命令：sc start FixtureService[\s\S]+调整要求：先说明影响，再提出调整。/);
  assert.equal(await page.evaluate(() => window.qa.actions.find(a => a.id === 'service-action').status), 'pending');
  assert.equal(await page.evaluate(() => window.qa.tasks.length), 1);
  assert.equal(await page.evaluate(() => window.qa.decisions.some(a => a.id === 'service-action')), false);

  const runId = await page.evaluate(() => window.qa.tasks[0].id);
  await page.goto(base + '#/chat?task=' + runId);
  await page.waitForURL(base + '#/chat/tasks?task=' + runId);
  const timeline = page.getByLabel('任务时间线');
  const steps = timeline.getByRole('list', { name: '执行步骤' });
  const runDetails = page.getByRole('button', { name: '查看任务详情', exact: true });
  await runDetails.press('Enter');
  await inspector.getByRole('heading', { name: '补充启动函数说明并验证', exact: true }).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await runDetails.evaluate(button => button === document.activeElement), true);
  const summary = steps.locator('summary').filter({ hasText: /project_read_file|读取项目文件/ });
  await summary.waitFor();
  assert.equal(await summary.evaluate(element => element.parentElement.open), false);
  await summary.focus();
  await page.keyboard.press('Enter');
  await steps.getByText('已读取启动配置', { exact: false }).waitFor();
  await page.evaluate(async () => await (await window.qa.store()).flushChatPersistence());
  if (output) await page.screenshot({ path: path.join(output, 'notebook-task-timeline.png'), animations: 'disabled' });
  await page.reload();
  await approvals.getByRole('article', { name: '服务操作', exact: true }).getByText('待审批', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.qa.decisions.length), 0);
  assert.equal(await page.evaluate(() => window.qa.tasks.length), 1);
  await approvals.getByRole('article', { name: '服务操作', exact: true }).getByRole('button', { name: '拒绝', exact: true }).click();
  await approvals.getByRole('article', { name: '服务操作', exact: true }).getByText('已拒绝', { exact: true }).waitFor();
  await badge.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '继续追问', exact: true }).click();
  await page.waitForURL(base + '#/chat');
  await page.getByText('已整理变更和验证步骤。', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.qa.tasks.length), 1);
  const originalTitle = await page.getByRole('button', { name: /^重命名会话 / }).first().getAttribute('aria-label');
  await page.getByRole('button', { name: originalTitle, exact: true }).click();
  await page.getByRole('textbox', {name: '会话标题'}).fill('任务回顾');
  await page.getByRole('button', {name: '保存会话标题'}).click();
  const renamed = page.getByRole('button', {name: '打开会话 任务回顾', exact: true});
  await renamed.waitFor();
  await page.getByRole('button', {name: '删除会话 任务回顾'}).click();
  await renamed.waitFor({state: 'hidden'});
  await page.getByRole('button', {name: '撤销', exact: true}).click();
  await renamed.waitFor();
  await context.close();
}

(async () => {
  if (output) fs.mkdirSync(output, { recursive: true });
  const browser = await chromium.launch({ channel: process.env.QA_BROWSER || 'msedge', headless: true });
  try {
    await testTasks(browser);
    assert.deepEqual(errors, []);
    console.log('PASS task conversion, event timeline, exact approval, conflict, rollback, cancellation, revision, reload, badge and follow-up');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
