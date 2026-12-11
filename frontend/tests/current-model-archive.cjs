// Model workspace smoke checks with synthetic IPC and headless Playwright.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { createContext, errors } = require('./ui-regression.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const base = process.env.QA_URL || 'http://127.0.0.1:1420/';
const output = process.env.QA_OUTPUT || path.join(os.tmpdir(), 'noosphere-archive-regression');
fs.mkdirSync(output, { recursive: true });
// The shared project-archive module contains data types and motion math.
const sceneResource = /ArchiveCanvas|archive-cassette|GLTFLoader|[\/@]three(?:[/.?_-]|$)|\/home\/scene\/(?!project-archive\.ts(?:[?#]|$))|\.(?:glb|gltf)(?:[?#]|$)/i;
const passed = [], measurements = [], warnings = [];
const round = value => Math.round(value * 100) / 100;

async function fixture(context, { graphics = 'auto', connectionState = 'configured' } = {}) {
  await context.addInitScript(({ graphics, connectionState }) => {
    if (!/^https?:$/.test(location.protocol)) return;
    localStorage.setItem('noosphere-experience-v1', JSON.stringify({ graphics, boot: false, startPage: 'archive' }));
    const unknown = { value: null, unit: 'bytes', source: 'unavailable', quality: 'unknown', missing_reason: 'Synthetic UI fixture: not measured' };
    const environment = { id: 'static-art-fixture', os: 'fixture-windows', arch: 'amd64', cores: 8, vram: unknown, collector_version: 'fixture-only' };
    const counts = { planned: 0, attempted: 0, scored: 0, pass: 0, fail: 0, infra: 0, cancelled: 0, interrupted: 0, unknown: 0, paired_complete: 0 };
    const report = { id: 'static-fixture-report', evaluation_id: 'static-fixture-evaluation', schema_version: 1, encoder_version: 'fixture', manifest_hash: 'fixture-manifest', evaluation_revision: 1, attempt_set_hash: 'fixture-attempts', selected: [], superseded: [], counts, categories: {}, pair_matrix: [0, 0, 0, 0] };
    const evaluation = { id: report.evaluation_id, manifest_hash: report.manifest_hash, revision: 1, status: 'completed', started_at: '2026-10-27T00:00:00Z', finished_at: '2026-10-27T00:00:01Z', run_id: 'fixture-run', manifest: { dataset: {id:'ds',benchmark_id:'codetask-go-v1',scorer_version:'host-exact',version:'1',cases:[]},profile:{}, source: 'offline_fixture', workspace_id: 'local', workflow_id: 'codelens.codetask.go.v1', stable: { id: 'fixture-stable', model_name: 'Fixture Stable' }, candidate: { id: 'fixture-candidate', model_name: 'Fixture Candidate' }, environment } };
    const release = { id: 'static-fixture-release', workspace_id: 'local', workflow_id: 'codelens.codetask.go.v1', filter_hash: 'codetask_go', mode: 'simulation', state: 'DRAFT', paused_from: '', stable_revision_id: 'fixture-stable', candidate_revision_id: 'fixture-candidate', previous_stable: 'fixture-stable', serving_revision_id: 'fixture-stable', policy_id: 'simulation-demo-v1', report_id: report.id, revision: 1, route_epoch: 1, target_bps: 0, admission_enabled: false, closed_at: '', simulation: { source: 'simulation_replay', offline_source: 'offline_fixture', version: 'simulation-v1', authorization: 'synthetic', clock_seconds: 0, stages: [], alerts: [], events: [] } };
    window.modelWorkspaceQA = { longTasks: [], workspace: null };
    if (PerformanceObserver.supportedEntryTypes.includes('longtask')) {
      new PerformanceObserver(list => window.modelWorkspaceQA.longTasks.push(...list.getEntries().map(entry => ({ start: entry.startTime, duration: entry.duration })))).observe({ type: 'longtask', buffered: true });
    }
    const original = window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke = async (command, payload) => {
      if (command === 'get_models' && connectionState === 'offline') throw new Error('合成离线检查');
      if (command === 'get_models' && connectionState === 'empty') return { models: [] };
      if (command === 'list_local_engines') return { engines: [] };
      if (command === 'get_models') return { models: [
        { id: 'fixture-api', name: 'API Fixture', model_name: 'deepseek-chat', provider: 'deepseek', base_url: 'https://fixture.invalid', enabled: true, is_default: true },
        { id: 'fixture-local', name: 'Local Fixture', model_name: 'fixture-local-27b', provider: 'openai_compatible', base_url: 'http://127.0.0.1:18787/v1', enabled: true },
      ] };
      if (command !== 'model_engineering') return original(command, payload);
      switch (payload.request.operation) {
        case 'list_models': return { models: [], next_cursor: '' };
        case 'list_profiles': return { profiles: [], next_cursor: '' };
        case 'list_datasets': return { datasets: [] };
        case 'environment': return { environment, preflight: { available: false } };
        case 'list_evaluations': return { evaluations: [evaluation], next_cursor: '' };
        case 'get_evaluation': return { evaluation, attempts: [], progress: counts, latest_report_id: report.id, next_cursor: '' };
        case 'get_report': return { report, report_hash: 'fixture-report-hash', promotion_eligibility: { eligible: false, reasons: ['Synthetic UI fixture: no scored evidence'] } };
        case 'list_releases': return { releases: [release], next_cursor: '' };
        case 'list_policies': return { policies: [] };
        case 'get_release': return release;
        case 'release_events': return { events: [], next_after: 0 };
        default: throw new Error('Unexpected static-archive fixture operation: ' + payload.request.operation);
      }
    };
  }, { graphics, connectionState });
}

async function assertModelWorkspace(page, { heading, section = heading, retain = true }) {
  const workspace = page.getByRole('main');
  await workspace.getByRole('heading', { name: heading, level: 1, exact: true }).waitFor();
  assert.equal(await workspace.count(), 1);
  assert.equal(await workspace.evaluate((element, retain) => {
    if (!retain) window.modelWorkspaceQA.workspace = element;
    return element === window.modelWorkspaceQA.workspace;
  }, retain), true, 'navigation within models preserves the workspace frame');
  const activeSection = page.locator('nav[aria-label="模型导航"] a[aria-current="page"]');
  assert.equal(await activeSection.count(), 1);
  assert.equal((await activeSection.textContent()).trim(), section);
  assert.equal(await page.locator('canvas').count(), 0, 'model pages do not mount a scene canvas');
  assert.equal(await page.locator('vite-error-overlay').count(), 0);
  assert.deepEqual(await page.locator('html').evaluate(root => ({
    theme: root.dataset.theme,
    scheme: getComputedStyle(root).colorScheme,
    fits: root.scrollWidth <= innerWidth,
  })), { theme: 'dark', scheme: 'dark', fits: true });
}

async function navigateModelWorkspace(page, label, route) {
  const nav = page.getByRole('navigation', { name: '模型导航', exact: true });
  const mobile = !(await nav.isVisible());
  if (mobile) await page.getByRole('button', { name: '打开模型导航', exact: true }).click();
  await nav.getByRole('link', { name: label, exact: true }).click();
  await page.waitForURL(base + '#' + route);
  if (mobile) await page.getByRole('dialog', { name: '模型导航', exact: true }).waitFor({ state: 'hidden' });
}

async function check(name, run) { await run(); passed.push(name); console.log('PASS ' + name); }
async function screenshot(page, name) { await page.screenshot({ path: path.join(output, name + '.png'), animations: 'disabled' }); }

(async () => {
  const browser = await chromium.launch({ channel: process.env.QA_BROWSER || 'chromium', headless: true });
  try {
    for (const [width, height] of [[1448, 1054], [960, 900]]) {
      const context = await createContext(browser, { width, height }, true, 'no-preference');
      await fixture(context);
      const page = await context.newPage(), requested = [];
      page.setDefaultTimeout(10000);
      page.setDefaultNavigationTimeout(30000);
      page.on('request', request => requested.push(request.url()));
      page.on('console', message => { if (message.type() === 'warning') warnings.push(message.text()); });
      await check(`${width}: direct API connections load configured models without importing a 3D scene`, async () => {
        await page.goto(base + '#/model-hub/config', { waitUntil: 'domcontentloaded' });
        await page.waitForURL(base + '#/models/api');
        await assertModelWorkspace(page, { heading: 'API 连接', retain: false });
        assert.match(await page.title(), /Noosphere/i);
        await page.getByRole('button', { name: '手动配置', exact: true }).waitFor();
        const connections = page.getByRole('region', { name: '模型连接', exact: true });
        await connections.getByRole('button', { name: '查看模型 API Fixture', exact: true }).waitFor();
        await connections.getByRole('button', { name: '查看模型 Local Fixture', exact: true }).waitFor();
        assert.equal(await connections.locator('.ns-hub-model-row').count(), 2);
        await page.getByText('当前模型与性能', { exact: true }).click();
        await page.getByRole('region', { name: '主模型', exact: true })
          .getByRole('heading', { name: 'API Fixture', exact: true }).waitFor();
        const startup = await page.evaluate(() => {
          const readyAt = performance.now();
          return { readyAt, domContentLoadedAt: performance.getEntriesByType('navigation')[0].domContentLoadedEventEnd, initialLongTasks: window.modelWorkspaceQA.longTasks.slice() };
        });
        await page.waitForTimeout(1200);
        const idle = await page.evaluate(readyAt => ({ idleEnd: performance.now(), postReadyLongTasks: window.modelWorkspaceQA.longTasks.filter(task => task.start >= readyAt), resourceCount: performance.getEntriesByType('resource').length }), startup.readyAt);
        measurements.push({ viewport: { width, height }, timingKind: 'isolated browser dev-server UI', connectionsReadyAtMS: round(startup.readyAt), domContentLoadedAtMS: round(startup.domContentLoadedAt), initialLongTasks: startup.initialLongTasks, idleWindowMS: round(idle.idleEnd - startup.readyAt), postReadyLongTasks: idle.postReadyLongTasks, resourceCount: idle.resourceCount });
        assert.deepEqual(requested.filter(url => sceneResource.test(url)), []);
        await screenshot(page, `model-api-${width}`);
      });
      await check(`${width}: keyboard search, model filters, view controls and details respond`, async () => {
        const samples = {};
        let start = performance.now();
        await page.keyboard.press('/');
        await page.waitForFunction(() => document.activeElement?.id === 'hub-model-search', null, { timeout: 3000 });
        samples.keyboardFocusMS = round(performance.now() - start);
        start = performance.now();
        const search = page.getByRole('searchbox', { name: '搜索模型', exact: true });
        await search.fill('Local Fixture');
        await page.waitForFunction(() => document.querySelectorAll('.ns-hub-model-row').length === 1, null, { timeout: 3000 });
        assert.match(await page.locator('.ns-hub-model-row').textContent(), /Local Fixture/);
        samples.searchFilterMS = round(performance.now() - start);
        await search.fill('zz-no-such-model-qa');
        await page.getByRole('status').filter({ hasText: '没有匹配的模型。' }).waitFor();
        await page.getByRole('button', { name: '清除筛选', exact: true }).click();
        assert.equal(await search.inputValue(), '');
        assert.equal(await page.locator('.ns-hub-model-row').count(), 2);
        start = performance.now();
        const grid = page.getByRole('button', { name: '网格视图', exact: true });
        const list = page.getByRole('button', { name: '列表视图', exact: true });
        await grid.click();
        await page.locator('.ns-hub-models.is-grid').waitFor({ timeout: 3000 });
        assert.equal(await grid.getAttribute('aria-pressed'), 'true');
        await list.click();
        await page.locator('.ns-hub-models.is-list').waitFor({ timeout: 3000 });
        assert.equal(await list.getAttribute('aria-pressed'), 'true');
        samples.pointerViewSwitchMS = round(performance.now() - start);
        await page.getByRole('button', { name: '查看主模型详情', exact: true }).click();
        const details = page.getByRole('dialog', { name: 'API Fixture', exact: true });
        await details.waitFor({ timeout: 3000 });
        await page.keyboard.press('Escape');
        await details.waitFor({ state: 'hidden', timeout: 3000 });
        await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '查看主模型详情');
        await assertModelWorkspace(page, { heading: 'API 连接' });
        measurements.at(-1).interactions = samples;
      });
      await check(`${width}: four model pages and report/release details share one workspace frame`, async () => {
        for (const [label, route, heading, name] of [
          ['实验与数据集', '/models/lab', '实验', 'model-lab'],
          ['评测报告', '/models/reports', '评测报告', 'model-reports'],
          ['发布', '/models/releases', '发布', 'model-releases'],
          ['API 连接', '/models/api', 'API 连接', 'model-api-returned'],
        ]) {
          await navigateModelWorkspace(page, label, route);
          await assertModelWorkspace(page, { heading, section: label });
          await screenshot(page, `${name}-${width}`);
        }
        await navigateModelWorkspace(page, '评测报告', '/models/reports');
        await page.getByRole('button', { name: '重开报告或任务', exact: true }).click();
        await page.waitForURL(base + '#/models/reports/static-fixture-report');
        await page.getByText('核对模型版本、参数与证据', { exact: true }).click();
        const frozen = page.getByRole('region', { name: '冻结任务集与评分规则', exact: true });
        await frozen.getByText(/codetask-go-v1 · 1 · 0 个独立案例/).waitFor();
        await frozen.getByText(/^评分器：host-exact/).waitFor();
        await assertModelWorkspace(page, { heading: '评测报告' });
        await navigateModelWorkspace(page, '发布', '/models/releases');
        await page.getByRole('link', { name: '打开模拟发布', exact: true }).click();
        await page.waitForURL(base + '#/models/releases/static-fixture-release');
        const release = page.getByRole('region', { name: '发布状态', exact: true });
        await release.locator('[data-slot="badge"]').filter({ hasText: /^草稿$/ }).waitFor();
        assert.equal(await release.getByRole('link', { name: '追溯离线报告与失败案例' }).getAttribute('href'), '#/models/reports/static-fixture-report');
        await assertModelWorkspace(page, { heading: '模拟发布', section: '发布' });
        assert.deepEqual(requested.filter(url => sceneResource.test(url)), []);
        assert.equal(await page.evaluate(() => window.qa.runs.length), 0);
      });
      await context.close();
    }
    for (const scenario of [
      { name: 'graphics-off', graphics: 'off', reducedMotion: 'no-preference' },
      { name: 'reduced-motion', graphics: 'auto', reducedMotion: 'reduce' },
      { name: 'system-light', graphics: 'auto', reducedMotion: 'no-preference', colorScheme: 'light' },
    ]) {
      const context = await createContext(browser, { width: 1448, height: 1054 }, true, scenario.reducedMotion);
      await fixture(context, scenario);
      const page = await context.newPage(), requested = [];
      page.setDefaultTimeout(10000);
      page.setDefaultNavigationTimeout(30000);
      page.on('request', request => requested.push(request.url()));
      if (scenario.colorScheme) await page.emulateMedia({ colorScheme: scenario.colorScheme });
      await check(`${scenario.name}: the dark workspace and model navigation stay usable`, async () => {
        await page.goto(base + '#/models/api', { waitUntil: 'domcontentloaded' });
        if (scenario.colorScheme) assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: light)').matches), true);
        await assertModelWorkspace(page, { heading: 'API 连接', retain: false });
        await navigateModelWorkspace(page, '实验与数据集', '/models/lab');
        await assertModelWorkspace(page, { heading: '实验', section: '实验与数据集' });
        await screenshot(page, `model-workspace-${scenario.name}`);
        assert.deepEqual(requested.filter(url => sceneResource.test(url)), []);
      });
      await context.close();
    }
    for (const connectionState of ['empty', 'offline']) {
      const context = await createContext(browser, { width: 1280, height: 800 }, true, 'reduce');
      await fixture(context, { connectionState });
      const page = await context.newPage();
      await check(connectionState + ': model management explains empty or unavailable connections without inference', async () => {
        await page.goto(base + '#/models/api', { waitUntil: 'domcontentloaded' });
        await assertModelWorkspace(page, { heading: 'API 连接', retain: false });
        if (connectionState === 'empty') {
          await page.getByRole('status').filter({ hasText: '暂无模型连接。' }).waitFor();
        } else {
          const connectionError = page.getByRole('alert').filter({ hasText: '模型连接读取失败' });
          await connectionError.getByRole('button', { name: '重试', exact: true }).waitFor();
          assert.match(await connectionError.textContent(), /合成离线检查/);
        }
        await page.getByText('当前模型与性能', { exact: true }).click();
        const primary = page.getByRole('region', { name: '主模型', exact: true });
        await primary.waitFor();
        assert.equal(await primary.getByRole('link', { name: '开始对话', exact: true }).count(), 0);
        assert.equal(await page.evaluate(() => window.qa.runs.length), 0);
      });
      await context.close();
    }
    assert.deepEqual(errors, []);
    const result = { passed, errors, warnings: [...new Set(warnings)], measurements, provenance: 'Synthetic IPC and headless Chromium/Playwright. Timings describe the browser UI on a development server.', output };
    fs.writeFileSync(path.join(output, 'model-archive-static-result.json'), JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result, null, 2));
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
