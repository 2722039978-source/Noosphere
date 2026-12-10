// Run against the Vite dev server. All projects and actions use isolated Tauri fixtures.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { createContext, errors } = require('./ui-regression.cjs');
const base = process.env.QA_URL || 'http://127.0.0.1:1420/';
const output = process.env.QA_OUTPUT || path.resolve('qa-output');
const heading = '项目';
const desktop = { width: 1440, height: 930 };
const phone = { width: 390, height: 844 };
const canvasSelector = '[data-project-wall] [data-loaded="true"] canvas';

function addFixture(context, options = {}) {
  return context.addInitScript(({ empty, blockWebGL, graphics, initialTheme, preserveCanvas }) => {
    if (!/^https?:$/.test(location.protocol)) return;
    // Headless SwiftShader can idle its compositor without delivering another display RAF.
    // Keep frame requests asynchronous while letting the fixture observe the real renderer.
    window.requestAnimationFrame = callback => setTimeout(() => callback(performance.now()), 16);
    window.cancelAnimationFrame = clearTimeout;
    const createdAt = '2026-12-09T18:00:00Z';
    const first = { id: 'local', name: '文档索引', project_path: 'D:/团队项目/文档索引',
      project_id: 'archive-codelens', default_model_id: '', created_at: createdAt, updated_at: createdAt };
    const second = { ...first, id: 'catalog', name: '本地手册', project_path: 'D:/团队项目/交付/本地手册' };
    const third = { ...first, id: 'reviews', name: '采样记录', project_path: 'D:/团队项目/记录/采样记录' };
    const pendingRun = { id: 'archive-task', workspace_id: first.id, kind: 'agent', title: '核对索引字段',
      status: 'completed', phase: 'completed', project: { path: first.project_path }, created_at: createdAt, updated_at: createdAt };
    const pendingAction = { id: 'archive-review', workspace_id: first.id, run_id: pendingRun.id,
      project_path: first.project_path, kind: 'write', status: 'pending', restored_history: false };
    const model = { id: 'fixture-cloud', name: '测试 API', model_name: 'fixture',
      provider: 'openai_compatible', base_url: 'http://fixture.invalid', enabled: true, is_default: !empty };

    window.qa.workspaces = empty
      ? [{ ...first, name: '本地工作区', project_path: '', project_id: '' }]
      : [first, second, third];
    window.qaArchive = { contexts: [], draws: 0, lastDraw: 0, attempts: 0, events: [], signals: new Set(), poses: new Set() };
    localStorage.setItem('noosphere-experience-v1', JSON.stringify({ graphics: graphics || 'high', boot: false }));
    localStorage.setItem('noosphere-theme', initialTheme || 'light');
    localStorage.removeItem('noosphere-project-v1');
    if (!empty) {
      localStorage.setItem('noosphere-project-opened-at-v1', JSON.stringify({
        local: '2026-12-10T18:04:00Z', catalog: '2026-12-09T18:02:00Z', reviews: '2026-12-09T18:00:00Z',
      }));
    }

    const tauri = window.__TAURI_INTERNALS__;
    const invoke = tauri.invoke.bind(tauri);
    tauri.invoke = async (command, payload) => {
      switch (command) {
        case 'get_models': return { models: [model] };
        case 'select_model':
          model.is_default = true;
          return { ...payload.selection, bound: true, model_id: model.id };
        case 'list_workspace_runs':
          return { runs: !empty && payload.workspaceId === first.id ? [pendingRun] : [] };
        case 'list_agent_actions':
          return { actions: !empty && payload.runId === pendingRun.id ? [pendingAction] : [] };
        case 'list_knowledge':
          return { memories: !empty && payload.workspaceId === first.id ? [
            { id: 'index-column-note', workspace_id: first.id, source: { project_path: first.project_path } },
          ] : [] };
        case 'pick_project_folder': return 'D:/团队项目/新建项目';
        case 'open_project_workspace': {
          const project = { ...first, id: 'created', name: '新建项目', project_path: payload.path, project_id: '' };
          window.qa.workspaces.push(project);
          return project;
        }
        default: return invoke(command, payload);
      }
    };

    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (name, ...args) {
      if (!/^(?:experimental-)?webgl2?$/.test(name)) return getContext.call(this, name, ...args);
      const qa = window.qaArchive;
      qa.attempts++;
      if (blockWebGL) return null;
      const gl = preserveCanvas ? getContext.call(this, name, { ...args[0], preserveDrawingBuffer: true }) : getContext.call(this, name, ...args);
      if (gl && !qa.contexts.includes(gl)) qa.contexts.push(gl);
      return gl;
    };
    const linear = component => {
      const srgb = component / 255;
      return srgb < 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
    };
    const pendingColors = [[194, 65, 45], [224, 106, 82]].map(rgb => rgb.map(linear));
    function observeInstanceBuffers(values) {
      if (!(values instanceof Float32Array) || values.length < 120 || values.length > 12000) return;
      const { signals, poses } = window.qaArchive;
      if (values.length % 3 === 0) {
        for (let offset = 0; offset < values.length; offset += 3) {
          if (values[offset] < 0.3 || values[offset] <= values[offset + 1]) continue;
          for (const [index, rgb] of pendingColors.entries()) {
            if (rgb.every((component, channel) => Math.abs(component - values[offset + channel]) < 0.0001)) {
              signals.add(index === 0 ? 'light' : 'dark');
            }
          }
        }
      }
      if (values.length % 16 === 0) {
        let hash = 0;
        for (let offset = 13; offset < values.length; offset += 16) {
          hash = Math.imul(hash, 31) + Math.round(values[offset] * 10000);
        }
        poses.add(hash);
      }
    }

    for (const RenderingContext of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
      if (!RenderingContext) continue;
      const bindings = [['bufferData', 1], ['bufferSubData', 2]];
      for (const [method, input] of bindings) {
        const prototype = RenderingContext.prototype;
        if (!Object.hasOwn(prototype, method)) continue;
        const upload = prototype[method];
        prototype[method] = function (...args) {
          observeInstanceBuffers(args[input]);
          return upload.apply(this, args);
        };
      }
      for (const method of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced']) {
        const prototype = RenderingContext.prototype;
        if (!Object.hasOwn(prototype, method)) continue;
        const draw = prototype[method];
        prototype[method] = function (...args) {
          const qa = window.qaArchive;
          qa.draws++;
          qa.lastDraw = performance.now();
          return draw.apply(this, args);
        };
      }
    }
    document.addEventListener('keydown', event => {
      if (event.key === 'Enter' && event.target.closest?.('[data-project-row]')) window.qaArchive.openRequest = performance.now();
    }, { capture: true });
    document.addEventListener('dblclick', event => {
      if (event.target.closest?.('[data-project-row]')) window.qaArchive.openRequest ??= performance.now();
    }, { capture: true });
    new MutationObserver(() => {
      const qa = window.qaArchive;
      const phase = document.querySelector('main[data-archive-transition]')?.getAttribute('data-archive-transition');
      if (phase && qa.events.at(-1) !== phase) qa.events.push(phase);
      const handoff = document.querySelector('[data-workspace-handoff]');
      if (location.hash === '#/chat' && handoff && !qa.handoff) {
        qa.handoff = { kind: handoff.dataset.workspaceHandoff, durationMs: parseFloat(getComputedStyle(handoff).animationDuration) * 1000 };
        if (qa.openRequest) qa.openElapsed = performance.now() - qa.openRequest;
      }
    }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-archive-transition'] });
  }, options);
}

function project(page, id) {
  return page.locator(`[data-project-row="${id}"]`);
}

function wall(page) {
  return page.locator('[data-project-wall]');
}

async function home(page) {
  await page.goto(base + '#/home', { waitUntil: 'domcontentloaded' });
  await page.getByRole('heading', { name: heading, exact: true, level: 1 }).waitFor();
  assert.equal(await page.locator('vite-error-overlay').count(), 0);
}

async function settle(page, silentWindow = 300) {
  await page.waitForFunction(windowMs =>
    window.qaArchive.draws > 0 && performance.now() - window.qaArchive.lastDraw >= windowMs, silentWindow, { polling: 50 });
}

async function screenshot(page, name, canvas, region) {
  if (!process.env.QA_ARCHIVE_SCREENSHOTS) return;
  // Snapshot only the current frame to avoid waiting for the software WebGL compositor.
  if (canvas) await canvas.evaluate(async source => {
    const image = new Image();
    image.src = source.toDataURL('image/png');
    await image.decode();
    image.dataset.frameEvidence = '';
    Object.assign(image.style, { position: 'absolute', inset: '0', width: '100%', height: '100%' });
    source.style.visibility = 'hidden';
    source.parentElement.append(image);
  });
  try {
    const clip = region ? await region.boundingBox() : undefined;
    await page.screenshot({ path: path.join(output, name), clip, timeout: 30000 });
  } finally {
    if (canvas) await canvas.evaluate(source => {
      source.parentElement.querySelector('[data-frame-evidence]')?.remove();
      source.style.visibility = '';
    });
  }
}

async function verifyFallback(page, theme) {
  const fallback = wall(page).locator(`[data-archive-fallback="${theme}"]`);
  await fallback.waitFor();
  await fallback.evaluate(image => image.decode());
  assert.ok(await fallback.evaluate(image => image.naturalWidth >= 900 && image.naturalHeight >= 750));
  assert.equal(await fallback.getAttribute('alt'), '');
  assert.equal(await fallback.getAttribute('aria-hidden'), 'true');
  assert.equal(await wall(page).locator('canvas').count(), 0);
}

async function centerOf(locator) {
  const box = await locator.boundingBox();
  assert.ok(box && box.width > 0 && box.height > 0);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function selectCassette(canvas, previousId) {
  return canvas.evaluate(async (element, previousId) => {
    const box = element.getBoundingClientRect();
    const pressed = () => document.querySelector('[data-project-row][aria-pressed="true"]');
    const click = async (x, y) => {
      const init = { clientX: x, clientY: y, pointerType: 'mouse', button: 0, bubbles: true };
      element.dispatchEvent(new PointerEvent('pointerdown', init));
      element.dispatchEvent(new PointerEvent('pointerup', init));
      await new Promise(resolve => setTimeout(resolve, 0));
    };

    await click(box.left + 4, box.top + 4);
    if (pressed()?.dataset.projectRow !== previousId) throw Error('A blank screen position changed the project selection.');
    for (const yRatio of [0.5, 0.43, 0.57, 0.36, 0.64, 0.29, 0.71]) {
      for (const xRatio of [0.5, 0.45, 0.55, 0.4, 0.6, 0.35, 0.65, 0.3, 0.7]) {
        await click(box.left + box.width * xRatio, box.top + box.height * yRatio);
        const row = pressed();
        if (row?.dataset.projectRow !== previousId) {
          if (document.activeElement !== row) throw Error('A canvas selection did not focus its HTML row.');
          return row?.dataset.projectRow;
        }
      }
    }
    throw Error('Could not select a different visible project from the canvas.');
  }, previousId);
}

async function useLightweightRenderer(context) {
  // Keep UI timing and context-loss assertions independent of the software GPU's shader speed.
  // The occupancy case above this path uses the full production renderer and its real instance data.
  await context.route(/\/src\/features\/home\/scene\/scene\.ts(?:\?|$)/, route => route.fulfill({
    contentType: 'text/javascript',
    body: `export class ArchiveScene {
      constructor(host) {
        this.host = host;
        const canvas = document.createElement('canvas');
        const gl = canvas.getContext('webgl2');
        if (!gl) throw Error('Error creating WebGL context');
        this.renderer = { domElement: canvas, getContext: () => gl };
        host.append(canvas);
        this.resize();
      }
      async load() {}
      async prepare() {}
      resize() { this.renderer.domElement.width = 96; this.renderer.domElement.height = 64; }
      setProjects() { this.onInvalidate?.(); }
      selectProject() { this.onInvalidate?.(); }
      hoverProject() { this.onInvalidate?.(); }
      setProjectTransition(transition) { this.transition = transition; this.onInvalidate?.(); }
      setQuality() {}
      setReduced(reduced) { this.reduced = reduced; }
      refreshTheme() { this.onInvalidate?.(); }
      update(now) {
        const gl = this.renderer.getContext();
        gl.clearColor(0.63, 0.62, 0.60, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        window.qaArchive.draws++;
        window.qaArchive.lastDraw = performance.now();
        return !this.reduced && this.transition?.kind === 'opening' && now - this.transition.startedAt < 0.43;
      }
      dispose() {
        this.renderer.getContext().getExtension('WEBGL_lose_context')?.loseContext();
        this.renderer.domElement.remove();
      }
    }`,
  }));
}

async function check(browser, name, run, options = {}) {
  const { viewport = desktop, reducedMotion = 'no-preference', lightweightRenderer = false, ...fixture } = options;
  const context = await createContext(browser, viewport, true, reducedMotion, 'windows');
  try {
    await addFixture(context, fixture);
    if (lightweightRenderer) await useLightweightRenderer(context);
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    await run(page);
    console.log('PASS ' + name);
  } finally { await context.close(); }
}

(async () => {
  fs.mkdirSync(output, { recursive: true });
  const browser = await chromium.launch({
    channel: process.env.QA_BROWSER || 'msedge',
    headless: true,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  try {
    await check(browser, 'keyboard can enter a project while the lazy canvas request is held', async page => {
      let unblock;
      const released = new Promise(resolve => { unblock = resolve; });
      let notifyRequested;
      const requested = new Promise(resolve => { notifyRequested = resolve; });
      await page.route(/\/src\/features\/home\/ArchiveCanvas\.tsx(?:\?|$)/, async route => {
        notifyRequested();
        await released;
        await route.continue();
      });
      try {
        await home(page);
        await project(page, 'local').waitFor();
        await page.waitForFunction(() => document.querySelector('[data-project-wall]')?.dataset.state === 'pending');
        await Promise.race([requested, page.waitForTimeout(3000).then(() => { throw Error('Lazy canvas import was not requested'); })]);
        assert.equal(await wall(page).locator('canvas').count(), 0);
        await project(page, 'local').press('ArrowDown');
        assert.equal(await project(page, 'catalog').getAttribute('aria-pressed'), 'true');
        assert.equal(await project(page, 'catalog').evaluate(element => element === document.activeElement), true);
        await project(page, 'catalog').press('Enter');
        await page.waitForURL(base + '#/chat');
        await page.getByRole('banner').getByRole('button', { name: '切换项目：本地手册' }).waitFor();
        await page.waitForFunction(() => Number.isFinite(window.qaArchive.openElapsed));
        assert.ok(await page.evaluate(() => window.qaArchive.openElapsed) < 400);
        assert.equal(await page.locator('canvas').count(), 0);
      } finally {
        unblock();
        await page.unrouteAll({ behavior: 'wait' });
      }
    }, { reducedMotion: 'reduce' });

    await check(browser, 'occupancy, approval signal, hover, keyboard selection and rendering settle', async page => {
      await home(page);
      const canvas = page.locator(canvasSelector);
      await canvas.waitFor();
      await page.getByText('1 待审批任务', { exact: true }).waitFor();
      assert.equal(await page.getByRole('list', { name: '最近项目' }).getByRole('button').count(), 3);
      assert.equal(await page.getByRole('img').count(), 0);
      await settle(page);
      const firstDraws = await page.evaluate(() => window.qaArchive.draws);
      await page.waitForTimeout(360);
      assert.equal(await page.evaluate(() => window.qaArchive.draws), firstDraws);
      assert.equal(await page.evaluate(() => window.qaArchive.signals.has('light')), true, 'cinnabar is uploaded to a real instanced mesh');
      await screenshot(page, 'stage7-archive-light.png', canvas);

      const posesBeforeHover = await page.evaluate(() => window.qaArchive.poses.size);
      const hover = await centerOf(project(page, 'catalog'));
      await page.mouse.move(hover.x, hover.y);
      await page.waitForFunction(draws => window.qaArchive.draws > draws, firstDraws, { polling: 50 });
      await settle(page);
      assert.ok(await page.evaluate(() => window.qaArchive.poses.size) > posesBeforeHover, 'a row hover changes the real instance transform');
      assert.equal(await project(page, 'catalog').getAttribute('aria-pressed'), 'false');
      await project(page, 'local').press('ArrowDown');
      assert.equal(await project(page, 'catalog').getAttribute('aria-pressed'), 'true');
      assert.equal(await project(page, 'catalog').evaluate(element => element === document.activeElement), true);
      await settle(page);
      await screenshot(page, 'stage7-archive-selected.png', canvas);

      const beforeTheme = await page.evaluate(() => window.qaArchive.draws);
      await page.evaluate(async () => {
        const { useThemeStore } = await import('/src/stores/theme-store.ts');
        useThemeStore.getState().setTheme('dark');
      });
      await page.waitForFunction(draws => window.qaArchive.draws > draws, beforeTheme, { polling: 50 });
      await settle(page);
      assert.equal(await page.evaluate(() => window.qaArchive.signals.has('dark')), true, 'dark theme uploads its own cinnabar to the canvas');
      await screenshot(page, 'stage7-archive-dark.png', canvas);

      const selected = await selectCassette(canvas, 'catalog');
      assert.ok(['local', 'reviews'].includes(selected));
      assert.equal(await page.locator('[data-project-row][aria-pressed="true"]').count(), 1);
      assert.equal(page.url(), base + '#/home');
    }, { preserveCanvas: Boolean(process.env.QA_ARCHIVE_SCREENSHOTS) });

    await check(browser, 'double click opens, disposes WebGL, and keyboard return settles the cabinet', async page => {
      await home(page);
      await page.locator(canvasSelector).waitFor();
      await settle(page);
      const pick = await centerOf(project(page, 'catalog'));
      await page.mouse.dblclick(pick.x, pick.y);
      await page.waitForURL(base + '#/chat');
      await page.getByRole('banner').getByRole('button', { name: '切换项目：本地手册' }).waitFor();
      await page.waitForFunction(() => window.qaArchive.events.includes('opening'));
      const timing = await page.evaluate(() => window.qaArchive.openElapsed);
      const fade = await page.evaluate(() => window.qaArchive.handoff.durationMs);
      assert.ok(timing > 180 && timing + fade <= 730, 'animated open including fade required ' + (timing + fade) + ' ms');
      assert.equal(await page.locator('canvas').count(), 0);
      await page.waitForFunction(() => window.qaArchive.contexts.length > 0 && window.qaArchive.contexts.every(gl => gl.isContextLost()));
      await page.keyboard.press('Control+Shift+O');
      await page.waitForURL(base + '#/home');
      await page.getByRole('list', { name: '最近项目' }).waitFor();
      await page.locator(canvasSelector).waitFor();
      await page.waitForFunction(() => window.qaArchive.events.includes('returning'));
      await settle(page);
      assert.equal(await project(page, 'catalog').first().getAttribute('aria-pressed'), 'true');
    }, { lightweightRenderer: true });

    await check(browser, 'low graphics selects a static camera and uses the short workspace crossfade', async page => {
      await home(page);
      await page.locator(canvasSelector).waitFor();
      assert.equal(await page.locator(canvasSelector).locator('..').getAttribute('data-static'), 'true');
      await project(page, 'local').press('Enter');
      await page.waitForURL(base + '#/chat');
      await page.waitForFunction(() => Number.isFinite(window.qaArchive.openElapsed));
      assert.ok(await page.evaluate(() => window.qaArchive.openElapsed) < 400);
      assert.equal(await page.evaluate(() => window.qaArchive.events.includes('opening')), false);
      assert.deepEqual(await page.evaluate(() => window.qaArchive.handoff), { kind: 'paper', durationMs: 120 });
    }, { graphics: 'low', lightweightRenderer: true });

    await check(browser, 'first run shows an empty wall and prints the new directory once', async page => {
      await home(page);
      const steps = page.getByRole('list', { name: '首次使用' });
      const open = page.getByRole('button', { name: '打开目录', exact: true });
      await steps.getByRole('heading', { name: '1. 选择或启动模型', exact: true }).waitFor();
      await steps.getByRole('heading', { name: '2. 打开目录', exact: true }).waitFor();
      assert.equal(await page.getByRole('list', { name: '最近项目' }).count(), 0);
      assert.equal(await open.isDisabled(), true);
      await page.locator(canvasSelector).waitFor();
      await settle(page);
      await screenshot(page, 'stage7-archive-empty.png', page.locator(canvasSelector));
      await page.getByRole('combobox', { name: '选择已配置的 API 模型' }).press('Enter');
      await page.getByRole('option', { name: '测试 API' }).press('Enter');
      await page.getByText('已选择 测试 API', { exact: true }).waitFor();
      await open.press('Enter');
      await page.waitForURL(base + '#/chat');
      await page.getByRole('banner').getByRole('button', { name: '切换项目：新建项目' }).waitFor();
      const phases = await page.evaluate(() => window.qaArchive.events);
      assert.equal(phases.filter(phase => phase === 'printing').length, 1);
      assert.ok(phases.indexOf('opening') > phases.indexOf('printing'));
    }, { empty: true, lightweightRenderer: !process.env.QA_ARCHIVE_SCREENSHOTS, preserveCanvas: Boolean(process.env.QA_ARCHIVE_SCREENSHOTS) });

    await check(browser, 'WebGL initialization failure switches to themed static images without losing controls', async page => {
      await home(page);
      await verifyFallback(page, 'light');
      assert.equal(await page.locator('[data-project-wall]').getAttribute('data-state'), 'fallback');
      await page.evaluate(async () => {
        const { useThemeStore } = await import('/src/stores/theme-store.ts');
        useThemeStore.getState().setTheme('dark');
      });
      await verifyFallback(page, 'dark');
      await screenshot(page, 'stage7-archive-fallback.png');
      await project(page, 'local').press('ArrowDown');
      await project(page, 'catalog').press('Enter');
      await page.waitForURL(base + '#/chat');
      await page.getByRole('banner').getByRole('button', { name: '切换项目：本地手册' }).waitFor();
    }, { blockWebGL: true });

    await check(browser, 'loss of an active WebGL context keeps the current project selection', async page => {
      await home(page);
      await page.locator(canvasSelector).waitFor();
      await project(page, 'local').press('ArrowDown');
      await page.evaluate(() => {
        const gl = window.qaArchive.contexts.at(-1);
        const extension = gl.getExtension('WEBGL_lose_context');
        if (!extension) throw Error('Fixture requires the WebGL context loss extension.');
        extension.loseContext();
      });
      await verifyFallback(page, 'light');
      assert.equal(await project(page, 'catalog').getAttribute('aria-pressed'), 'true');
      await page.getByRole('button', { name: '打开所选项目' }).press('Enter');
      await page.waitForURL(base + '#/chat');
    }, { reducedMotion: 'reduce', lightweightRenderer: true });

    await check(browser, 'narrow startup fits and remains operable with the keyboard', async page => {
      await home(page);
      await project(page, 'local').waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.equal(await page.locator('canvas').count(), 0);
      await screenshot(page, 'stage7-archive-mobile.png');
      await project(page, 'local').press('End');
      await project(page, 'reviews').press('Enter');
      await page.waitForURL(base + '#/chat');
      await page.getByRole('button', { name: '打开项目与会话' }).press('Enter');
      await page.getByRole('dialog', { name: '项目与会话' }).getByRole('button', { name: '切换项目：采样记录' }).waitFor();
    }, { viewport: phone, reducedMotion: 'reduce' });

    await check(browser, 'development proof shows every cardinality, approval, theme and fallback state', async page => {
      await page.goto(base + '#/__design');
      const demo = page.getByRole('region', { name: '项目档案墙' });
      await demo.getByRole('heading', { name: '项目档案墙' }).evaluate(element => element.scrollIntoView({ block: 'center' }));
      await demo.getByText('暂无项目。').waitFor();
      await demo.locator('[data-loaded="true"] canvas').waitFor();
      const examples = demo.getByRole('list', { name: '设计示例项目' });
      await demo.getByRole('button', { name: '1 个项目' }).press('Enter');
      assert.equal(await examples.getByRole('listitem').count(), 1);
      await demo.getByRole('button', { name: '多个项目' }).press('Enter');
      assert.equal(await examples.getByRole('listitem').count(), 3);
      await demo.getByRole('button', { name: '有待审批' }).press('Enter');
      await demo.getByText('2 待审批任务').waitFor();
      await demo.getByRole('button', { name: '暗色', exact: true }).press('Enter');
      assert.equal(await demo.locator('[data-design-archive-view]').getAttribute('data-archive-theme'), 'dark');
      await settle(page);
      await screenshot(page, 'stage7-archive-design.png', demo.locator('canvas'), demo);
      await demo.getByRole('button', { name: 'WebGL 失败回退' }).press('Enter');
      await demo.locator('[data-archive-fallback="dark"]').evaluate(image => image.decode());
      assert.equal(await demo.locator('canvas').count(), 0);
      assert.equal(await examples.getByRole('listitem').count(), 3);
    }, { lightweightRenderer: !process.env.QA_ARCHIVE_SCREENSHOTS, preserveCanvas: Boolean(process.env.QA_ARCHIVE_SCREENSHOTS) });
    const unexpected = errors.filter(message => !message.includes('Error creating WebGL context'));
    assert.deepEqual(unexpected, []);
  } finally { await browser.close(); }
})().catch(error => {
  console.error(error);
  console.error(errors);
  process.exitCode = 1;
});
