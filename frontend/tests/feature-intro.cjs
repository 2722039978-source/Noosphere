// Playwright exercises the real archive renderer and synthetic Tauri IPC.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { createContext, errors } = require('./ui-regression.cjs');

const base = process.env.QA_URL || 'http://127.0.0.1:1420/';
const output = process.env.QA_OUTPUT || path.join(os.tmpdir(), 'noosphere-feature-intro');
const sourcesProject = 'archive-sources';

async function setup(browser, viewport, settings, reducedMotion) {
  const context = await createContext(browser, viewport, true, reducedMotion);
  await context.addInitScript(({ settings, sourcesProject }) => {
    if (!/^https?:$/.test(location.protocol)) return;
    localStorage.setItem('noosphere-experience-v1', JSON.stringify(settings));
    window.qa.workspaces.push({
      ...window.qa.workspaces[0], id: sourcesProject, name: '资料索引', project_path: 'fixture-source-index',
    });
  }, { settings, sourcesProject });
  return context;
}

async function verifyArchivePreview(browser) {
  const context = await setup(browser, { width: 1280, height: 800 }, { graphics: 'low', boot: false }, 'reduce');
  try {
    if (process.env.QA_ARCHIVE_GPU !== 'native') {
      await context.addInitScript(() => {
        // SwiftShader can stop delivering compositor callbacks while headless.
        // Keep the real renderer and CSS layout while controlling its test frame clock and buffer size.
        window.requestAnimationFrame = callback => setTimeout(() => callback(performance.now()), 16);
        window.cancelAnimationFrame = clearTimeout;
        Object.defineProperty(window, 'devicePixelRatio', { value: 0.6 });
      });
    }
    const page = await context.newPage();
    await page.goto(base + '#/home');
    await page.getByRole('heading', { name: '项目', exact: true, level: 1 }).waitFor();
    assert.equal(await page.locator('vite-error-overlay').count(), 0);
    const scene = page.locator('[data-project-wall][data-state="ready"] [data-loaded="true"]');
    const canvas = scene.locator('canvas');
    await canvas.waitFor({ timeout: 60000 });
    assert.equal(await scene.getAttribute('data-static'), 'true');
    const target = await canvas.evaluate(element => {
      const box = element.getBoundingClientRect();
      const x = box.left + box.width * 0.72;
      const y = box.top + box.height * 0.46;
      return { x, y, receivesPointer: document.elementFromPoint(x, y) === element };
    });
    assert.equal(target.receivesPointer, true);

    const rows = page.getByRole('list', { name: '最近项目' }).getByRole('button');
    assert.equal(await rows.count(), 2);
    const selected = page.locator('[data-project-row="' + sourcesProject + '"]');
    await page.locator('[data-project-row="local"]').press('ArrowDown');
    await page.waitForFunction(id => document.activeElement?.dataset.projectRow === id &&
      document.activeElement.getAttribute('aria-pressed') === 'true', sourcesProject, { polling: 50 });

    const controls = page.getByRole('group', { name: '档案控制台' });
    const inspect = controls.getByRole('button', { name: '检视', exact: true });
    await inspect.press('Enter');
    assert.equal(await controls.getByRole('button', { name: '收回', exact: true }).getAttribute('aria-pressed'), 'true');
    await page.locator('[data-project-wall] [data-inspection="ready"]').waitFor({ timeout: 60000 });
    await page.mouse.move(target.x, target.y);
    await page.waitForFunction(() => document.querySelector('[data-project-wall] canvas')?.style.cursor === 'grab',
      null, { polling: 50 });
    await page.mouse.down();
    assert.equal(await canvas.evaluate(element => element.style.cursor), 'grabbing');
    await page.mouse.move(target.x + 44, target.y + 15, { steps: 3 });
    await page.mouse.up();
    assert.equal(await selected.getAttribute('aria-pressed'), 'true');
    const zoomIn = controls.getByRole('button', { name: '放大', exact: true });
    const zoomOut = controls.getByRole('button', { name: '缩小', exact: true });
    const reset = controls.getByRole('button', { name: '复位视角', exact: true });
    assert.equal(await zoomOut.isDisabled(), true);
    await zoomIn.press('Enter');
    await reset.filter({ hasText: '120%' }).waitFor();
    for (let i = 0; i < 4; i++) await page.keyboard.press('=');
    await reset.filter({ hasText: '240%' }).waitFor();
    assert.equal(await zoomIn.isDisabled(), true);
    await page.keyboard.down('Shift');
    await page.mouse.down();
    await page.mouse.move(target.x - 55, target.y + 50, { steps: 3 });
    await page.mouse.up();
    await page.keyboard.up('Shift');
    await page.keyboard.press('-');
    await reset.filter({ hasText: '190%' }).waitFor();
    await page.keyboard.press('0');
    await reset.filter({ hasText: '100%' }).waitFor();
    assert.equal(await zoomOut.isDisabled(), true);
    assert.equal(await selected.getAttribute('aria-pressed'), 'true');
    await page.keyboard.press('Escape');
    await inspect.waitFor();
    assert.equal(await inspect.getAttribute('aria-pressed'), 'false');
    if (process.env.QA_ARCHIVE_SCREENSHOTS) {
      await page.screenshot({ path: path.join(output, 'archive-preview-desktop.png'), animations: 'disabled', timeout: 60000 });
    }

    await selected.press('Enter');
    await page.waitForURL(base + '#/chat');
    const titlebar = page.getByRole('banner');
    await titlebar.getByRole('button', { name: '切换项目：资料索引', exact: true }).waitFor();
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '输入问题', null, { polling: 50 });
    const inspectorTrigger = titlebar.getByRole('button', { name: '打开检查器', exact: true });
    await inspectorTrigger.press('Enter');
    const inspector = page.getByRole('complementary', { name: '检查器', exact: true });
    await inspector.getByRole('heading', { name: '检查器', exact: true }).waitFor();
    await page.waitForFunction(() => document.activeElement?.hasAttribute('data-inspector-heading'), null, { polling: 50 });
    await page.keyboard.press('Escape');
    await inspector.waitFor({ state: 'detached' });
    await inspectorTrigger.and(page.locator(':focus')).waitFor();

    await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '资料', exact: true }).press('Enter');
    await page.waitForURL(base + '#/chat/sources');
    await page.getByRole('heading', { name: '资料', exact: true }).waitFor();
    assert.equal(await page.locator('[data-project-wall] canvas').count(), 0);
    await page.goBack();
    await page.waitForURL(base + '#/chat');
    await page.goBack();
    await page.waitForURL(base + '#/home');
    await page.locator('[data-project-row="' + sourcesProject + '"][aria-pressed="true"]').waitFor();
    console.log('PASS real 3D inspection and drag, keyboard selection, workspace inspector and Sources return');
  } finally { await context.close(); }
}

