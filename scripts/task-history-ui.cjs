// Real notebook routes with only the desktop IPC replaced. No external calls,
// filesystem changes, approval decisions or model invocations are needed.
const assert = require('node:assert/strict');
const path = require('node:path');
const { createRequire } = require('node:module');
const { chromium } = createRequire(path.resolve(__dirname, '../frontend/package.json'))('playwright');
const { createContext, errors } = require('../frontend/tests/ui-regression.cjs');

const base = process.env.QA_URL || 'http://127.0.0.1:1420/';
const output = process.env.QA_OUTPUT;

async function testHistory(browser) {
  const context = await createContext(browser, { width: 1280, height: 830 }, true, 'reduce');
  await context.addInitScript(() => {
    if (location.protocol !== 'http:') return;
    const ipc = window.__TAURI_INTERNALS__, prior = ipc.invoke;
    const qa = window.qa;
    const created_at = '2026-12-11T08:00:00Z';
    const run = n => ({
      id: 'task-' + n, workspace_id: 'local', kind: 'agent', title: '历史任务 ' + n, session_id: 'session-' + n,
      status: n === 2 ? 'waiting_approval' : n === 3 ? 'running' : n === 4 ? 'cancelled' : 'completed',
      project: { path: 'fixture', id: 'code-fixture' }, model_id: 'qa', created_at, updated_at: created_at,
      ...(n === 2 && { engine_version: 2 }), ...(n === 3 && { collaboration_mode: 'research', engine_version: 2 }),
    });
    qa.tasks = Array.from({ length: 105 }, (_, i) => run(105 - i));
    qa.listCalls = []; qa.eventReads = []; qa.taskReads = []; qa.stops = [];
    qa.insertNew = () => qa.tasks.unshift(run(106));
    qa.failNextPage = true;
    qa.connected = sessionStorage.getItem('reconnected') === 'yes';
    const summaries = runs => ({
      runs,
      // Simulate an older service retaining a pending proposal on an already
      // cancelled task. It remains readable but must not inflate the badge.
      pending_approvals: runs.some(r => r.id === 'task-1') ? { 'task-1': { fixture: 1 }, 'task-4': { fixture: 1 } } : {},
    });
    ipc.invoke = async (command, input) => {
      if (command === 'list_workspace_runs') {
        qa.listCalls.push(input);
        const rows = qa.tasks.filter(task => task.workspace_id === input.workspaceId);
        const start = input.cursor ? 1 + rows.findIndex(row => row.id === input.cursor) : 0;
        if (input.cursor && qa.failNextPage) {
          qa.failNextPage = false;
          throw new Error('读取下一页暂时失败');
        }
        const items = rows.slice(start, start + input.limit);
        return {
          ...summaries(items), next_cursor: start + items.length < rows.length ? items.at(-1).id : undefined,
          activity: input.summary ? summaries(rows.filter(row => row.id === 'task-1' || row.status !== 'completed')) : undefined,
        };
      }
      if (command === 'get_workspace_run') {
        qa.taskReads.push(input.id);
        if (input.id === 'task-1' && !qa.connected) throw new Error('连接中断夹具');
        if (input.id === 'task-4' && qa.hold) await new Promise(resolve => { qa.release = resolve; });
        return { ...qa.tasks.find(row => row.id === input.id), goal: '目标 ' + input.id, result: { answer: '唯一结果 ' + input.id } };
      }
      if (command === 'get_run_events') {
        qa.eventReads.push([input.id, input.after]);
        if (input.id !== 'task-1') return { events: [] };
        const events = Array.from({ length: 405 }, (_, index) => ({
          run_id: input.id, seq: 2 * (index + 1), phase: 'planning', message: '步骤记录 ' + (index + 1), created_at,
        }));
        return { events: events.filter(e => e.seq >= input.after).slice(0, 200) };
      }
      if (command === 'cancel_workspace_run') qa.stops.push(input.id);
      if (command === 'list_agent_actions' && input.runId === 'task-1') return { actions: [{
        id: 'early-approval', run_id: input.runId, workspace_id: input.workspaceId, project_path: 'fixture',
        status: 'pending', kind: 'file', path: 'example.txt', reason: '核对旧提案', after: 'draft', after_hash: 'a'.repeat(64),
      }] };
      return prior(command, input);
    };
  });
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  const screenshot = async name => {
    if (output) await page.screenshot({ path: path.join(output, name + '.png'), animations: 'disabled' });
  };
  try {
    await page.goto(base + '#/chat/tasks');
    const filters = page.getByRole('group', { name: '任务状态筛选' });
    const entries = page.getByRole('list', { name: '任务记录' }).getByRole('listitem');
    const button = name => page.getByRole('button', { name, exact: true });
    const select = label => filters.getByRole('button', { name: new RegExp('^' + label) }).press('Enter');
    await button('加载更早任务').waitFor();
    assert.equal(await entries.count(), 100);
    await page.getByLabel('2 个待审批任务').waitFor();
    const navigation = page.getByRole('navigation', { name: '主导航' });
    const chat = navigation.getByRole('link', { name: '对话', exact: true });
    assert.equal(await chat.innerText(), '', 'the compact rail has no permanent text labels');
    await chat.hover();
    await page.getByRole('tooltip', { name: '对话', exact: true }).waitFor();
    await page.mouse.move(700, 200);
    await chat.focus();
    await page.keyboard.press('Tab');
    await page.getByRole('tooltip', { name: '任务 · 2 个待审批任务' }).waitFor();
    await screenshot('task-rail-focus');
    await page.keyboard.press('Escape');
    await page.getByRole('tooltip').waitFor({ state: 'hidden' });
    await select('待审批');
    assert.equal(await entries.count(), 2);
    await entries.getByText('历史任务 1', { exact: true }).waitFor();
    assert.equal(await button('加载更早任务').count(), 0);
    await screenshot('task-approvals');
    await select('进行中');
    assert.equal(await entries.count(), 1);
    await entries.getByText('研究协作').waitFor();
    await select('全部');
    await button('加载更早任务').press('Enter');
    await page.getByRole('alert').filter({ hasText: '读取下一页暂时失败' }).waitFor();
    assert.equal(await entries.count(), 100);
    await button('重试读取更早任务').click();
    await entries.getByText('历史任务 1', { exact: true }).waitFor();
    assert.equal(await entries.count(), 105);
    await page.evaluate(() => window.qa.insertNew());
    await entries.first().getByText('历史任务 106', { exact: true }).waitFor();
    assert.equal(await entries.count(), 106);
    const ids = await entries.locator('a').evaluateAll(links => links.map(link => link.getAttribute('href').split('task=').at(-1)));
    assert.deepEqual(ids, Array.from({ length: 106 }, (_, i) => 'task-' + (106 - i)));
    const calls = await page.evaluate(() => window.qa.listCalls);
    assert.ok(calls.every(call => call.tasksOnly && call.limit === 100));
    assert.deepEqual(calls.filter(c => c.cursor).map(c => c.cursor), ['task-6', 'task-6']);
    await select('已完成');
    assert.equal(await entries.count(), 100, 'each status keeps its own cursor');
    await select('全部');
    assert.equal(await entries.count(), 106);
    await entries.getByText('历史任务 6', { exact: true }).click();
    await page.getByText('唯一结果 task-6', { exact: true }).waitFor();
    await navigation.getByRole('link', { name: '任务', exact: true }).press('Enter');
    await entries.getByText('历史任务 1', { exact: true }).waitFor();
    assert.equal(await entries.count(), 106, 'opening a record and returning preserves loaded history');
    assert.equal(await page.evaluate(() => window.qa.listCalls.filter(c => c.cursor).length), 2);
    await page.setViewportSize({ width: 390, height: 820 });
    await button('打开项目与会话').press('Enter');
    const drawer = page.getByRole('dialog', { name: '项目与会话' });
    await drawer.getByRole('link', { name: /^任务/ }).waitFor();
    assert.equal(await drawer.getByRole('link', { name: '资料' }).innerText(), '资料');
    await page.keyboard.press('Escape');
    await drawer.waitFor({ state: 'hidden' });
    assert.equal(await button('打开项目与会话').evaluate(node => node === document.activeElement), true);
    await select('待审批');
    await screenshot('task-approvals-narrow');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await entries.filter({ hasText: '历史任务 1' }).getByRole('link').press('Enter');
    await button('重连任务').waitFor();
    await page.getByRole('alert').filter({ hasText: '连接中断夹具' }).waitFor();
    await screenshot('task-reconnect-narrow');
    const disconnected = await page.evaluate(() => ({ stops: window.qa.stops, reads: window.qa.taskReads.filter(id => id === 'task-1').length }));
    assert.deepEqual(disconnected.stops, []);
    // StrictMode may mount, detach and mount again before the first read.
    assert.ok(disconnected.reads >= 3 && disconnected.reads <= 4);
    await page.waitForTimeout(1550);
    assert.equal(await page.evaluate(() => window.qa.taskReads.filter(id => id === 'task-1').length), disconnected.reads);
    await page.evaluate(() => { window.qa.connected = true; sessionStorage.setItem('reconnected', 'yes'); });
    await button('重连任务').press('Enter');
    const steps = page.getByRole('list', { name: '执行步骤' });
    await steps.getByText('步骤记录 405', { exact: true }).waitFor();
    assert.equal(await steps.getByRole('listitem').count(), 405);
    assert.equal(await page.getByText('唯一结果 task-1', { exact: true }).count(), 1);
    await button('批准').waitFor();
    assert.deepEqual(await page.evaluate(() => window.qa.eventReads.filter(item => item[0] === 'task-1')), [['task-1', 0], ['task-1', 400], ['task-1', 798]]);
    await page.reload();
    await steps.getByText('步骤记录 405', { exact: true }).waitFor();
    assert.equal(await page.getByText('唯一结果 task-1', { exact: true }).count(), 1);
    await page.evaluate(() => { window.qa.hold = true; location.hash = '#/chat/tasks?task=task-4'; });
    await page.waitForFunction(() => window.qa.release);
    await page.evaluate(() => { location.hash = '#/chat/tasks?task=task-5'; });
    await page.getByText('唯一结果 task-5', { exact: true }).waitFor();
    await page.evaluate(() => window.qa.release());
    await page.waitForTimeout(80);
    assert.equal(await page.getByText('唯一结果 task-4', { exact: true }).count(), 0);
    await button('继续追问').press('Enter');
    await page.getByRole('textbox', { name: '输入问题', exact: true }).waitFor();
    await page.getByText(/唯一结果 task-5/).first().waitFor();
    await page.setViewportSize({ width: 900, height: 600 });
    await button('打开项目与会话').press('Enter');
    await drawer.getByRole('link', { name: /^任务/ }).press('Enter');
    await drawer.waitFor({ state: 'hidden' });
    await button('新建任务').press('Enter');
    await page.getByRole('heading', { name: '新建任务', exact: true }).waitFor();
    await button('打开项目与会话').press('Enter');
    await drawer.getByRole('link', { name: /^任务/ }).waitFor();
    await screenshot('task-drawer-900');
    await page.keyboard.press('Escape');
    await drawer.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '打开项目与会话');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    assert.deepEqual(await page.evaluate(() => window.qa.stops), []);
    assert.deepEqual(errors, []);
    console.log('PASS 105+1 same-time tasks, scoped filters, pending badges, 405 events, retry, reconnect, reload, stale replies, follow-up and 900x600 keyboard controls');
  } catch (failure) {
    await screenshot('task-history-failure');
    console.error('Browser errors', errors);
    console.error((await page.locator('body').innerText()).slice(0, 650));
    throw failure;
  } finally { await context.close(); }
}

(async () => {
  const browser = await chromium.launch({ channel: process.env.QA_BROWSER || 'chromium', headless: true });
  try { await testHistory(browser); }
  finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
