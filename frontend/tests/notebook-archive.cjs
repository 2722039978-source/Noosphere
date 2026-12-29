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
  return context.addInitScript(async ({ empty, blockWebGL, graphics, preserveCanvas, summary, benchmark }) => {
    if (!/^https?:$/.test(location.protocol)) return;
    if (!window.qa || !window.__TAURI_INTERNALS__) {
      await new Promise(resolve => window.addEventListener('noosphere-qa-fixture-ready', resolve, { once: true }));
    }
    // Headless SwiftShader can idle its compositor without delivering another display RAF.
    // Keep frame requests asynchronous while letting the fixture observe the real renderer.
    if (!benchmark) window.requestAnimationFrame = callback => setTimeout(() => callback(performance.now()), 16);
    if (!benchmark) window.cancelAnimationFrame = clearTimeout;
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
    window.qaArchive = { contexts: [], draws: 0, lastDraw: 0, attempts: 0, events: [], approvalCalls: [], signals: new Set(), poses: new Set() };
    window.qaArchive.reveals = [];
    document.addEventListener('animationstart', event => {
      if (!event.target.matches?.('.ns-archive-poster') || event.pseudoElement) return;
      const wall = event.target.closest('[data-project-wall]');
      window.qaArchive.reveals.push({
        animation: event.animationName,
        ready: wall?.dataset.state === 'ready' && !!wall.querySelector('[data-loaded="true"] canvas'),
        interactive: getComputedStyle(event.target).pointerEvents !== 'none',
        single: event.target.querySelector('img').src.endsWith('/archive-return.webp'),
      });
    });
    localStorage.setItem('noosphere-experience-v1', JSON.stringify({ graphics: graphics || 'high', boot: false }));
    localStorage.setItem('noosphere-theme', 'dark');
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
          window.qaArchive.approvalCalls.push([command, payload.workspaceId]);
          if (benchmark) {
            const ws = window.qa.workspaces.find(item => item.id === payload.workspaceId);
            const runs = Array.from({ length: 40 }, (_, i) => ({ ...pendingRun, id: ws.id + '-' + i,
              workspace_id: ws.id, project: { path: ws.project_path } }));
            return { runs, pending_approvals: { [runs[0].id]: { [ws.project_path]: 1 } } };
          }
          if (summary) {
            const runs = payload.workspaceId === first.id ? [
              pendingRun, { ...pendingRun, id: 'v2', status: 'waiting_approval' },
              { ...pendingRun, id: 'other-path', status: 'waiting_approval', project: { path: '/elsewhere' } },
              { ...pendingRun, id: 'old-root' },
            ] : [];
            return { runs, pending_approvals: { [pendingRun.id]: { [first.project_path]: 2 }, 'old-root': { '/elsewhere': 1 } } };
          }
          return { runs: !empty && payload.workspaceId === first.id ? [pendingRun] : [] };
        case 'list_agent_actions':
          window.qaArchive.approvalCalls.push([command, payload.workspaceId, payload.runId]);
          return { actions: !empty && payload.runId === pendingRun.id ? [pendingAction] : [] };
        case 'list_knowledge':
          if (summary && payload.countOnly) {
            const ws = window.qa.workspaces.find(item => item.id === payload.workspaceId);
            return { count: 17, workspace_id: ws.id, project_path: ws.project_path };
          }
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
    const signalColors = Object.entries({ approval: [255, 123, 104], hover: [185, 228, 50] })
      .map(([signal, rgb]) => [signal, rgb.map(linear)]);
    function observeInstanceBuffers(values) {
      if (!(values instanceof Float32Array) || values.length < 120 || values.length > 12000) return;
      const { signals, poses } = window.qaArchive;
      // The guide has one RGB value per cassette in the five columns of 32.
      if (values.length === 5 * 32 * 3) {
        for (let offset = 0; offset < values.length; offset += 3) {
          for (const [signal, rgb] of signalColors) {
            if (rgb.every((component, channel) => Math.abs(component - values[offset + channel]) < 0.002)) {
              signals.add(signal);
            }
          }
        }
      }
      if (values.length === 5 * 32 * 16) {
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
          if (qa.frames && performance.now() - qa.lastDraw > 25) {
            qa.frames.push([Math.round(performance.now() - qa.measureStart), document.querySelector('[data-loaded="true"]')?.dataset.static]);
          }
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
    new MutationObserver(records => {
      const qa = window.qaArchive;
      const phase = document.querySelector('main[data-archive-transition]')?.getAttribute('data-archive-transition');
      if (phase && qa.events.at(-1) !== phase) qa.events.push(phase);
      if (location.hash !== '#/chat' || qa.handoff) return;
      for (const { addedNodes } of records) {
        for (const node of addedNodes) {
          if (!(node instanceof Element)) continue;
          const selector = '[data-workspace-handoff]';
          const handoff = node.matches(selector) ? node : node.querySelector(selector);
          if (!handoff) continue;
          // The inline duration survives even if a short-lived overlay has already been detached.
          qa.handoff = {
            kind: handoff.dataset.workspaceHandoff,
            durationMs: parseFloat(handoff.style.getPropertyValue('--archive-fade-time')),
          };
          if (qa.openRequest) qa.openElapsed = performance.now() - qa.openRequest;
          return;
        }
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

async function waitForRealCanvas(page) {
  await page.waitForFunction(selector => document.querySelector(selector) !== null, canvasSelector,
    { polling: 50, timeout: 60000 });
  const canvas = page.locator(canvasSelector);
  assert.equal(await canvas.isVisible(), true);
  return canvas;
}

async function pauseArchiveClock(page) {
  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 2000));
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
  const fallback = page.locator(`[data-project-wall][data-state="fallback"] [data-archive-fallback="${theme}"]`);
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
      for (const xRatio of [0.65, 0.6, 0.7, 0.55, 0.75, 0.5, 0.8, 0.45, 0.85, 0.4, 0.9, 0.35]) {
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
      setLayout() { this.onInvalidate?.(); }
      setProjects() { this.onInvalidate?.(); }
      selectProject() { this.onInvalidate?.(); }
      hoverProject() { this.onInvalidate?.(); }
      setInspecting() {}
      triggerEntrance() {}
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
    if (!fixture.benchmark && !lightweightRenderer && !fixture.blockWebGL && !fixture.preserveCanvas && process.env.QA_ARCHIVE_GPU !== 'native') {
      // Keep the actual CSS layout and scene while reducing software framebuffer work.
      await context.addInitScript(() => Object.defineProperty(window, 'devicePixelRatio', { value: 0.4 }));
    }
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
    args: process.env.QA_ARCHIVE_GPU === 'native' ? [] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  try {
    if (process.env.QA_ARCHIVE_BENCHMARK) {
      const samples = [];
      for (let round = 0; round < 3; round++) {
        await check(browser, 'archive idle 3 × 40, wake and enter', async page => {
          await home(page);
          await waitForRealCanvas(page);
          await page.waitForFunction(() => document.querySelectorAll('[data-project-row][data-project-signal="approval"]').length === 3);
          await page.waitForFunction(() => document.querySelector('[data-project-wall][data-state="ready"]'));
          await page.mouse.move(1050, 410);
          await page.evaluate(() => { qaArchive.measureStart = performance.now(); qaArchive.frames = []; });
          await page.waitForTimeout(4200);
          const idle = await page.evaluate(() => qaArchive.draws);
          await page.waitForTimeout(4000);
          const result = await page.evaluate(n => ({
            draws: qaArchive.draws - n, frames: qaArchive.frames, calls: qaArchive.approvalCalls,
            approvals: document.querySelectorAll('[data-project-row][data-project-signal="approval"]').length,
          }), idle);
          console.log(JSON.stringify(result));
          samples.push(result.draws);
          assert.equal(result.approvals, 3);
          assert.equal(result.calls.some(([cmd]) => cmd === 'list_agent_actions'), false);
          await page.mouse.move(1100, 420);
          await page.waitForFunction(n => qaArchive.draws > n, idle, { polling: 50 });
          await project(page, 'local').press('ArrowDown');
          await project(page, 'catalog').press('Enter');
          await page.waitForURL(base + '#/chat');
        }, { graphics: 'auto', benchmark: true, summary: true });
      }
      assert.deepEqual(samples, [0, 0, 0]);
      return;
    }
    await check(browser, 'keyboard can enter a project while the lazy canvas request is held', async page => {
      await page.clock.install();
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
        await pauseArchiveClock(page);
        await page.keyboard.press('Enter');
        await page.clock.runFor(399);
        await page.waitForURL(base + '#/chat');
        await page.getByRole('banner').getByRole('button', { name: '切换项目：本地手册' }).waitFor();
        await page.waitForFunction(() => Number.isFinite(window.qaArchive.openElapsed));
        assert.ok(await page.evaluate(() => window.qaArchive.openElapsed) < 400);
        assert.equal(await page.locator('canvas').count(), 0);
        await page.clock.resume();
      } finally {
        unblock();
        await page.unrouteAll({ behavior: 'wait' });
      }
    }, { reducedMotion: 'reduce' });

    await check(browser, 'the poster survives a delayed GPU and follows the actual reveal animation', async page => {
      await page.addInitScript(() => {
        const gl = WebGL2RenderingContext.prototype;
        const wait = gl.clientWaitSync;
        window.holdFrame = true;
        gl.clientWaitSync = function (...args) {
          if (window.holdFrame) { window.frameWaiting = true; return this.TIMEOUT_EXPIRED; }
          return wait.apply(this, args);
        };
        document.addEventListener('animationstart', event => {
          if (event.animationName !== 'ns-archive-scan') return;
          const scan = event.target.getAnimations().find(a => a.animationName === event.animationName);
          scan.pause();
          window.heldScan = scan;
        });
      });
      await home(page);
      await page.waitForFunction(() => window.frameWaiting, null, { polling: 50 });
      assert.equal(await wall(page).getAttribute('data-state'), 'pending');
      assert.equal(await wall(page).locator('[data-archive-fallback]').count(), 1);
      assert.equal(await page.locator(canvasSelector).count(), 0);
      await project(page, 'catalog').click();
      assert.equal(await project(page, 'catalog').getAttribute('aria-pressed'), 'true');
      await page.evaluate(() => { window.holdFrame = false; });
      await page.waitForFunction(() => window.heldScan?.playState === 'paused');
      await page.waitForTimeout(800);
      assert.equal(await wall(page).locator('.ns-archive-poster[data-exit="scan"]').count(), 1);
      await page.evaluate(() => window.heldScan.cancel());
      await wall(page).locator('.ns-archive-poster').waitFor({ state: 'detached' });
      assert.equal(await wall(page).getAttribute('data-state'), 'ready');
    }, { lightweightRenderer: true });

    await check(browser, 'task summaries include both approval flows without fetching proposals', async page => {
      await home(page);
      await project(page, 'local').getByText('2 待审批任务', { exact: true }).waitFor();
      await project(page, 'local').getByTitle('记忆').filter({ hasText: '17' }).waitFor();
      assert.equal(await page.locator('[data-project-signal="approval"]').count(), 1);
      assert.equal(await page.evaluate(() => qaArchive.approvalCalls.some(([cmd]) => cmd === 'list_agent_actions')), false);
    }, { graphics: 'off', summary: true });

    await check(browser, 'the real archive spans the stage, renders its approval signal and continues drawing', async page => {
      await home(page);
      assert.equal(await page.evaluate(() => window.qa.workspaces.length), 3);
      // Start sampling at the first frame. By the end of the CSS reveal a
      // fast renderer can already be asleep with no further input.
      const canvas = await waitForRealCanvas(page);
      const baseline = await page.evaluate(() => ({ draws: window.qaArchive.draws, poses: window.qaArchive.poses.size }));
      try {
        await page.waitForFunction(() => Boolean(document.querySelector('[data-project-row="local"][data-project-signal="approval"]')),
          null, { polling: 50, timeout: 60000 });
      } catch (error) {
        const state = await page.evaluate(() => ({ online: navigator.onLine,
          calls: window.qaArchive.approvalCalls.slice(-12),
          rows: [...document.querySelectorAll('[data-project-row]')].map(row => ({ id: row.dataset.projectRow, signal: row.dataset.projectSignal })),
        }));
        throw Error('The approval marker did not settle ' + JSON.stringify(state), { cause: error });
      }
      assert.equal(await page.getByText('1 待审批任务', { exact: true }).isVisible(), true);
      const composition = await page.evaluate(() => {
        const stage = document.querySelector('.ns-project-board').getBoundingClientRect();
        const wall = document.querySelector('[data-project-wall]').getBoundingClientRect();
        const index = document.querySelector('.ns-project-index').getBoundingClientRect();
        return { stage: [stage.width, stage.height], wall: [wall.width, wall.height],
          index: [index.x - wall.x, index.y - wall.y, index.width] };
      });
      assert.deepEqual(composition.wall, composition.stage, 'the canvas spans the entire stage');
      assert.deepEqual(composition.index.slice(0, 2), [18, 18], 'the index is an inset overlay');
      const expectedIndexWidth = Math.min(404, Math.max(368, desktop.width * 0.28));
      assert.ok(Math.abs(composition.index[2] - expectedIndexWidth) < 1);
      assert.equal(await page.getByRole('list', { name: '最近项目' }).getByRole('button').count(), 3);
      assert.equal(await page.getByRole('img').count(), 0);
      await page.waitForFunction(() => window.qaArchive.signals.has('approval'), null, { polling: 50 });
      await page.locator('.ns-archive-poster').waitFor({ state: 'detached' });
      assert.deepEqual(await page.evaluate(() => window.qaArchive.reveals), [
        { animation: 'ns-archive-scan', ready: true, interactive: false, single: false },
      ], 'only reveal rendered frames and never block pointer input');
      await page.waitForFunction(({ draws, poses }) => window.qaArchive.draws > draws && window.qaArchive.poses.size > poses,
        baseline, { polling: 50 });
      await screenshot(page, 'stage7-archive-dark.png', canvas);
      const beforeHover = await page.evaluate(() => qaArchive.draws);
      await page.mouse.move(1050, 410);
      assert.equal(await canvas.evaluate(el => el.matches(':hover')), true);
      await page.waitForTimeout(1900);
      // An overloaded GPU can leave a long gap between two moving frames.
      // Verify that a frame responded to input and the spring actually settled.
      await page.waitForFunction(draws => qaArchive.draws > draws &&
        document.querySelector('[data-loaded="true"][data-rest] canvas'), beforeHover, { polling: 50 });
      await settle(page, 550);
      const idle = await page.evaluate(() => qaArchive.draws);
      await page.waitForTimeout(420);
      assert.equal(await page.evaluate(() => qaArchive.draws), idle, 'a stationary pointer must let the GPU sleep');
      await page.mouse.move(1100, 420);
      await page.waitForFunction(n => qaArchive.draws > n, idle, { polling: 50 });
    }, { preserveCanvas: Boolean(process.env.QA_ARCHIVE_SCREENSHOTS) });

    await check(browser, 'the real scene accepts hover, keyboard selection and pointer picks in static mode', async page => {
      await home(page);
      const canvas = await waitForRealCanvas(page);
      assert.equal(await canvas.locator('..').getAttribute('data-static'), 'true');
      await settle(page);
      assert.deepEqual(await page.evaluate(() => window.qaArchive.reveals), [], 'no scan in reduced motion');
      const staticDraws = await page.evaluate(() => window.qaArchive.draws);
      await page.waitForTimeout(360);
      assert.equal(await page.evaluate(() => window.qaArchive.draws), staticDraws, 'the static scene stops submitting idle frames');

      assert.equal(await page.evaluate(() => window.qaArchive.signals.has('hover')), false);
      const hover = await centerOf(project(page, 'catalog'));
      await page.mouse.move(hover.x, hover.y);
      await page.waitForFunction(() => window.qaArchive.signals.has('hover'), null, { polling: 50 });
      assert.equal(await project(page, 'catalog').getAttribute('aria-pressed'), 'false');
      const previousDraws = await page.evaluate(() => window.qaArchive.draws);
      await project(page, 'local').press('ArrowDown');
      assert.equal(await project(page, 'catalog').getAttribute('aria-pressed'), 'true');
      assert.equal(await project(page, 'catalog').evaluate(element => element === document.activeElement), true);
      await page.waitForFunction(draws => window.qaArchive.draws > draws, previousDraws, { polling: 50 });
      await screenshot(page, 'stage7-archive-selected.png', canvas);

      const selected = await selectCassette(canvas, 'catalog');
      assert.ok(['local', 'reviews'].includes(selected));
      assert.equal(await page.locator('[data-project-row][aria-pressed="true"]').count(), 1);
      assert.equal(page.url(), base + '#/home');
    }, { graphics: 'low', reducedMotion: 'reduce', preserveCanvas: Boolean(process.env.QA_ARCHIVE_SCREENSHOTS) });

    await check(browser, 'wave and Mobius share one canvas, project and persisted arrangement', async page => {
      await home(page);
      const canvas = await waitForRealCanvas(page);
      const button = name => page.getByRole('button', { name, exact: true });
      const group = page.getByRole('group', { name: '档案排列', exact: true });
      await group.waitFor();
      const arranged = name => page.locator('[data-loaded="true"][data-arrangement="' + name + '"]').waitFor();
      assert.equal(await button('波浪').getAttribute('aria-pressed'), 'true');
      await arranged('wave');
      await project(page, 'local').press('ArrowDown');
      await canvas.evaluate(element => { window.qaArchive.canvas = element; });
      await button('莫比乌斯环').press('Enter');
      await arranged('mobius');
      assert.equal(await button('莫比乌斯环').getAttribute('aria-pressed'), 'true');
      assert.equal(await project(page, 'catalog').getAttribute('aria-pressed'), 'true');
      assert.equal(await canvas.evaluate(element => element === window.qaArchive.canvas), true);
      await button('检视').click();
      await page.locator('[data-inspection="ready"]').waitFor();
      await page.keyboard.press('Escape');
      await arranged('mobius');
      assert.equal(await button('莫比乌斯环').getAttribute('aria-pressed'), 'true');
      await button('波浪').click();
      await arranged('wave');
      await button('莫比乌斯环').click();
      await arranged('mobius');
      assert.equal(await canvas.evaluate(element => element === window.qaArchive.canvas), true);
      assert.equal(await project(page, 'catalog').getAttribute('aria-pressed'), 'true');
      await page.reload();
      await waitForRealCanvas(page);
      await arranged('mobius');
      assert.equal(await button('莫比乌斯环').getAttribute('aria-pressed'), 'true');
      await button('波浪').click();
      await arranged('wave');
      assert.equal(await button('波浪').getAttribute('aria-pressed'), 'true');
    }, { graphics: 'low', reducedMotion: 'reduce' });

    await check(browser, 'static posters follow the layout choice without creating a WebGL canvas', async page => {
      await home(page);
      await verifyFallback(page, 'dark');
      const image = wall(page).locator('[data-archive-fallback]');
      assert.match(await image.getAttribute('src'), /archive-wave\.webp$/);
      await page.getByRole('button', { name: '莫比乌斯环', exact: true }).click();
      await verifyFallback(page, 'dark');
      assert.match(await image.getAttribute('src'), /archive-fallback-dark\.webp$/);
      await page.getByRole('button', { name: '波浪', exact: true }).click();
      await verifyFallback(page, 'dark');
      assert.match(await image.getAttribute('src'), /archive-wave\.webp$/);
    }, { graphics: 'off' });

    await check(browser, 'double click opens, disposes WebGL, and keyboard return settles the cabinet', async page => {
      await page.clock.install();
      await home(page);
      await page.locator(canvasSelector).waitFor();
      const pick = await centerOf(project(page, 'catalog'));
      // Drive the transition clock while keeping the real WebGL context and navigation.
      await pauseArchiveClock(page);
      await page.mouse.dblclick(pick.x, pick.y);
      await page.clock.runFor(180);
      assert.equal(page.url(), base + '#/home');
      await page.clock.runFor(520);
      await page.waitForURL(base + '#/chat');
      await page.getByRole('banner').getByRole('button', { name: '切换项目：本地手册' }).waitFor();
      await page.waitForFunction(() => window.qaArchive.events.includes('opening'));
      await page.waitForFunction(() => Number.isFinite(window.qaArchive.openElapsed) &&
        Number.isFinite(window.qaArchive.handoff?.durationMs), null, { polling: 50 });
      const { timing, fade } = await page.evaluate(() => ({
        timing: window.qaArchive.openElapsed, fade: window.qaArchive.handoff.durationMs,
      }));
      assert.ok(timing > 180 && timing + fade <= 730, 'animated open including fade required ' + (timing + fade) + ' ms');
      await page.clock.resume();
      assert.equal(await page.locator('canvas').count(), 0);
      await page.waitForFunction(() => window.qaArchive.contexts.length > 0 && window.qaArchive.contexts.every(gl => gl.isContextLost()));
      await page.keyboard.press('Control+Shift+O');
      await page.waitForURL(base + '#/home');
      await page.getByRole('list', { name: '最近项目' }).waitFor();
      await page.locator(canvasSelector).waitFor();
      await page.waitForFunction(() => window.qaArchive.events.includes('returning'));
      await page.locator('main[data-archive-transition="idle"]').waitFor();
      assert.deepEqual(await page.evaluate(() => window.qaArchive.reveals.at(-1)), {
        animation: 'ns-archive-crossfade', ready: true, interactive: false, single: true,
      }, 'the returning model should match the single plate, not the loop');
      assert.equal(await project(page, 'catalog').getAttribute('aria-pressed'), 'true');
    }, { lightweightRenderer: true });

    await check(browser, 'low graphics selects a static camera and uses the short workspace crossfade', async page => {
      await page.clock.install();
      await home(page);
      await page.locator(canvasSelector).waitFor();
      assert.equal(await page.locator(canvasSelector).locator('..').getAttribute('data-static'), 'true');
      await project(page, 'local').focus();
      await pauseArchiveClock(page);
      await page.keyboard.press('Enter');
      await page.clock.runFor(399);
      await page.waitForURL(base + '#/chat');
      await page.waitForFunction(() => Number.isFinite(window.qaArchive.openElapsed));
      assert.ok(await page.evaluate(() => window.qaArchive.openElapsed) < 400);
      assert.equal(await page.evaluate(() => window.qaArchive.events.includes('opening')), false);
      assert.deepEqual(await page.evaluate(() => window.qaArchive.handoff), { kind: 'paper', durationMs: 120 });
      await page.clock.resume();
    }, { graphics: 'low', lightweightRenderer: true });

    await check(browser, 'the entire project index, including a second page, supports inspection', async page => {
      await page.addInitScript(async () => {
        if (!/^https?:$/.test(location.protocol)) return;
        if (!window.qa) await new Promise(resolve => window.addEventListener('noosphere-qa-fixture-ready', resolve, { once: true }));
        const [first] = window.qa.workspaces;
        for (let i = 4; i <= 15; i++) window.qa.workspaces.push({
          ...first, id: 'extra-' + i, name: '附加工作区 ' + i, project_path: 'D:/Fixtures/Archive/' + i,
        });
      });
      await home(page);
      const rows = page.getByRole('list', { name: '最近项目' }).getByRole('button');
      await rows.nth(14).waitFor();
      await page.locator(canvasSelector).waitFor({ timeout: 60000 });
      await rows.first().press('End');
      // The row receives focus before React commits the page containing its cassette.
      await rows.last().and(page.locator(':focus[aria-pressed="true"]')).waitFor();
      assert.equal(await rows.last().getAttribute('aria-pressed'), 'true');
      const controls = page.getByRole('group', { name: '档案控制台' });
      await controls.getByRole('button', { name: '检视', exact: true }).click();
      await page.locator('[data-project-wall] [data-inspection="ready"]').waitFor();
      await controls.getByRole('button', { name: '下一个项目', exact: true }).click();
      await page.locator('[data-project-wall] [data-inspection="preview"]').waitFor();
      assert.equal(await rows.first().getAttribute('aria-pressed'), 'true');
      await controls.getByRole('button', { name: '上一个项目', exact: true }).click();
      assert.equal(await rows.last().getAttribute('aria-pressed'), 'true');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    }, { graphics: 'low' });

    await check(browser, 'first run can inspect a blank specimen without adding a project', async page => {
      await home(page);
      const controls = page.getByRole('group', { name: '档案控制台' });
      const specimen = controls.getByRole('button', { name: '检视样片', exact: true });
      await specimen.waitFor({ timeout: 60000 });
      await specimen.click();
      await page.locator('[data-project-wall] [data-inspection="ready"]').waitFor();
      await controls.getByRole('button', { name: '放大', exact: true }).click();
      await controls.getByRole('button', { name: '复位视角' }).filter({ hasText: '120%' }).waitFor();
      await page.keyboard.press('Escape');
      await specimen.waitFor();
      assert.equal(await page.locator('[data-project-row]').count(), 0);
      assert.equal(await page.getByRole('button', { name: '打开目录', exact: true }).isDisabled(), true);
      assert.equal(await page.evaluate(() => window.qa.workspaces.some(item => !!item.project_path)), false);
    }, { empty: true, graphics: 'low' });

    await check(browser, 'first run shows an empty wall and prints the new directory once', async page => {
      await home(page);
      const steps = page.getByRole('list', { name: '首次使用' });
      const open = page.getByRole('button', { name: '打开目录', exact: true });
      await steps.getByRole('heading', { name: '1. 选择或启动模型', exact: true }).waitFor();
      await steps.getByRole('heading', { name: '2. 打开目录', exact: true }).waitFor();
      assert.equal(await page.getByRole('list', { name: '最近项目' }).count(), 0);
      assert.equal(await open.isDisabled(), true);
      await page.locator(canvasSelector).waitFor({ timeout: 60000 });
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

    await check(browser, 'WebGL initialization failure switches to dark static image without losing controls', async page => {
      await home(page);
      await verifyFallback(page, 'dark');
      assert.equal(await page.locator('[data-project-wall]').getAttribute('data-state'), 'fallback');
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
      await verifyFallback(page, 'dark');
      assert.equal(await project(page, 'catalog').getAttribute('aria-pressed'), 'true');
      await page.getByRole('button', { name: '进入工作区' }).press('Enter');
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
      await demo.locator('[data-loaded="true"] canvas').waitFor({ timeout: 60000 });
      const examples = demo.getByRole('list', { name: '设计示例项目' });
      await demo.getByRole('button', { name: '1 个项目' }).press('Enter');
      assert.equal(await examples.getByRole('listitem').count(), 1);
      await demo.getByRole('button', { name: '多个项目' }).press('Enter');
      assert.equal(await examples.getByRole('listitem').count(), 3);
      await demo.getByRole('button', { name: '有待审批' }).press('Enter');
      await demo.getByText('2 待审批任务').waitFor();
      assert.equal(await demo.locator('[data-design-archive-view]').getAttribute('data-archive-theme'), 'dark');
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
