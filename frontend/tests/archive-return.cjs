// Playwright uses isolated project records and exercises the real archive routes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { createContext, errors } = require('./ui-regression.cjs');

const base = process.env.QA_URL || 'http://127.0.0.1:1420/';
const output = process.env.QA_OUTPUT || path.join(os.tmpdir(), 'noosphere-archive-return');
const archiveModule = /\/src\/features\/home\/ArchiveCanvas\.tsx(?:\?|$)/;
const projectId = 'archive-return-second';
const projectName = '发布记录';
const curtain = '[data-startup-curtain]';
const returnFade = '[data-archive-return-fade]';

async function setup(browser, viewport, preferences, activeProject) {
  const context = await createContext(browser, viewport);
  await context.addInitScript(({ preferences, activeProject, projectId, projectName }) => {
    if (!/^https?:$/.test(location.protocol)) return;
    const [first] = window.qa.workspaces;
    window.qa.workspaces.push({ ...first, id: projectId, name: projectName, project_path: 'fixture-release-records' });
    localStorage.setItem('noosphere-experience-v1', JSON.stringify(preferences));
    localStorage.setItem('noosphere-project-opened-at-v1', JSON.stringify({ local: '2026-12-10T18:04:00Z' }));
    if (activeProject) {
      localStorage.setItem('noosphere-workspace-v1', JSON.stringify({
        state: { activeId: activeProject, recentProjectIds: [activeProject], lastChatByWorkspace: {} }, version: 0,
      }));
    }

    const seen = new WeakSet();
    window.qaArchiveReturn = { curtains: 0, fades: [] };
    new MutationObserver(() => {
      const cover = document.querySelector('[data-startup-curtain]');
      if (cover && !seen.has(cover)) {
        seen.add(cover);
        window.qaArchiveReturn.curtains++;
      }
      const fade = document.querySelector('[data-archive-return-fade]');
      if (fade && !seen.has(fade)) {
        seen.add(fade);
        window.qaArchiveReturn.fades.push(getComputedStyle(fade).pointerEvents);
      }
    }).observe(document, { subtree: true, childList: true });
  }, { preferences, activeProject, projectId, projectName });
  return context;
}

async function holdArchiveModule(page) {
  let release;
  const delivered = new Promise(resolve => { release = resolve; });
  await page.route(archiveModule, async route => {
    await delivered;
    const response = await route.fetch();
    const source = await response.text();
    await route.fulfill({ response, body: source + '\nwindow.qaArchiveModuleLoaded = true;\n' });
  });
  return release;
}

function row(page, id = projectId) {
  return page.locator('[data-project-row="' + id + '"]');
}

async function assertRestoredProject(page, fadeCount) {
  await page.waitForURL(base + '#/home');
  await page.waitForFunction(id => {
    const selected = document.querySelector('[data-project-row][aria-pressed="true"]');
    return selected?.dataset.projectRow === id && document.activeElement === selected;
  }, projectId);
  assert.equal(await page.locator(curtain).count(), 0);
  assert.deepEqual(await page.evaluate(() => window.qaArchiveReturn.fades), Array(fadeCount).fill('none'));
}

async function verifyDesktopReturn(browser) {
  const context = await setup(browser, { width: 1440, height: 960 }, { boot: true, graphics: 'high' }, projectId);
  const page = await context.newPage();
  const release = await holdArchiveModule(page);
  try {
    await page.goto(base + '#/chat/sources');
    await page.getByRole('heading', { name: '资料', exact: true }).waitFor();
    await page.locator(curtain).waitFor({ state: 'detached' });
    await page.getByRole('banner').getByRole('button', { name: '切换项目：' + projectName, exact: true }).waitFor();
    await Promise.all([
      page.waitForRequest(archiveModule),
      page.keyboard.press('Control+Shift+O'),
    ]);
    await assertRestoredProject(page, 1);
    assert.equal(await page.getByRole('list', { name: '最近项目' }).getByRole('button').first()
      .getAttribute('data-project-row'), 'local', 'Return selects the active project even when another one is more recent');
    await page.locator('[data-project-wall][data-state="pending"]').waitFor();
    await page.locator('main[data-archive-transition="returning"]').waitFor();
    await page.locator(returnFade).waitFor({ state: 'detached' });
    await page.screenshot({ path: path.join(output, 'returned-home.png'), animations: 'disabled' });
    console.log('PASS keyboard return restores and focuses the active project while its canvas loads');

    await row(page).press('Enter');
    await page.waitForURL(base + '#/chat');
    await page.getByRole('textbox', { name: '输入问题', exact: true }).waitFor();
    await page.goBack();
    // This history entry already faded on the keyboard return.
    await assertRestoredProject(page, 1);
    await page.locator('main[data-archive-transition="returning"]').waitFor();
    await page.locator(returnFade).waitFor({ state: 'detached' });
    console.log('PASS browser history restores the same project without replaying startup');

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await row(page).press('Enter');
    await page.waitForURL(base + '#/chat');
    await page.getByRole('textbox', { name: '输入问题', exact: true }).waitFor();
    await page.keyboard.press('Control+Shift+O');
    await assertRestoredProject(page, 2);
    assert.equal(await page.locator('main[data-archive-transition]').getAttribute('data-archive-transition'), 'idle');
    await page.locator(returnFade).waitFor({ state: 'detached' });
    console.log('PASS reduced-motion return skips the cassette travel');

    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await row(page).press('Enter');
    await page.waitForURL(base + '#/chat');
    await page.getByRole('textbox', { name: '输入问题', exact: true }).waitFor();
    await page.keyboard.press('Control+Shift+O');
    await assertRestoredProject(page, 3);
    await page.evaluate(() => { location.hash = '#/chat/memory'; });
    await page.getByRole('heading', { name: '记忆', exact: true }).waitFor();
    release();
    await page.waitForFunction(() => window.qaArchiveModuleLoaded === true);
    assert.equal(page.url(), base + '#/chat/memory');
    assert.equal(await page.locator('[data-project-wall], [data-archive-return-fade], [data-startup-curtain]').count(), 0);
    assert.equal(await page.evaluate(() => window.qaArchiveReturn.curtains), 1);
    console.log('PASS later navigation wins when a pending archive module finishes');
  } finally {
    release();
    await page.unrouteAll({ behavior: 'wait' });
    await context.close();
  }
}

