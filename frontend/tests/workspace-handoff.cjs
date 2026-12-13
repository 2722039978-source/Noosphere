// Project selection and archive handoff, then API diagnostics with synthetic IPC.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { createContext, errors } = require('./ui-regression.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const output = process.env.QA_OUTPUT || path.join(os.tmpdir(), 'noosphere-workspace-handoff');
fs.mkdirSync(output, { recursive: true });
const base = process.env.QA_URL || 'http://127.0.0.1:1420/';
const nativeGPU = process.env.QA_ARCHIVE_GPU === 'native';

async function waitForArchive(page) {
  // Compiling the real PBR scene can take longer on a software WebGL CI runner.
  await page.waitForFunction(() => {
    const state = document.querySelector('[data-project-wall]')?.dataset.state;
    return state === 'ready' || state === 'fallback';
  }, null, { polling: 100, timeout: 60000 });
  assert.equal(await page.locator('[data-project-wall]').getAttribute('data-state'), 'ready');
  // A ready scene has submitted its first frame. Check the handoff after
  // the reveal finishes, including on machines that rasterize on the CPU.
  await page.locator('.ns-archive-poster').waitFor({ state: 'detached' });
}

async function openSelectedProject(page, name, directory) {
  const project = page.getByRole('list', { name: '最近项目', exact: true }).getByTitle(name, { exact: true });
  assert.equal(await project.getAttribute('aria-pressed'), 'false');
  await project.click();
  assert.equal(await project.getAttribute('aria-pressed'), 'true');
  const enter = page.getByRole('button', { name: '进入工作区', exact: true });
  await enter.evaluate(button => {
    const trace = (window.qa.handoffTrace = {});
    let requestedAt = 0;
    button.addEventListener('click', () => { requestedAt = performance.now(); }, { capture: true, once: true });
    window.addEventListener('click', () => { trace.routeAfterClick = location.hash; }, { once: true });
    const observer = new MutationObserver(() => {
      if (document.querySelector('[data-archive-transition="opening"]')) {
        trace.openingRoute ??= location.hash;
      }
      const handoff = document.querySelector('[data-workspace-handoff]');
      if (!handoff) return;
      const style = getComputedStyle(handoff);
      trace.handoff = {
        route: location.hash,
        kind: handoff.dataset.workspaceHandoff,
        animation: style.animationName,
        hasPose: getComputedStyle(handoff, '::after').backgroundImage.includes('archive-return.webp'),
        pointerEvents: style.pointerEvents,
        durationMs: parseFloat(style.animationDuration) * 1000,
        arrivalMs: performance.now() - requestedAt,
        hasFrameImage: handoff.querySelector('img')?.src.startsWith('data:image/webp;') ?? false,
      };
      observer.disconnect();
    });
    observer.observe(document.body, {
      attributes: true, attributeFilter: ['data-archive-transition'], childList: true, subtree: true,
    });
  });
  await enter.click();
  await page.waitForURL(base + '#/chat');
  const brief = page.getByRole('region', { name: '项目简报', exact: true });
  await brief.getByRole('heading', { name, exact: true, level: 1 }).waitFor();
  await brief.getByText(directory, { exact: true }).waitFor();
  await page.getByRole('textbox', { name: '输入问题', exact: true }).waitFor();
  await page.locator('[data-workspace-handoff]').waitFor({ state: 'detached' });
  assert.equal(await page.locator('canvas').count(), 0, 'navigation must remove the archive renderer');
  const trace = await page.evaluate(() => window.qa.handoffTrace);
  assert.equal(trace.handoff.route, '#/chat');
  assert.equal(trace.handoff.pointerEvents, 'none');
  assert.equal(trace.handoff.animation, 'ns-archive-crossfade');
  assert.ok(trace.handoff.durationMs > 0 && trace.handoff.durationMs <= 200, JSON.stringify(trace));
  return trace;
}

async function probeShaderCleanup(page) {
  await page.evaluate(async () => {
    const sceneUrl = performance.getEntriesByType('resource')
      .find(resource => new URL(resource.name).pathname === '/src/features/home/scene/scene.ts')?.name;
    if (!sceneUrl) throw new Error('Archive scene was not loaded by Vite');
    const { ArchiveScene } = await import(sceneUrl);
    const prepare = ArchiveScene.prototype.prepare;
    const shader = (window.qa.shader = { polls: 0, disposals: 0, pollsAtDisposal: 0, disposedAt: 0 });
    ArchiveScene.prototype.prepare = function () {
      const renderer = this.renderer;
      const compile = renderer.compile.bind(renderer);
      const dispose = renderer.dispose.bind(renderer);
      renderer.compile = (...args) => {
        const materials = compile(...args);
        // Keep the real shader warmup poll pending until the route changes.
        for (const material of materials) {
          const program = renderer.properties.get(material).currentProgram;
          if (program) program.isReady = () => { shader.polls++; return false; };
        }
        return materials;
      };
      renderer.dispose = () => {
        shader.disposals++;
        shader.pollsAtDisposal = shader.polls;
        shader.disposedAt = performance.now();
        dispose();
      };
      return prepare.call(this);
    };
  });
  await page.goto(base + '#/home');
  await page.waitForFunction(() => window.qa.shader.polls > 0, null, { polling: 50, timeout: 60000 });
  await page.goto(base + '#/chat');
  await page.locator('canvas').waitFor({ state: 'detached' });
  // Observe several 10 ms warmup poll intervals after disposal.
  await page.waitForFunction(() => window.qa.shader.disposedAt && performance.now() - window.qa.shader.disposedAt >= 50);
  const shader = await page.evaluate(() => window.qa.shader);
  assert.equal(shader.disposals, 1);
  assert.ok(shader.pollsAtDisposal > 0);
  assert.equal(shader.polls, shader.pollsAtDisposal, 'shader polling must stop when its renderer is disposed');
}

