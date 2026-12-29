const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { createContext, errors } = require('./ui-regression.cjs');
const base = process.env.QA_URL || 'http://127.0.0.1:1420/';

async function check(browser, width) {
  const context = await createContext(browser, { width, height: width < 600 ? 844 : 800 }, true, 'reduce', 'windows');
  await context.addInitScript(() => {
    if (location.protocol !== 'http:') return;
    localStorage.setItem('noosphere-experience-v1', JSON.stringify({ boot: false, graphics: 'off' }));
    qa.workspaces[0].name = '工作区原名';
    const invoke = window.__TAURI_INTERNALS__.invoke.bind(window.__TAURI_INTERNALS__);
    window.__TAURI_INTERNALS__.invoke = (command, payload) => {
      if (command === 'model_engineering' && payload.request.operation === 'list_models') {
        return Promise.resolve(qa.versionsReady ? { models: [], next_cursor: '' } : {});
      }
      return invoke(command, payload);
    };
  });
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  async function inspect(name) {
    const layout = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth - innerWidth,
      text: document.body.innerText.split('\n').filter(line => /\p{Script=Han}/u.test(line)).slice(0, 12),
    }));
    if (process.env.QA_LANG_SHOTS) {
      console.log(name, layout);
      await page.screenshot({ path: path.join(process.env.QA_LANG_SHOTS, name + '-' + width + '.png'), animations: 'disabled' });
    }
    assert.equal(layout.overflow, 0);
  }
  try {
    await page.goto(base + '#/settings');
    const select = page.locator('#interface-language');
    await select.waitFor();
    assert.equal(await select.inputValue(), 'zh-CN');
    await page.evaluate(() => { window.qa.noReload = true; });
    await select.selectOption('en');
    await page.getByRole('heading', { level: 1, name: 'Settings', exact: true }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.lang), 'en');
    assert.equal(await page.evaluate(() => window.qa.noReload), true);
    await inspect('settings');
    await page.reload();
    await page.getByRole('heading', { level: 1, name: 'Settings', exact: true }).waitFor();
    assert.equal(await select.inputValue(), 'en');
    await page.goto(base + '#/models/api');
    const warning = page.getByRole('alert').filter({ hasText: 'Could not load model versions' });
    await warning.waitFor();
    await page.getByRole('button', { name: 'Manual setup', exact: true }).click();
    await page.getByRole('dialog').getByLabel('Model ID', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    await page.evaluate(() => { qa.versionsReady = true; });
    await warning.getByRole('button', { name: 'Retry', exact: true }).click();
    await warning.waitFor({ state: 'detached' });
    await inspect('api');
    await page.goto(base + '#/home');
    await page.getByRole('heading', { level: 1, name: 'Projects', exact: true }).waitFor();
    await page.locator('[data-project-row="local"]').waitFor();
    await inspect('home');
    await page.locator('[data-project-row="local"]').press('Enter');
    const input = page.getByRole('textbox', { name: 'Message', exact: true });
    await input.waitFor();
    await inspect('chat');
    await page.getByRole('button', { name: 'Collaborate', exact: true }).click();
    await page.getByLabel('Collaboration mode', { exact: true }).waitFor();
    await inspect('team');
    await page.getByRole('button', { name: 'Turn off collaboration' }).click();
    await input.fill('设置');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await page.waitForFunction(() => qa.runs.length === 1);
    assert.equal(await page.evaluate(() => qa.runs[0].messages.at(-1).content), '设置');
    await page.evaluate(() => qa.emit(0, { done: true, content: '模型连接' }));
    await page.locator('.ns-answer-prose').getByText('模型连接', { exact: true }).waitFor();
    await input.fill('Continue while changing language');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await page.waitForFunction(() => qa.runs.length === 2);
    await page.evaluate(() => qa.emit(1, { token: 'Draft in progress' }));
    await page.getByText('Draft in progress', { exact: true }).waitFor();
    await input.focus();
    await page.keyboard.press('Control+k');
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    await palette.waitFor();
    await inspect('commands');
    await palette.getByRole('combobox').fill('Open settings');
    await palette.getByRole('option', { name: /Open settings/ }).first().waitFor();
    await page.keyboard.press('Enter');
    await select.waitFor();
    await select.selectOption('zh-CN');
    await page.getByRole('heading', { level: 1, name: '设置', exact: true }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.lang), 'zh-CN');
    await page.evaluate(() => qa.emit(1, { done: true, content: 'Original response · 未翻译' }));
    await page.goto(base + '#/chat');
    await page.locator('.ns-answer-prose').getByText('Original response · 未翻译', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => qa.runs.length), 2);
    console.log('PASS English switch, persistence, project, composer, roles, original messages and active stream on Chinese restore at', width);
  } catch (error) {
    console.error((await page.locator('body').innerText()).slice(-1000));
    throw error;
  } finally { await context.close(); }
}
(async () => {
  const browser = await chromium.launch({ channel: process.env.QA_BROWSER || 'chromium' });
  try {
    for (const width of [1280, 390]) await check(browser, width);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
})().catch(error => { console.error(error, errors); process.exitCode = 1; });
