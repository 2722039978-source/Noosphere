const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { createContext, errors } = require('./ui-regression.cjs');

const base = process.env.QA_URL || 'http://127.0.0.1:1420/';
const output = process.env.QA_OUTPUT;
const viewports = [
  { width: 1448, height: 900 },
  { width: 1280, height: 800 },
  { width: 900, height: 600 },
  { width: 390, height: 844 },
];
const windowCommands = [
  { label: '最小化窗口', command: 'minimize' },
  { label: /^(最大化|还原)窗口$/, command: 'toggle_maximize' },
  { label: '关闭窗口', command: 'close' },
];

async function addFixture(context) {
  await context.addInitScript(() => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    const sourceHash = 'fixture-qa';
    const file = 'src/example.ts';
    const lines = ['// fixture', '', 'export function lookup() {', '  return 1;', '}'];
    let maximized = false;
    window.qa.win = [];
    window.qa.health = 0;
    window.qa.minimized = false;
    window.qa.sourceReads = [];
    window.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === 'check_health') window.qa.health++;
      if (command.startsWith('plugin:window|')) {
        if (command.endsWith('is_minimized')) return window.qa.minimized;
        window.qa.win.push(command);
        if (command.endsWith('toggle_maximize')) maximized = !maximized;
        if (command.endsWith('is_maximized')) return maximized;
        return;
      }
      if (command === 'codelens_project_search') return { results: [] };
      if (command === 'codelens_trace') return {
        matches: [{ file, symbol: 'lookup', start_line: 3, end_line: 5, source_hash: sourceHash }],
        warnings: [],
        relations: [],
      };
      if (command === 'codelens_source') {
        window.qa.sourceReads.push(args);
        const end = Math.min(args.endLine, lines.length);
        return {
          file, start_line: args.startLine, end_line: end, source_hash: sourceHash, matches_version: true,
          excerpt: lines.slice(args.startLine - 1, end).join('\n'),
        };
      }
      if (command === 'model_engineering') return { models: [], next_cursor: '', environment: { os: 'fixture', arch: 'fixture' } };
      return invoke(command, args);
    };
  });
}

async function assertDarkWindow(page, systemScheme) {
  assert.deepEqual(await page.locator('html').evaluate((root, scheme) => ({
    systemMatches: matchMedia('(prefers-color-scheme: ' + scheme + ')').matches,
    theme: root.dataset.theme,
    scheme: getComputedStyle(root).colorScheme,
  }), systemScheme), { systemMatches: true, theme: 'dark', scheme: 'dark' });
}

async function clickWindowControls(page, titlebar, openPanel) {
  const controls = titlebar.locator('[aria-label="窗口控制"]');
  assert.equal(await controls.getByRole('button').count(), windowCommands.length);
  for (const { label, command } of windowCommands) {
    const button = controls.getByRole('button', { name: label, exact: true });
    const labelBefore = await button.getAttribute('aria-label');
    assert.equal(await button.evaluate(element => {
      const bounds = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2));
    }), true, 'window control hit-test: ' + labelBefore);
    const previous = await page.evaluate(() => window.qa.win.length);
    await button.click();
    await page.waitForFunction(([offset, command]) => window.qa.win.slice(offset).includes('plugin:window|' + command), [previous, command]);
    if (command === 'toggle_maximize') {
      const expected = labelBefore === '最大化窗口' ? '还原窗口' : '最大化窗口';
      await controls.getByRole('button', { name: expected, exact: true }).waitFor();
    }
    if (openPanel) assert.ok(await openPanel.isVisible(), 'window controls keep the inline Inspector open');
  }
  return windowCommands.length;
}

async function panelBounds(panel) {
  await panel.waitFor();
  await panel.evaluate(element => Promise.all(element.getAnimations().map(animation => animation.finished)));
  return panel.boundingBox();
}

async function assertModalFocus(page, modal) {
  await page.waitForFunction(() => document.querySelector('[role="dialog"][data-state="open"]')?.contains(document.activeElement));
  assert.ok(await modal.getByRole('button', { name: '关闭', exact: true }).isVisible());
}

async function escapeWithFocusRestored(page, panel, trigger) {
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  await trigger.and(page.locator(':focus')).waitFor();
}

async function screenshot(page, name, width) {
  if (output && (width === 1448 || width === 390)) {
    await page.screenshot({ path: path.join(output, name + '-' + width + '.png'), animations: 'disabled' });
  }
}

