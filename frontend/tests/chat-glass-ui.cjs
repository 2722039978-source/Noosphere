// Isolated renderer regression. No real model, credentials or user history.
const { chromium } = require('playwright');
const { createContext, errors } = require('./ui-regression.cjs');
const assert = require('node:assert/strict');
const base = process.env.QA_URL || 'http://127.0.0.1:1420/';
(async () => {
  const browser = await chromium.launch({ channel: process.env.QA_BROWSER || (process.platform === 'win32' ? 'msedge' : 'chromium') });
  try {
    const context = await createContext(browser, { width: 1448, height: 900 });
    await context.addInitScript(() => {
      const invoke = window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke = async (command, payload, ...rest) => {
        if (command === 'open_external_url') { window.qa.external = payload.url; return; }
        if (command === 'stage_chat_attachment') {
          const info = JSON.parse(decodeURIComponent(rest[0].headers['x-noosphere-attachment']));
          return { received: info.size, attachment: { id: info.id, name: info.name, size: info.size, source_hash: 'b'.repeat(64) } };
        }
        if (command === 'save_workspace') {
          payload = { ...payload, workspace: { ...payload.workspace, project_path: payload.workspace.project_path.replace(/\\/g, '/') } };
        }
        if (command === 'submit_workspace_run' && payload.kind === 'index') {
          const task = await invoke(command, payload, ...rest);
          task.result = { retrieval_ready: true, project_id: 'verified-canonical-root', total_files: 243 };
          return task;
        }
        if (command === 'codelens_project_search') {
          if (payload.query === 'fail') throw new Error('fixture: index unavailable');
          return { results: [{ file: 'src/demo.ts', start_line: 3, end_line: 3, excerpt: 'export function connectKnowledge() {}' }], partial: false };
        }
        if (command === 'codelens_analyze') return { entities: [{ name: 'connectKnowledge', type: 'function', line: 3 }] };
        return invoke(command, payload, ...rest);
      };
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    await page.goto(base + '#/chat');
    const input = page.getByRole('textbox', { name: '输入问题' });
    await page.getByRole('button', { name: '帮我梳理项目结构' }).click();
    await page.waitForFunction(() => document.querySelector('textarea[aria-label="输入问题"]').value === '帮我梳理项目结构');
    await input.evaluate(el => {
      const dt = new DataTransfer(); dt.items.add(new File([new Uint8Array([137,80,78,71])], 'capture.png', { type: 'image/png' }));
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    });
    await page.getByRole('button', { name: '移除附件 capture.png' }).waitFor();
    await page.getByRole('button', { name: '移除附件 capture.png' }).click();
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
    await page.evaluate(() => window.qa.emit(0, { done: true, content: '[资料](https://example.com/)\n\n' + '长消息演示。\n\n'.repeat(110) }));
    await page.getByText('回复已完成', { exact: true }).waitFor();
    await page.evaluate(async () => {
      const { useChatStore } = await window.qa.store();
      const chat = useChatStore.getState(), last = chat.sessions.find(s => s.id === chat.activeId).messages.at(-1);
      chat.updateMessage(chat.activeId, last.id, { contextCount: 1 });
    });
    await page.getByText('回复已完成', { exact: true }).waitFor({ state: 'hidden', timeout: 4000 });
    await page.getByRole('link', { name: '资料' }).click();
    assert.equal(await page.evaluate(() => window.qa.external), 'https://example.com/');
    await context.grantPermissions(['clipboard-read','clipboard-write'], { origin: new URL(base).origin });
    await page.getByRole('button', { name: '复制消息' }).last().click();
    assert.match(await page.evaluate(() => navigator.clipboard.readText()), /example.com/);
    const overlays = await page.evaluate(() => {
      const bounds = s => document.querySelector(s).getBoundingClientRect();
      const scroll = bounds('[aria-label="对话消息"]'), header = bounds('.ns-chat-session-header'), composer = bounds('.ns-chat-input-frame');
      return header.bottom > scroll.top && composer.top < scroll.bottom && composer.bottom <= scroll.bottom + 1;
    });
    assert.equal(overlays, true);
    const remove = page.getByRole('button', { name: /^删除会话 / }).first();
    await remove.click();
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await page.getByRole('link', { name: '资料' }).waitFor({ state: 'attached' });
    await input.fill('测试正在生成时的删除确认');
    await page.getByRole('button', { name: '发送', exact: true }).click();
    await page.waitForFunction(() => window.qa.runs.length === 2);
    await remove.click();
    await page.getByRole('button', { name: '保留会话' }).click();
    await page.getByRole('button', { name: '停止生成' }).waitFor();
    assert.equal(await page.evaluate(() => window.qa.cancels.length), 0);
    await remove.click();
    await page.getByRole('button', { name: '停止并删除' }).click();
    await page.waitForFunction(() => window.qa.cancels.length === 1);
    await page.waitForFunction(async () => !(await window.qa.store()).useChatStore.getState().sessions.length, null, { timeout: 8000 });
    console.log('PASS chat examples, pasted images, Markdown links, copy, dock overlap, scroll follow/detach, settled status, undo and active-run deletion');

    await page.goto(base + '#/codelens');
    await page.getByRole('heading', { name: 'CodeLens', exact: true }).waitFor();
    assert.equal(await page.locator('.ns-section-number').count(), 3);
    const orbit = page.locator('.ns-workspace-signal span');
    assert.equal(await orbit.evaluate(n => getComputedStyle(n).animationName), 'ns-orbit-turn');
    const first = await orbit.evaluate(n => getComputedStyle(n).transform);
    await page.waitForFunction(first => getComputedStyle(document.querySelector('.ns-workspace-signal span')).transform !== first, first);
    await page.getByRole('textbox', { name: '项目目录' }).fill('fixture\\src');
    await page.getByRole('button', { name: '开始索引' }).click();
    await page.getByText('已更新项目索引，可用于对话检索。').waitFor();
    assert.equal(await page.getByRole('textbox', { name: '项目目录' }).inputValue(), 'fixture/src');
    const search = page.getByRole('textbox', { name: '代码检索' });
    await search.fill('connect'); await page.getByRole('button', { name: '搜索', exact: true }).click();
    await page.locator('.ns-record-detail summary').first().click();
    await page.getByText('export function connectKnowledge()', { exact: false }).waitFor();
    assert.equal(await page.locator('.ns-record-detail[open] .ns-detail-body').first().evaluate(n => getComputedStyle(n).animationName), 'ns-panel-enter');
    await page.getByRole('button', { name: '在文件分析中打开' }).click();
    await page.getByRole('button', { name: '分析', exact: true }).click();
    await page.getByRole('button', { name: '第 3 行', exact: true }).waitFor();
    await search.fill('fail'); await page.getByRole('button', { name: '搜索', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: 'fixture: index unavailable' }).waitFor();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await orbit.evaluate(n => getComputedStyle(n).animationName), 'none');
    assert.deepEqual(errors, []);
    console.log('PASS scoped CodeLens search, AST handoff, failure feedback, orbit and reduced motion');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
