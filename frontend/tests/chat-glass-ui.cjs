// Isolated renderer regression. No real model, credentials or user history.
const { chromium } = require('playwright');
const { createContext, errors } = require('./ui-regression.cjs');
const assert = require('node:assert/strict');
const base = process.env.QA_URL || 'http://127.0.0.1:1420/';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAX+XDSwAAAABJRU5ErkJggg==', 'base64');
(async () => {
  const browser = await chromium.launch({ channel: process.env.QA_BROWSER || (process.platform === 'win32' ? 'msedge' : 'chromium') });
  try {
    const context = await createContext(browser, { width: 1448, height: 900 });
    await context.addInitScript(() => {
      const invoke = window.__TAURI_INTERNALS__.invoke;
      window.qa.stagedAttachments = [];
      window.qa.discardedAttachments = [];
      window.qa.sourceSearches = [];
      window.__TAURI_INTERNALS__.invoke = async (command, payload, ...rest) => {
        if (command === 'stage_chat_attachment') {
          const info = JSON.parse(decodeURIComponent(rest[0].headers['x-noosphere-attachment']));
          window.qa.stagedAttachments.push({ ...info, bytes: Array.from(new Uint8Array(payload)) });
          return { received: info.size, attachment: { id: info.id, name: info.name, size: info.size, source_hash: 'b'.repeat(64) } };
        }
        if (command === 'discard_chat_attachment') window.qa.discardedAttachments.push(payload.id);
        if (command === 'save_workspace') {
          window.qa.savedProjectPath = payload.workspace.project_path;
          payload = { ...payload, workspace: { ...payload.workspace, project_path: payload.workspace.project_path.replace(/\\/g, '/') } };
        }
        if (command === 'submit_workspace_run' && payload.kind === 'index') {
          const task = await invoke(command, payload, ...rest);
          const workspace = window.qa.workspaces.find(item => item.id === payload.workspaceId);
          task.project = { path: workspace.project_path, id: workspace.project_id };
          task.result = { retrieval_ready: true, project_id: 'verified-canonical-root', total_files: 243 };
          window.qa.workspaces = window.qa.workspaces.map(item =>
            item.id === workspace.id ? { ...item, project_id: task.result.project_id } : item);
          return task;
        }
        if (command === 'codelens_project_search') {
          window.qa.sourceSearches.push(payload);
          if (payload.query === 'fail') throw new Error('fixture: index unavailable');
          return { results: [{ file: 'src/demo.ts', start_line: 3, end_line: 3, excerpt: 'export function connectKnowledge() {}' }], partial: false };
        }
        if (command === 'codelens_trace') return { matches: [], relations: [] };
        if (command === 'codelens_analyze') {
          window.qa.fileAnalysis = payload;
          return { entities: [{ name: 'connectKnowledge', type: 'function', line: 3 }] };
        }
        return invoke(command, payload, ...rest);
      };
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    await page.goto(base + '#/chat', { waitUntil: 'domcontentloaded', timeout: 30000 });
    const input = page.getByRole('textbox', { name: '输入问题' });
    const composer = page.locator('[data-workbench-composer]');
    await page.getByRole('button', { name: '帮我梳理项目结构' }).click();
    await page.waitForFunction(() => document.querySelector('textarea[aria-label="输入问题"]').value === '帮我梳理项目结构');
    const attachments = composer.getByTestId('chat-attachments');
    const removeAttachment = async name => {
      await attachments.getByRole('status').filter({ hasText: '可以发送' }).waitFor();
      await attachments.getByRole('button', { name: '移除附件 ' + name, exact: true }).click();
      await attachments.waitFor({ state: 'detached' });
    };
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      composer.getByRole('button', { name: '选择附件', exact: true }).click(),
    ]);
    await chooser.setFiles({ name: 'selected.png', mimeType: 'image/png', buffer: png });
    await removeAttachment('selected.png');
    const dataTransfer = await page.evaluateHandle(bytes => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([new Uint8Array(bytes)], 'dropped.png', { type: 'image/png' }));
      return transfer;
    }, [...png]);
    await input.dispatchEvent('dragover', { dataTransfer });
    await composer.getByText('拖放到此处添加附件', { exact: true }).waitFor();
    await input.dispatchEvent('drop', { dataTransfer });
    await dataTransfer.dispose();
    await removeAttachment('dropped.png');
    const staged = await page.evaluate(() => window.qa.stagedAttachments);
    assert.deepEqual(staged.map(file => ({ name: file.name, bytes: file.bytes, workspaceId: file.workspace_id })),
      ['selected.png', 'dropped.png'].map(name => ({ name, bytes: [...png], workspaceId: 'local' })));
    assert.deepEqual(await page.evaluate(() => window.qa.discardedAttachments), staged.map(file => file.id));
    await page.getByRole('button', { name: '发送', exact: true }).click();
    await page.waitForFunction(() => window.qa.runs.length === 1);
    await page.evaluate(() => { window.qa.emit(0, { reasoning_content: '检查目录' }); window.qa.emit(0, { token: '流式内容。\n\n'.repeat(100) }); });
    const scroller = page.getByLabel('对话消息', { exact: true });
    const atBottom = () => page.waitForFunction(() => {
      const el = document.querySelector('[aria-label="对话消息"]');
      return el.scrollHeight > 2 * el.clientHeight && Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop) < 3;
    });
    await atBottom();
    const height = await scroller.evaluate(el => el.scrollHeight);
    await page.evaluate(() => window.qa.emit(0, { token: '追加内容。\n\n'.repeat(35) }));
    await page.waitForFunction(h => document.querySelector('[aria-label="对话消息"]').scrollHeight > h + 500, height);
    await atBottom();
    const box = await scroller.boundingBox(); await page.mouse.move(box.x + box.width/2, box.y + box.height/2);
    await page.mouse.wheel(0, -550); await page.getByRole('button', { name: '返回最新消息' }).waitFor();
    const before = await scroller.evaluate(el => ({ top: el.scrollTop, height: el.scrollHeight }));
    await page.evaluate(() => window.qa.emit(0, { token: '用户查看历史时的追加。\n\n'.repeat(35) }));
    await page.waitForFunction(h => document.querySelector('[aria-label="对话消息"]').scrollHeight > h + 500, before.height);
    assert.ok(await scroller.evaluate((el, top) => el.scrollTop <= top + 3, before.top));
    await page.getByRole('button', { name: '返回最新消息' }).click(); await atBottom();
    const code = 'const reference = "https://example.com/";';
    const answer = '[资料](https://example.com/)\n\n```js\n' + code + '\n```\n\n' + '长消息演示。\n\n'.repeat(110);
    await page.evaluate(content => window.qa.emit(0, { done: true, content }), answer);
    const completed = composer.getByRole('status').filter({ hasText: '回复已完成' });
    await completed.waitFor();
    await page.evaluate(async () => {
      const { useChatStore } = await window.qa.store();
      const chat = useChatStore.getState(), last = chat.sessions.find(s => s.id === chat.activeId).messages.at(-1);
      chat.updateMessage(chat.activeId, last.id, { contextCount: 1 });
    });
    await completed.waitFor({ state: 'hidden', timeout: 4000 });
    const link = scroller.getByRole('link', { name: '资料', exact: true });
    assert.equal(await link.getAttribute('href'), 'https://example.com/');
    assert.equal(await link.getAttribute('target'), '_blank');
    assert.match(await link.getAttribute('rel'), /\bnoopener\b/);
    await context.route('https://example.com/', route => route.fulfill({ contentType: 'text/plain', body: 'fixture link destination' }));
    const [popup] = await Promise.all([page.waitForEvent('popup'), link.click()]);
    await popup.waitForURL('https://example.com/');
    await popup.getByText('fixture link destination', { exact: true }).waitFor();
    await popup.close();
    await context.grantPermissions(['clipboard-read','clipboard-write'], { origin: new URL(base).origin });
    await scroller.getByRole('button', { name: '复制', exact: true }).click();
    await scroller.getByRole('button', { name: '已复制', exact: true }).waitFor();
    assert.equal((await page.evaluate(() => navigator.clipboard.readText())).trimEnd(), code);
    const geometry = await page.evaluate(() => {
      const bounds = selector => document.querySelector(selector).getBoundingClientRect().toJSON();
      return {
        messages: bounds('[aria-label="对话消息"]'),
        header: bounds('.ns-chat-view-header'),
        dock: bounds('[data-workbench-composer] > div'),
        viewportHeight: window.innerHeight,
      };
    });
    assert.ok(geometry.header.height > 0 && geometry.messages.height > 0 && geometry.dock.height > 0, JSON.stringify(geometry));
    assert.ok(geometry.header.bottom <= geometry.messages.top + 1 && geometry.messages.bottom <= geometry.dock.top + 1 &&
      geometry.dock.bottom <= geometry.viewportHeight, 'the conversation scrolls between a visible header and composer');
    assert.ok(Math.abs(geometry.header.left - geometry.dock.left) <= 1 && Math.abs(geometry.header.right - geometry.dock.right) <= 1,
      'header and composer share the same conversation rail');
    const remove = page.getByRole('button', { name: /^删除会话 / }).first();
    await remove.click();
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await scroller.getByRole('link', { name: '资料', exact: true }).waitFor({ state: 'attached' });
    await input.fill('测试正在生成时的删除确认');
    await page.getByRole('button', { name: '发送', exact: true }).click();
    await page.waitForFunction(() => window.qa.runs.length === 2);
    await remove.click();
    const confirmDelete = page.getByRole('dialog', { name: '停止生成并删除会话？', exact: true });
    await confirmDelete.getByRole('button', { name: '取消', exact: true }).click();
    await page.getByRole('button', { name: '停止生成' }).waitFor();
    assert.equal(await page.evaluate(() => window.qa.cancels.length), 0);
    await remove.click();
    await confirmDelete.getByRole('button', { name: '停止并删除', exact: true }).click();
    await page.waitForFunction(() => window.qa.cancels.length === 1);
    await page.waitForFunction(async () => !(await window.qa.store()).useChatStore.getState().sessions.length, null, { timeout: 8000 });
    console.log('PASS chat examples, image picker and drop, Markdown links and code copy, dock geometry, scroll follow/detach, settled status, undo and active-run deletion');

    await composer.getByRole('button', { name: '对话项目', exact: true }).click();
    const projectPicker = page.getByRole('dialog', { name: '打开项目', exact: true });
    await projectPicker.getByText('工作区设置', { exact: true }).click();
    await projectPicker.getByRole('textbox', { name: '工作区项目目录', exact: true }).fill('fixture\\src');
    await projectPicker.getByRole('button', { name: '保存工作区', exact: true }).click();
    await projectPicker.waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => window.qa.savedProjectPath), 'fixture\\src');
    await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '资料', exact: true }).click();
    await page.waitForURL(base + '#/chat/sources');
    await page.getByRole('heading', { name: '资料', exact: true, level: 1 }).waitFor();
    const index = page.getByRole('region', { name: '项目索引', exact: true });
    await index.getByText('fixture/src', { exact: true }).waitFor();
    await index.getByRole('button', { name: '建立索引', exact: true }).click();
    await index.getByRole('status', { name: '索引状态' }).filter({ hasText: '已建立索引。' }).waitFor();
    await index.getByText('243', { exact: true }).waitFor();
    const sources = page.getByRole('region', { name: '查找资料', exact: true });
    const search = sources.getByRole('searchbox', { name: '搜索符号或文件', exact: true });
    const submitSearch = sources.getByRole('button', { name: '搜索', exact: true });
    await search.fill('connect');
    await submitSearch.click();
    const matches = sources.getByRole('region', { name: '内容匹配', exact: true });
    await matches.locator('summary').filter({ hasText: /^src\/demo\.ts:3$/ }).click();
    await matches.getByText('export function connectKnowledge() {}', { exact: true }).waitFor();
    await matches.getByRole('button', { name: '在文件分析中打开', exact: true }).click();
    await page.getByRole('button', { name: '分析', exact: true }).click();
    await page.getByRole('button', { name: '第 3 行', exact: true }).waitFor();
    assert.deepEqual(await page.evaluate(() => window.qa.fileAnalysis), { projectPath: 'fixture/src', file: 'src/demo.ts' });
    await search.fill('fail');
    await submitSearch.click();
    await sources.getByRole('alert').filter({ hasText: 'fixture: index unavailable' }).waitFor();
    assert.deepEqual(await page.evaluate(() => window.qa.sourceSearches), [
      { workspaceId: 'local', query: 'connect' },
      { workspaceId: 'local', query: 'fail' },
    ]);
    assert.deepEqual(errors, []);
    console.log('PASS canonical project index, scoped source search, file analysis handoff and failure feedback');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
