// Isolated browser regression for project sources and model setup.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { createContext, errors } = require('./ui-regression.cjs');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const base = process.env.QA_URL || 'http://127.0.0.1:1420/';
const output = process.env.QA_OUTPUT || path.join(os.tmpdir(), 'noosphere-refinement-qa');
fs.mkdirSync(output, { recursive: true });

function readEntrance(heading) {
  return heading.evaluate(node => {
    const animation = element => {
      const style = getComputedStyle(element);
      return { name: style.animationName, seconds: parseFloat(style.animationDuration) };
    };
    return {
      view: animation(node.closest('.ns-view-enter')),
      rule: animation(node.closest('header').querySelector('.ns-rule-enter')),
    };
  });
}

(async () => {
  const browser = await chromium.launch({
    channel: process.env.QA_BROWSER || (process.platform === 'win32' ? 'msedge' : 'chromium'),
    headless: true,
  });
  try {
    const context = await createContext(browser, { width: 1440, height: 900 }, true, 'no-preference');
    await context.addInitScript(() => {
      const invoke = window.__TAURI_INTERNALS__.invoke;
      window.qa.searchRequests = [];
      window.qa.entrances = [];
      document.addEventListener('animationend', event => {
        if (['ns-view-in', 'ns-rule-draw'].includes(event.animationName)) {
          window.qa.entrances.push({ route: location.hash, name: event.animationName, seconds: event.elapsedTime });
        }
      });
      window.__TAURI_INTERNALS__.invoke = async (command, payload) => {
        if (command === 'model_engineering' && payload.request.operation === 'list_models') return { models: [], next_cursor: '' };
        if (command === 'list_local_engines') return { engines: [] };
        if (command === 'codelens_project_search') {
          window.qa.searchRequests.push(payload);
          if (payload.query === 'fail') throw new Error('fixture: index unavailable');
          return { results: payload.query === 'connect' ? [{
            file: 'src/main.ts', start_line: 12, end_line: 12, excerpt: 'export function connectKnowledge() { return "Noosphere"; }',
          }] : [] };
        }
        if (command === 'codelens_trace') {
          if (payload.query === 'fail') throw new Error('fixture: symbols unavailable');
          return { matches: [], relations: [] };
        }
        if (command === 'codelens_analyze') {
          window.qa.analysisRequest = payload;
          return { entities: [{ type: 'function', name: 'connectKnowledge', line: 12 }] };
        }
        return invoke(command, payload);
      };
    });
    const page = await context.newPage();
    await page.goto(base + '#/chat/sources', { waitUntil: 'domcontentloaded' });
    assert.equal(await page.title(), 'Noosphere Desktop');
    const heading = page.getByRole('heading', { name: '资料', exact: true, level: 1 });
    await heading.waitFor();
    assert.equal(await page.locator('vite-error-overlay').count(), 0);
    const sourceEntrance = await readEntrance(heading);
    assert.equal(sourceEntrance.view.name, 'ns-view-in');
    assert.equal(sourceEntrance.rule.name, 'ns-rule-draw');
    await page.waitForFunction(() => window.qa.entrances.some(event => event.route === '#/chat/sources' &&
      event.name === 'ns-rule-draw' && event.seconds >= 0.2));
    await page.screenshot({ animations: 'disabled', path: path.join(output, 'codelens-overview.png') });

    const sourceSearch = page.getByRole('region', { name: '查找资料', exact: true });
    const search = sourceSearch.getByRole('searchbox', { name: '搜索符号或文件', exact: true });
    const submit = sourceSearch.getByRole('button', { name: '搜索', exact: true });
    await search.fill('connect');
    await submit.click();
    const matches = sourceSearch.getByRole('region', { name: '内容匹配', exact: true });
    const match = matches.locator('summary').filter({ hasText: /^src\/main\.ts:12$/ });
    const excerpt = matches.getByText('export function connectKnowledge() { return "Noosphere"; }', { exact: true });
    await match.waitFor();
    assert.equal(await excerpt.isVisible(), false);
    await match.click();
    await excerpt.waitFor();
    await page.screenshot({ animations: 'disabled', path: path.join(output, 'codelens-detail.png') });
    await matches.getByRole('button', { name: '在文件分析中打开', exact: true }).click();
    const analysisPath = page.getByRole('textbox', { name: '分析文件路径', exact: true });
    await analysisPath.waitFor();
    assert.equal(await analysisPath.inputValue(), 'src/main.ts');
    assert.equal(await analysisPath.evaluate(input => document.activeElement === input), true);
    await page.getByRole('button', { name: '分析', exact: true }).click();
    const structure = page.getByRole('list', { name: '文件结构', exact: true });
    await structure.getByText('connectKnowledge', { exact: true }).waitFor();
    await structure.getByRole('button', { name: '第 12 行', exact: true }).waitFor();
    assert.deepEqual(await page.evaluate(() => window.qa.analysisRequest), { projectPath: 'fixture', file: 'src/main.ts' });
    console.log('PASS scoped source search, expandable result and focused file analysis handoff');

    await search.fill('empty');
    await submit.click();
    const noMatches = sourceSearch.getByRole('status').filter({ hasText: '没有找到匹配的资料。' });
    await noMatches.waitFor();
    assert.equal(await sourceSearch.getByRole('alert').count(), 0);
    await search.fill('fail');
    await submit.click();
    await sourceSearch.getByRole('alert').filter({ hasText: '内容搜索失败。fixture: index unavailable' }).waitFor();
    await sourceSearch.getByRole('alert').filter({ hasText: '符号搜索失败。fixture: symbols unavailable' }).waitFor();
    assert.equal(await noMatches.isVisible(), false);
    assert.deepEqual(await page.evaluate(() => window.qa.searchRequests),
      ['connect', 'empty', 'fail'].map(query => ({ workspaceId: 'local', query })));
    console.log('PASS search errors are distinct from empty results');

    await page.goto(base + '#/models/api');
    const apiHeading = page.getByRole('heading', { name: 'API 连接', exact: true, level: 1 });
    await apiHeading.waitFor();
    const apiEntrance = await readEntrance(apiHeading);
    assert.equal(apiEntrance.view.name, 'ns-view-in');
    assert.equal(apiEntrance.rule.name, 'ns-rule-draw');
    assert.ok(apiEntrance.view.seconds > 0.1 && apiEntrance.rule.seconds > 0.1);
    const manual = page.getByRole('button', { name: '手动配置', exact: true });
    await manual.click();
    const dialog = page.getByRole('dialog', { name: '手动配置模型', exact: true });
    const form = dialog.getByRole('form', { name: '新增模型接入', exact: true });
    await form.waitFor();
    await page.screenshot({ animations: 'disabled', path: path.join(output, 'gateway-form.png') });
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(await manual.evaluate(button => document.activeElement === button), true);

    await page.emulateMedia({ reducedMotion: 'reduce' });
    const reduced = await readEntrance(apiHeading);
    assert.ok(reduced.view.seconds <= 0.001 && reduced.rule.seconds <= 0.001, JSON.stringify(reduced));
    await manual.click();
    await form.waitFor();
    await form.getByRole('combobox', { name: '服务商', exact: true }).waitFor();
    assert.deepEqual(errors, []);
    console.log('PASS page and heading entrances, model form and focus restoration, reduced motion');
    await context.close();
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