(async () => {
  if (output) fs.mkdirSync(output, { recursive: true });
  const browser = await chromium.launch({ channel: process.env.QA_BROWSER || 'chromium' });
  let actionCount = 0;
  try {
    for (const systemScheme of ['light', 'dark']) {
      const context = await createContext(browser, viewports[0], true, 'no-preference', 'windows');
      try {
        await addFixture(context);
        const page = await context.newPage();
        await page.emulateMedia({ colorScheme: systemScheme });
        const titlebar = page.locator('.ns-desktop-titlebar');

        await page.goto(base + '#/chat/sources');
        await page.getByRole('heading', { name: '资料', level: 1, exact: true }).waitFor();
        await assertDarkWindow(page, systemScheme);
        // A minimized host may leave document.visibilityState at 'visible'.
        await page.evaluate(() => {
          window.qa.minimized = true;
          window.dispatchEvent(new Event('blur'));
        });
        await page.waitForFunction(() => document.documentElement.hasAttribute('data-minimized'));
        const previous = await page.evaluate(() => {
          window.dispatchEvent(new Event('online'));
          return window.qa.health;
        });
        await page.evaluate(() => {
          window.qa.minimized = false;
          window.dispatchEvent(new Event('focus'));
        });
        await page.waitForFunction(count => !document.documentElement.hasAttribute('data-minimized') && window.qa.health > count, previous);
        assert.equal(await page.evaluate(() => window.qa.health), previous + 1);

        await page.getByRole('searchbox', { name: '搜索符号或文件', exact: true }).fill('lookup');
        await page.getByRole('button', { name: '搜索', exact: true }).click();
        const citation = page.getByRole('region', { name: '符号', exact: true })
          .getByRole('button', { name: '查看出处 src/example.ts:3', exact: true });
        await citation.click();
        const inspector = page.getByRole('complementary', { name: '检查器', exact: true });
        const sourceModal = page.getByRole('dialog', { name: 'src/example.ts', exact: true });
        for (const viewport of viewports) {
          const { width, height } = viewport;
          await page.setViewportSize(viewport);
          const inline = width >= 1280;
          const panel = inline ? inspector : sourceModal;
          const excerpt = panel.getByLabel('带行号的源码').locator('[data-line="3"][data-cited="true"]');
          await excerpt.waitFor();
          assert.match(await excerpt.textContent(), /export function lookup/);
          const bounds = await panelBounds(panel);
          const bar = await titlebar.boundingBox();
          assert.ok(Math.abs(bounds.y - (inline ? bar.y + bar.height : 0)) <= 1, 'Inspector starts at the top of its frame');
          assert.ok(Math.abs(bounds.x + bounds.width - width) <= 1, 'Inspector aligns with the right edge');
          assert.ok(Math.abs(bounds.y + bounds.height - height) <= 1, 'Inspector reaches the bottom of the frame');
          if (inline) {
            const main = await page.getByRole('main').boundingBox();
            assert.ok(Math.abs(main.x + main.width - bounds.x) <= 1, 'inline Inspector sits beside the main content');
            actionCount += await clickWindowControls(page, titlebar, panel);
          } else {
            await assertModalFocus(page, sourceModal);
          }
          await screenshot(page, 'system-' + systemScheme + '-evidence', width);
        }
        await escapeWithFocusRestored(page, sourceModal, citation);
        for (const viewport of viewports.slice(2)) {
          await page.setViewportSize(viewport);
          actionCount += await clickWindowControls(page, titlebar);
        }
        assert.ok(await page.evaluate(() => window.qa.sourceReads.some(read =>
          read.workspaceId === 'local' && read.file === 'src/example.ts' &&
          read.startLine <= 3 && read.endLine >= 5 && read.sourceHash === 'fixture-qa')));

        await page.setViewportSize(viewports[0]);
        await citation.click();
        await inspector.getByRole('button', { name: '关闭检查器', exact: true }).focus();
        await escapeWithFocusRestored(page, inspector, citation);

        await page.goto(base + '#/models/api');
        await page.getByRole('heading', { name: 'API 连接', exact: true }).waitFor();
        await assertDarkWindow(page, systemScheme);
        const model = page.getByRole('button', { name: '查看模型 测试模型', exact: true });
        await model.click();
        const details = page.getByRole('dialog', { name: '测试模型', exact: true });
        for (const viewport of viewports) {
          const { width, height } = viewport;
          await page.setViewportSize(viewport);
          const bounds = await panelBounds(details);
          assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= width && bounds.y + bounds.height <= height,
            'model details fit in the viewport');
          assert.ok(Math.abs(bounds.x + bounds.width / 2 - width / 2) <= 1 && Math.abs(bounds.y + bounds.height / 2 - height / 2) <= 1,
            'model details stay centered on resize');
          await assertModalFocus(page, details);
          await screenshot(page, 'system-' + systemScheme + '-model', width);
        }
        await escapeWithFocusRestored(page, details, model);
        for (const viewport of viewports) {
          await page.setViewportSize(viewport);
          actionCount += await clickWindowControls(page, titlebar);
        }
        console.log('PASS system ' + systemScheme + ' uses the dark UI; Sources Inspector and model details survive resizing and restore keyboard focus');
      } finally {
        await context.close();
      }
    }
    assert.equal(actionCount, 48);
    assert.deepEqual(errors, []);
    console.log('PASS 48 real window control clicks across four viewport sizes reach their simulated native commands');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