async function verifyCompact(browser) {
  const context = await setup(browser, { width: 390, height: 844 }, { graphics: 'high', boot: false }, 'reduce');
  try {
    const page = await context.newPage();
    await page.goto(base + '#/home');
    await page.getByRole('list', { name: '最近项目' }).waitFor();
    assert.equal(await page.locator('[data-project-wall]').isVisible(), false);
    assert.equal(await page.locator('canvas, [data-startup-curtain]').count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.screenshot({ path: path.join(output, 'archive-preview-compact.png'), animations: 'disabled' });

    await page.keyboard.press('Control+K');
    const palette = page.getByRole('dialog', { name: '命令面板', exact: true });
    const search = palette.getByRole('combobox', { name: '搜索命令和项目内容' });
    await search.fill('记忆');
    await palette.getByRole('option', { name: '记忆', exact: true }).waitFor();
    await search.press('Enter');
    await page.waitForURL(base + '#/chat/memory');
    await page.getByRole('heading', { name: '记忆', exact: true }).waitFor();
    assert.equal(await page.locator('[data-workspace-handoff]').count(), 0);
    console.log('PASS compact archive and keyboard command search with reduced motion');
  } finally { await context.close(); }
}

async function verifyStartup(browser) {
  const context = await setup(browser, { width: 900, height: 600 }, { graphics: 'off', boot: true });
  try {
    await context.addInitScript(() => {
      if (!/^https?:$/.test(location.protocol)) return;
      const { invoke } = window.__TAURI_INTERNALS__;
      const release = new Promise(resolve => { window.releaseStartupModels = resolve; });
      window.__TAURI_INTERNALS__.invoke = async (command, payload) => {
        if (command === 'get_models') await release;
        return invoke(command, payload);
      };
    });
    const page = await context.newPage();
    await page.goto(base + '#/home');
    const curtain = page.getByRole('status', { name: '正在准备 Noosphere 工作台', exact: true });
    const progress = curtain.getByRole('list', { name: '启动进度' });
    await progress.getByText('已连接', { exact: true }).waitFor();
    await progress.getByText('已加载', { exact: true }).waitFor();
    await progress.getByText('同步本地与 API 模型…', { exact: true }).waitFor();
    assert.equal(await curtain.getAttribute('data-state'), 'holding');
    assert.equal(await curtain.getAttribute('data-archive-layout'), 'wave');
    assert.equal(await progress.getByRole('listitem').count(), 3);
    assert.equal(await curtain.getByRole('button', { name: '直接进入', exact: true }).count(), 0);

    await page.evaluate(() => window.releaseStartupModels());
    await page.locator('[data-startup-curtain][data-state="revealing"]').getByText('100%', { exact: true }).waitFor();
    await curtain.waitFor({ state: 'detached' });
    const modes = page.getByRole('group', { name: '档案排列' });
    const cover = page.locator('.ns-archive-masthead');
    const graphic = locator => locator.evaluate(node => getComputedStyle(node, '::after').backgroundImage);
    assert.match(await graphic(cover), /archive-wave\.webp/);
    await modes.getByRole('button', { name: '莫比乌斯环', exact: true }).click();
    assert.match(await graphic(cover), /archive-fallback-dark\.webp/);
    await page.setViewportSize({ width: 1280, height: 800 });
    // Reopen the curtain with a saved arrangement, then with an unknown preference.
    for (const [choice, expected, file] of [
      ['mobius', 'mobius', 'archive-fallback-dark.webp'], ['unknown', 'wave', 'archive-wave.webp'],
    ]) {
      if (choice === 'unknown') await page.evaluate(() => localStorage.setItem('noosphere-archive-layout-v1', 'unknown'));
      await page.reload();
      await progress.getByText('同步本地与 API 模型…', { exact: true }).waitFor();
      assert.equal(await curtain.getAttribute('data-archive-layout'), expected);
      assert.ok((await graphic(curtain)).includes(file));
      await page.evaluate(() => window.releaseStartupModels());
      await curtain.waitFor({ state: 'detached' });
      assert.equal(await page.locator('main[data-archive-layout]').getAttribute('data-archive-layout'), expected);
      assert.ok((await page.locator('img[data-archive-fallback]').getAttribute('src')).endsWith(file));
    }
    await page.setViewportSize({ width: 900, height: 600 });
    await page.getByRole('button', { name: '进入工作区', exact: true }).click();
    await page.waitForURL(base + '#/chat');
    await page.getByRole('textbox', { name: '输入问题', exact: true }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    console.log('PASS startup waits for model readiness, reveals at 100%, and fits the minimum desktop viewport');
  } finally { await context.close(); }
}

(async () => {
  fs.mkdirSync(output, { recursive: true });
  const browser = await chromium.launch({
    channel: process.env.QA_BROWSER || 'msedge',
    headless: true,
    args: process.env.QA_ARCHIVE_GPU === 'native' ? [] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  try {
    await verifyArchivePreview(browser);
    await verifyCompact(browser);
    await verifyStartup(browser);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
