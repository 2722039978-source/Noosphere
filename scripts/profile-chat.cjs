// Development-only React instrumentation. No profiler or counters in release builds.
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const root = path.resolve(__dirname, '../frontend');
const frontend = createRequire(path.join(root, 'package.json'));
const { chromium } = frontend('playwright');
const { createContext, errors } = require('../frontend/tests/ui-regression.cjs');

const profile = {
  name: 'qa-chat-commits',
  enforce: 'pre',
  transform(source, id) {
    if (!id.endsWith('/features/chat/ChatPage.tsx')) return;
    return `import { Profiler } from 'react';
      function record(id, phase, duration) { window.qa.commits?.push([id, phase, duration]); }
    ` + source
      .replace('<MessageBubble key={message.id}', '<Profiler key={message.id} id={message.id} onRender={record}><MessageBubble')
      .replace('reviewedActions: message.reviewedActions }) : undefined} />', 'reviewedActions: message.reviewedActions }) : undefined} /></Profiler>')
      .replace('<ChatInput key=', '<Profiler id="composer" onRender={record}><ChatInput key=')
      .replace('void cancelGeneration(); }} />', 'void cancelGeneration(); }} /></Profiler>');
  },
};

async function main() {
  const vitePath = path.dirname(frontend.resolve('vite/package.json'));
  const { createServer } = await import(pathToFileURL(path.join(vitePath, 'dist/node/index.js')).href);
  const server = await createServer({ root, plugins: [profile],
    server: { host: '127.0.0.1', strictPort: false, hmr: false, watch: null } });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch({ channel: process.env.QA_BROWSER || 'chromium' });
    const context = await createContext(browser, { width: 1440, height: 930 });
    const page = await context.newPage();
    await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/#/chat');
    const input = page.getByRole('textbox', { name: '输入问题', exact: true });
    for (let i = 0; i < 4; i++) {
      await input.fill('合成资料' + i);
      await page.getByRole('button', { name: '发送', exact: true }).click();
      await page.waitForFunction(i => qa.runs.length === i + 1, i);
      await page.evaluate(i => qa.emit(i, { token: '开始' + i }), i);
      await page.getByText('开始' + i, { exact: true }).waitFor();
      if (i) {
        const result = await page.evaluate(async i => {
          const state = (await qa.store()).useChatStore.getState();
          const messages = state.sessions.find(s => s.id === state.activeId).messages;
          const current = messages.at(-1).id;
          qa.commits = [];
          for (let j = 0; j < 100; j++) {
            qa.emit(i, { token: '段落' + j + '。' });
            await new Promise(resolve => setTimeout(resolve, 8));
          }
          const commits = qa.commits;
          qa.commits = null;
          return { messages: messages.length, active: commits.filter(([id]) => id === current).length,
            composer: commits.filter(([id]) => id === 'composer').length,
            history: commits.filter(([id]) => id !== current && id !== 'composer').length };
        }, i);
        console.log('100 deltas', result);
        assert.ok(result.active > 0 && result.active < 100);
        assert.equal(result.history, 0);
        assert.equal(result.composer, 0);
      }
      await page.evaluate(i => qa.emit(i, { done: true, content: '完整回答' + i }), i);
      await page.getByText('完整回答' + i, { exact: true }).waitFor();
    }
    assert.deepEqual(errors, []);
  } finally {
    try { await browser?.close(); } finally { await server.close(); }
  }
}
main().catch(error => { console.error(error, errors); process.exitCode = 1; });