async function verifyCompactReturn(browser) {
  const context = await setup(browser, { width: 390, height: 844 }, { boot: false, graphics: 'high' });
  try {
    await context.addInitScript(() => {
      if (!/^https?:$/.test(location.protocol)) return;
      const { invoke } = window.__TAURI_INTERNALS__;
      window.__TAURI_INTERNALS__.invoke = async (command, payload) => {
        if (command === 'model_engineering' && payload.request.operation === 'list_models') {
          return { models: [], next_cursor: '' };
        }
        if (command === 'model_engineering' && payload.request.operation === 'environment') {
          return { environment: null };
        }
        return invoke(command, payload);
      };
    });
    const page = await context.newPage();
    await page.goto(base + '#/home');
    await row(page, 'local').waitFor();
    await page.goto(base + '#/models/api');
    await page.getByRole('button', { name: '手动配置', exact: true }).click();
    await page.getByLabel('模型 ID', { exact: true }).fill('Unsaved fixture');
    // Browser history remains available while the nested dialog traps keyboard focus.
    await page.goBack();
    await page.waitForURL(base + '#/home');
    await page.locator('[data-project-row="local"][aria-pressed="true"]').waitFor();
    assert.equal(await page.getByRole('dialog').count(), 0);
    assert.equal(await page.locator('canvas').count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.screenshot({ path: path.join(output, 'returned-compact.png'), animations: 'disabled' });
    console.log('PASS browser history leaves an unsaved model dialog and restores the compact archive');
  } finally { await context.close(); }
}

async function verifyGpuFallback(browser) {
  const context = await setup(browser, { width: 1280, height: 800 }, { boot: false, graphics: 'high' }, projectId);
  try {
    await context.addInitScript(() => {
      const getContext = HTMLCanvasElement.prototype.getContext;
      window.qaGpuAttempts = 0;
      HTMLCanvasElement.prototype.getContext = function (type, ...options) {
        if (type.includes('webgl')) {
          window.qaGpuAttempts++;
          throw new Error('fixture: GPU unavailable');
        }
        return getContext.call(this, type, ...options);
      };
    });
    const page = await context.newPage();
    await page.goto(base + '#/chat/memory');
    await page.getByRole('heading', { name: '记忆', exact: true }).waitFor();
    await page.getByRole('banner').getByRole('button', { name: '切换项目：' + projectName, exact: true }).waitFor();
    await page.keyboard.press('Control+Shift+O');
    await assertRestoredProject(page, 1);
    const fallback = page.locator('[data-project-wall][data-state="fallback"] img[data-archive-fallback="dark"]');
    await fallback.evaluate(image => image.decode());
    assert.ok(await page.evaluate(() => window.qaGpuAttempts) > 0);
    assert.equal(await page.locator('canvas, [inert]').count(), 0);
    await page.getByRole('button', { name: '进入工作区', exact: true }).click();
    await page.waitForURL(base + '#/chat');
    await page.getByRole('banner').getByRole('button', { name: '切换项目：' + projectName, exact: true }).waitFor();
    console.log('PASS unavailable GPU leaves the dark fallback and selected project usable');
  } finally { await context.close(); }
}

async function verifySlowStartup(browser) {
  const context = await setup(browser, { width: 1280, height: 800 }, { boot: true, graphics: 'high' });
  const page = await context.newPage();
  const release = await holdArchiveModule(page);
  try {
    await Promise.all([page.waitForRequest(archiveModule), page.goto(base + '#/home')]);
    await page.locator(curtain).waitFor({ state: 'detached', timeout: 5000 });
    assert.equal(await page.locator('[data-project-wall]').getAttribute('data-state'), 'pending');
    const fallback = page.locator('[data-archive-fallback="dark"]');
    await fallback.evaluate(image => image.decode());
    assert.equal(await page.locator('canvas').count(), 0);
    await row(page).press('Enter');
    await page.waitForURL(base + '#/chat');
    await page.getByRole('banner').getByRole('button', { name: '切换项目：' + projectName, exact: true }).waitFor();
    release();
    await page.waitForFunction(() => window.qaArchiveModuleLoaded === true);
    assert.equal(page.url(), base + '#/chat');
    assert.equal(await page.locator('canvas, [data-startup-curtain], [data-archive-return-fade]').count(), 0);
    console.log('PASS startup reveals the fallback while 3D is pending and late loading leaves the selected workspace open');
  } finally {
    release();
    await page.unrouteAll({ behavior: 'wait' });
    await context.close();
  }
}

(async () => {
  fs.mkdirSync(output, { recursive: true });
  const browser = await chromium.launch({ channel: process.env.QA_BROWSER || 'msedge', headless: true });
  try {
    await verifyDesktopReturn(browser);
    await verifyCompactReturn(browser);
    await verifyGpuFallback(browser);
    await verifySlowStartup(browser);
    assert.deepEqual(errors.filter(message => message !== 'THREE.WebGLRenderer: fixture: GPU unavailable'), []);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
