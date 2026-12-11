// The archive and fallback keep their dark palette under either OS color preference.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { createContext, errors } = require('./ui-regression.cjs');

const base = process.env.QA_URL || 'http://127.0.0.1:1420/';
const output = process.env.QA_OUTPUT || path.join(os.tmpdir(), 'noosphere-archive-theme');
const legacyProject = 'archive-theme-second';
const readyCanvas = '[data-project-wall][data-state="ready"] [data-loaded="true"] canvas';

async function setup(browser, viewport, settings, legacyTheme, reducedMotion) {
  const context = await createContext(browser, viewport, true, reducedMotion);
  await context.addInitScript(async ({ settings, legacyTheme, legacyProject }) => {
    if (!/^https?:$/.test(location.protocol)) return;
    if (!window.qa) {
      await new Promise(resolve => window.addEventListener('noosphere-qa-fixture-ready', resolve, { once: true }));
    }
    localStorage.setItem('noosphere-theme', legacyTheme);
    localStorage.setItem('noosphere-experience-v1', JSON.stringify(settings));
    const [first] = window.qa.workspaces;
    window.qa.workspaces.push({
      ...first, id: legacyProject, name: '发布手册', project_path: 'fixture-release-handbook',
    });
  }, { settings, legacyTheme, legacyProject });
  return context;
}

async function setOsTheme(page, colorScheme) {
  await page.emulateMedia({ colorScheme });
  await page.waitForFunction(scheme => matchMedia('(prefers-color-scheme: ' + scheme + ')').matches, colorScheme);
}

async function assertDark(page) {
  assert.deepEqual(await page.locator('html').evaluate(root => ({
    dark: root.classList.contains('dark'),
    light: root.classList.contains('light'),
    theme: root.dataset.theme,
    scheme: getComputedStyle(root).colorScheme,
    archiveScheme: getComputedStyle(root).getPropertyValue('--notebook-color-scheme').trim(),
  })), { dark: true, light: false, theme: 'dark', scheme: 'dark', archiveScheme: 'dark' });
}

async function verifyDesktop(browser) {
  const context = await setup(browser, { width: 1280, height: 800 }, { boot: false, graphics: 'low' }, 'system');
  try {
    if (process.env.QA_ARCHIVE_GPU !== 'native') {
      await context.addInitScript(() => Object.defineProperty(window, 'devicePixelRatio', { value: 0.4 }));
    }
    const page = await context.newPage();
    await setOsTheme(page, 'light');
    await page.goto(base + '#/home');
    const scene = page.locator(readyCanvas);
    // Low graphics can stop submitting frames as soon as the canvas is ready.
    await page.waitForFunction(selector => document.querySelector(selector) !== null, readyCanvas,
      { polling: 50, timeout: 60000 });
    assert.equal(await scene.isVisible(), true);
    const canvas = await scene.elementHandle();
    const index = page.getByRole('heading', { name: '项目', exact: true, level: 1 });
    const { x } = await index.boundingBox();
    const rows = page.getByRole('list', { name: '最近项目' });
    await assertDark(page);

    for (const [scheme, project] of [['dark', '发布手册'], ['light', '本地工作区']]) {
      await setOsTheme(page, scheme);
      await assertDark(page);
      const row = rows.getByRole('button', { name: new RegExp('^' + project) });
      await row.press('Space');
      assert.equal(await row.getAttribute('aria-pressed'), 'true');
      assert.equal(await canvas.evaluate(element => element.isConnected), true,
        'The current archive canvas survives an OS color change');
      assert.equal((await index.boundingBox()).x, x);
      if (process.env.QA_ARCHIVE_SCREENSHOTS) {
        await page.screenshot({ path: path.join(output, 'archive-os-' + scheme + '.png'), animations: 'disabled' });
      }
    }

    for (const [from, to, still] of [['低画质', '高画质', 'false'], ['高画质', '低画质', 'true']]) {
      await page.getByRole('button', { name: '档案画质：' + from, exact: true }).press('Enter');
      await page.getByRole('menuitemcheckbox', { name: to, exact: true }).press('Enter');
      await scene.waitFor();
      assert.equal(await canvas.evaluate(element => element.isConnected && element.parentElement.dataset.static), still);
      assert.equal(await page.locator('[data-archive-fallback]').count(), 0);
    }

    await page.getByRole('button', { name: '档案画质：低画质', exact: true }).press('Enter');
    await page.getByRole('menuitemcheckbox', { name: '静态图', exact: true }).press('Enter');
    const fallback = page.locator('[data-project-wall][data-state="fallback"] [data-archive-fallback="dark"]');
    await fallback.evaluate(image => image.decode());
    assert.ok(await fallback.evaluate(image => image.naturalWidth >= 2560 && image.naturalHeight >= 1600),
      'the archive fallback has a high-resolution source');
    assert.equal(await page.locator('canvas').count(), 0);
    const source = await fallback.getAttribute('src');
    await setOsTheme(page, 'dark');
    await assertDark(page);
    assert.equal(await fallback.getAttribute('src'), source);
    await page.screenshot({ path: path.join(output, 'archive-dark-fallback.png'), animations: 'disabled' });

    const selected = rows.locator('[data-project-row="' + legacyProject + '"]');
    await selected.press('Enter');
    await page.waitForURL(base + '#/chat');
    await page.getByRole('banner').getByRole('button', { name: '切换项目：发布手册', exact: true }).waitFor();
    await page.getByRole('button', { name: '打开命令面板', exact: true }).click();
    const palette = page.getByRole('dialog', { name: '命令面板', exact: true });
    const search = palette.getByRole('combobox', { name: '搜索命令和项目内容' });
    await search.fill('记忆');
    await palette.getByRole('option', { name: '记忆', exact: true }).waitFor();
    await search.fill('代码');
    await palette.getByRole('option', { name: '资料', exact: true }).click();
    await page.waitForURL(base + '#/chat/sources');
    await page.getByRole('heading', { name: '资料', exact: true }).waitFor();
    assert.equal(await page.locator('canvas').count(), 0);

    await page.keyboard.press('Control+Shift+O');
    await page.waitForURL(base + '#/home');
    await page.locator('[data-project-row="' + legacyProject + '"][aria-pressed="true"]').waitFor();
    await assertDark(page);
    await fallback.waitFor();
    console.log('PASS dark palette, canvas and layout under both OS preferences, command navigation and dark fallback');
  } finally { await context.close(); }
}

async function verifyCompact(browser) {
  const context = await setup(browser, { width: 390, height: 844 },
    { boot: true, graphics: 'high', motion: 'off', glass: 'solid' }, 'light', 'reduce');
  try {
    const page = await context.newPage();
    await setOsTheme(page, 'light');
    await page.goto(base + '#/home');
    const row = page.locator('[data-project-row="local"]');
    await row.waitFor();
    await page.locator('[data-startup-curtain]').waitFor({ state: 'detached' });
    await assertDark(page);
    assert.equal(await page.locator('html').getAttribute('data-motion'), 'off');
    assert.equal(await page.locator('html').getAttribute('data-glass'), 'solid');
    assert.equal(await page.locator('canvas').count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await row.press('Enter');
    await page.waitForURL(base + '#/chat');
    await page.getByRole('textbox', { name: '输入问题', exact: true }).waitFor();
    await assertDark(page);
    console.log('PASS legacy light preference, compact layout and direct keyboard entry with motion off');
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
    await verifyDesktop(browser);
    await verifyCompact(browser);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
