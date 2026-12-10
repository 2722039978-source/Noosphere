// Windows Edge renders the actual archive scene. Only backend IPC uses fixtures.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { createContext, errors } = require('./ui-regression.cjs');
const base = process.env.QA_URL || 'http://127.0.0.1:1420/';
const output = process.env.QA_OUTPUT || path.join(os.tmpdir(), 'noosphere-feature-intro');

async function setup(browser, size, preferences, motion = 'no-preference') {
  const context = await createContext(browser, size, true, motion);
  await context.addInitScript(settings => {
    if (location.protocol === 'http:') localStorage.setItem('noosphere-experience-v1', JSON.stringify(settings));
  }, preferences);
  const page = await context.newPage();
  await page.goto(base + '#/home');
  return { context, page };
}

(async () => {
  fs.mkdirSync(output, { recursive: true });
  const browser = await chromium.launch({ channel: process.env.QA_BROWSER || 'msedge', headless: true });
  try {
    const { context, page } = await setup(browser, { width: 1280, height: 800 }, { graphics: 'high', boot: false });
    await page.getByRole('heading', { name: '功能介绍', exact: true }).waitFor();
    const scene = page.locator('.ns-full-scene[data-loaded="true"] canvas');
    await scene.waitFor({ timeout: 45000 });
    assert.equal(await page.evaluate(() => document.elementFromPoint(innerWidth * .25, innerHeight * .45)?.tagName), 'CANVAS');
    assert.equal(await page.getByRole('navigation', { name: '功能列表' }).getByRole('button').count(), 5);
    await page.getByRole('button', { name: '选择对话与任务' }).focus();
    await page.keyboard.press('ArrowRight');
    const codeFeature = page.getByRole('button', { name: '选择代码分析' });
    assert.equal(await codeFeature.getAttribute('aria-pressed'), 'true');
    await page.getByRole('button', { name: '展开三维预览' }).click();
    await page.locator('.ns-archive-app.is-inspecting').waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: '展开三维预览' }).waitFor();
    await page.screenshot({ path: path.join(output, 'feature-intro-animated.png'), animations: 'disabled' });
    await page.getByRole('link', { name: '打开代码分析', exact: true }).click();
    await page.locator('.ns-archive-app.is-departing').waitFor();
    await page.waitForURL('**/#/codelens');
    await page.getByRole('heading', { name: 'CodeLens', exact: true }).waitFor();
    assert.equal(await page.locator('.ns-full-scene').count(), 0);
    await page.goBack();
    await page.locator('.ns-return-stage[data-phase="idle"] .ns-archive-app').waitFor();
    assert.equal(await codeFeature.getAttribute('aria-pressed'), 'true');
    await context.close();
    console.log('PASS animated scene, scene input, keyboard selection, preview, route handoff and return');

    const compact = await setup(browser, { width: 390, height: 844 }, { graphics: 'high', boot: true }, 'reduce');
    await compact.page.locator('.ns-static-orbits').waitFor();
    assert.equal(await compact.page.locator('canvas, .ns-boot').count(), 0);
    assert.equal(await compact.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await compact.page.screenshot({ path: path.join(output, 'feature-intro-compact.png'), animations: 'disabled' });
    await compact.page.getByRole('button', { name: '搜索功能', exact: true }).click();
    const search = compact.page.getByRole('dialog', { name: '搜索功能', exact: true });
    await search.getByRole('textbox', { name: '搜索功能', exact: true }).fill('记忆');
    await search.getByRole('link', { name: /项目记忆/ }).click();
    await compact.page.waitForURL('**/#/nebula');
    assert.equal(await compact.page.locator('.ns-dossier-handoff').count(), 0);
    await compact.context.close();
    console.log('PASS reduced-motion layout, small viewport, function search and direct navigation');

    const boot = await setup(browser, { width: 900, height: 600 }, { graphics: 'off', boot: true });
    await boot.page.getByRole('dialog', { name: '工作台启动' }).waitFor();
    await boot.page.keyboard.press('Escape');
    await boot.page.getByRole('dialog', { name: '工作台启动' }).waitFor({ state: 'detached' });
    await boot.page.getByRole('heading', { name: '功能介绍', exact: true }).waitFor();
    assert.equal(await boot.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.deepEqual(errors, []);
    await boot.context.close();
    console.log('PASS startup animation keyboard exit and minimum desktop viewport');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