(async () => {
  const browser = await chromium.launch({
    channel: process.env.QA_BROWSER || (process.platform === 'win32' ? 'msedge' : 'chromium'),
    args: nativeGPU ? [] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    headless: true,
  });
  try {
    const context = await createContext(browser, { width: 1280, height: 800 }, true, 'no-preference');
    await context.addInitScript(useNativeGPU => {
      if (location.protocol !== 'http:') return;
      if (!useNativeGPU) Object.defineProperty(window, 'devicePixelRatio', { value: 0.6 });
      localStorage.setItem('noosphere-experience-v1', JSON.stringify({ boot: false, graphics: 'high' }));
      const invoke = window.__TAURI_INTERNALS__.invoke;
      window.qa.workspaces.push({
        ...window.qa.workspaces[0], id: 'archive-fixture', name: '归档验收项目', project_path: 'fixture-archive', project_id: '',
      });
      window.qa.models = [{
        id: 'disabled-fixture', name: '已停用样例', provider: 'deepseek',
        model_name: 'deepseek-flash', base_url: 'https://api.deepseek.com/v1', enabled: false,
      }];
      window.qa.modelSaves = [];
      window.qa.testFail = false;
      window.__TAURI_INTERNALS__.invoke = async (command, payload) => {
        if (command === 'get_models') return { models: window.qa.models };
        if (command === 'add_model') {
          const model = payload.model;
          window.qa.modelSaves.push({ id: model.id, sentKey: Boolean(model.api_key), enabled: model.enabled !== false });
          window.qa.models = window.qa.models
            .filter(item => item.id !== model.id)
            .map(item => ({ ...item, is_default: model.is_default ? false : item.is_default }));
          window.qa.models.push({ ...model, api_key: undefined, enabled: model.enabled !== false });
          return {};
        }
        if (command === 'probe_model' || command === 'test_model') {
          const failed = command === 'test_model' && window.qa.testFail;
          const endpoint = 'https://api.deepseek.com/v1/chat/completions';
          const result = {
            provider: 'deepseek', model: 'deepseek-flash', endpoint: 'https://api.deepseek.com/v1',
            service: 'online', model_discovery: 'found', model_loaded: 'loaded',
            models: [{ id: 'deepseek-flash', name: 'deepseek-flash' }],
            reported_model: 'deepseek-flash',
            checks: [{ stage: failed ? 'authentication' : 'inference', endpoint, http_status: failed ? 401 : 200 }],
          };
          return failed
            ? { ...result, status: 'error', stage: 'authentication', error: '密钥无效（HTTP 401）', inference: 'failed' }
            : { ...result, status: 'ok', stage: 'ready', inference: payload.infer === false ? 'skipped' : 'succeeded' };
        }
        if (command === 'model_engineering') return { models: [], environment: {} };
        return invoke(command, payload);
      };
    }, nativeGPU);

    const page = await context.newPage();
    await page.goto(base + '#/home', { waitUntil: 'domcontentloaded' });
    await page.getByRole('heading', { name: '项目', exact: true, level: 1 }).waitFor();
    assert.equal(await page.title(), 'Noosphere Desktop');
    assert.equal(await page.locator('vite-error-overlay').count(), 0);
    await waitForArchive(page);
    const animated = await openSelectedProject(page, '归档验收项目', 'fixture-archive');
    assert.equal(animated.routeAfterClick, '#/home', 'route must wait for the archive departure');
    assert.equal(animated.openingRoute, '#/home', JSON.stringify(animated));
    assert.ok(animated.handoff.arrivalMs >= 400, JSON.stringify(animated));
    assert.ok(['frame', 'paper'].includes(animated.handoff.kind));
    assert.equal(animated.handoff.hasFrameImage, animated.handoff.kind === 'frame');
    assert.ok(animated.handoff.hasFrameImage || animated.handoff.hasPose, 'a missed readback must still hold the cassette');
    const reading = page.locator('.ns-view-enter[data-page="content"]');
    assert.equal(await reading.evaluate(element => getComputedStyle(element).animationName), 'ns-view-in');
    assert.equal(await reading.evaluate(element => getComputedStyle(element, '::before').animationName), 'ns-page-rule');
    await page.screenshot({ path: path.join(output, 'workspace-arrived.png') });
    console.log('PASS selected project, animated archive departure, faded handoff and scene disposal');

    await page.goto(base + '#/models/api');
    await page.getByRole('heading', { name: 'API 连接', exact: true, level: 1 }).waitFor();
    await page.getByRole('button', { name: '手动配置', exact: true }).click();
    const form = page.getByRole('form', { name: '新增模型接入', exact: true });
    await form.getByRole('combobox', { name: '服务商', exact: true }).selectOption('deepseek');
    await form.getByRole('button', { name: '扫描模型', exact: true }).click();
    await form.getByRole('combobox', { name: '发现的模型', exact: true }).selectOption('deepseek-flash');
    assert.equal(await form.getByLabel('接口地址', { exact: true }).inputValue(), 'https://api.deepseek.com/v1');
    assert.equal(await form.getByLabel('模型 ID').inputValue(), 'deepseek-flash');
    await form.getByLabel('API 密钥', { exact: true }).fill('fixture-not-a-real-key');
    await form.getByRole('button', { name: '连接模型', exact: true }).click();
    await page.getByRole('button', { name: 'deepseek-flash 更多操作', exact: true }).click();
    await page.getByRole('menuitem', { name: '测试连接', exact: true }).click();
    const diagnostics = page.getByRole('dialog', { name: '连接诊断', exact: true });
    await diagnostics.getByRole('status').filter({ hasText: '真实推理验证通过' }).waitFor();
    await diagnostics.getByText('请求详情', { exact: true }).click();
    await diagnostics.getByText('服务返回模型 deepseek-flash', { exact: true }).waitFor();
    await diagnostics.getByRole('listitem').filter({ hasText: '真实推理 · HTTP 200' }).waitFor();
    await page.evaluate(() => { window.qa.testFail = true; });
    await diagnostics.getByRole('button', { name: '重试', exact: true }).click();
    await diagnostics.getByRole('alert').filter({ hasText: '鉴权：密钥无效（HTTP 401）' }).waitFor();
    await diagnostics.getByRole('button', { name: '编辑配置', exact: true }).click();
    const edit = page.getByRole('form', { name: '编辑模型接入', exact: true });
    assert.equal(await edit.getByLabel('API 密钥', { exact: true }).inputValue(), '');
    await edit.getByText('高级连接参数', { exact: true }).click();
    await edit.getByLabel('显示名称', { exact: true }).fill('DeepSeek 主模型');
    await edit.getByRole('button', { name: '验证并保存', exact: true }).click();
    await page.getByRole('button', { name: '查看模型 DeepSeek 主模型', exact: true }).waitFor();
    const [created, edited] = await page.evaluate(() => window.qa.modelSaves);
    assert.equal(created.sentKey, true);
    assert.deepEqual(edited, { id: created.id, sentKey: false, enabled: true });

    const disabledModel = page.getByRole('button', { name: '已停用样例 更多操作', exact: true });
    const testConnection = page.getByRole('menuitem', { name: '测试连接', exact: true });
    await disabledModel.click();
    assert.equal(await testConnection.isDisabled(), true);
    await page.getByRole('menuitem', { name: '编辑配置', exact: true }).click();
    await edit.getByText('高级连接参数', { exact: true }).click();
    const enabled = edit.getByRole('checkbox', { name: '启用此模型', exact: true });
    assert.equal(await enabled.isChecked(), false);
    await enabled.check();
    await edit.getByRole('button', { name: '验证并保存', exact: true }).click();
    await page.waitForFunction(() => window.qa.models.find(model => model.id === 'disabled-fixture')?.enabled === true);
    await disabledModel.click();
    assert.equal(await testConnection.isEnabled(), true);
    await page.keyboard.press('Escape');
    await page.screenshot({ path: path.join(output, 'gateway-connected-ui.png') });
    console.log('PASS provider preset and discovery, diagnostic success and failure, secret-free editing and re-enabling');

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(base + '#/home');
    await waitForArchive(page);
    const reduced = await openSelectedProject(page, '本地工作区', 'fixture');
    assert.equal(reduced.routeAfterClick, '#/chat');
    assert.equal(reduced.openingRoute, undefined);
    assert.equal(reduced.handoff.kind, 'paper');
    assert.equal(reduced.handoff.hasFrameImage, false);
    assert.equal(reduced.handoff.hasPose, false);
    assert.equal(await reading.evaluate(element => getComputedStyle(element).animationName), 'none');
    assert.ok(reduced.handoff.durationMs <= 150, JSON.stringify(reduced));
    console.log('PASS reduced motion skips departure and keeps the short handoff');

    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await probeShaderCleanup(page);
    assert.deepEqual(errors, []);
    console.log('PASS route change cancels shader warmup and releases the archive renderer');
    await context.close();
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
