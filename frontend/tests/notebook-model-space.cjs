// Run against the Vite dev server with isolated, read-only model engineering fixtures.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { createContext, errors } = require('./ui-regression.cjs');

const base = process.env.QA_URL || 'http://127.0.0.1:1420/';
const output = process.env.QA_OUTPUT || path.resolve('qa-output');
const modelNav = [
  ['本地模型', '/models/local'],
  ['API 连接', '/models/api'],
  ['连接检查', '/models/check'],
  ['实验与数据集', '/models/lab'],
  ['评测报告', '/models/reports'],
  ['发布', '/models/releases'],
  ['运行状态', '/models/status'],
];
const legacyRoutes = [
  ['/gateway', '/models/local'],
  ['/model-hub', '/models/local'],
  ['/model-hub/config', '/models/api'],
  ['/model-check', '/models/check'],
  ['/model-lab', '/models/lab'],
  ['/model-lab/datasets', '/models/lab/datasets'],
  ['/evaluation-reports', '/models/reports'],
  ['/evaluation-reports/former-report', '/models/reports/former-report'],
  ['/release-center', '/models/releases'],
  ['/release-center/simulation-v6', '/models/releases/simulation-v6'],
  ['/devops', '/models/status'],
];

function addModelFixture(context) {
  return context.addInitScript(() => {
    const policyHash = 'a'.repeat(64);
    const evidenceHash = 'b'.repeat(64);
    const policy = {
      id: 'simulation-demo-v1', version: 'fixture', mode: 'simulation',
      policy_hash: policyHash, release_rules: [], rollback_rules: [],
    };
    const stable = { id: 'stable-v6', model_name: '稳定样本', digest: 'c'.repeat(64) };
    const candidate = { id: 'candidate-v6', model_name: '候选样本', digest: 'd'.repeat(64) };
    const release = {
      id: 'simulation-v6', workspace_id: 'local', workflow_id: 'codelens.codetask.go.v1',
      filter_hash: 'e'.repeat(64), mode: 'simulation', state: 'DRAFT', paused_from: '',
      stable_revision_id: stable.id, candidate_revision_id: candidate.id,
      previous_stable: '', policy_id: policy.id, report_id: 'report-v6',
      revision: 1, route_epoch: 0, target_bps: 0, admission_enabled: false, closed_at: '',
      simulation: {
        version: 'simulation-v1', authorization: 'synthetic', clock_seconds: 0,
        source: 'simulation_replay', offline_source: 'offline_fixture', stages: [], alerts: [], events: [],
      },
    };
    const livePolicy = {
      window_seconds: 60, minimum_samples_per_arm: 2, minimum_feedback_per_arm: 1,
      maximum_error_rate: 0.1, maximum_bad_feedback_rate: 0.2,
      maximum_latency_ratio: 1.2, auto_pause_consecutive_errors: 2,
    };
    const live = {
      id: 'live-fixture-v6', workspace_id: 'local', title: '发布核对工作区', mode: 'live',
      stable, candidate, policy: livePolicy, state: 'DRAFT', target_bps: 500,
      revision: 1, route_epoch: 0, window_started_at: '', event_sequence: 0,
    };
    const emptyArm = {
      requests: 0, successful: 0, errors: 0, pending: 0,
      feedback: 0, bad_feedback: 0, latency_samples: 0,
      mean_latency_ms: null, error_rate: null, bad_feedback_rate: null,
    };

    window.qa.releaseOperations = [];
    window.qa.preview = { allowed: false, revision: 1, wrongHash: false };
    const invoke = window.__TAURI_INTERNALS__.invoke.bind(window.__TAURI_INTERNALS__);
    window.__TAURI_INTERNALS__.invoke = async (command, payload) => {
      if (command !== 'model_engineering') return invoke(command, payload);
      const { request } = payload;
      window.qa.releaseOperations.push(request.operation);
      switch (request.operation) {
        case 'environment':
          throw { code: 'UNAVAILABLE', message: '夹具没有本机运行环境。' };
        case 'list_models':
          return { models: [], next_cursor: '' };
        case 'list_profiles':
          return { profiles: [], next_cursor: '' };
        case 'list_datasets':
          return { datasets: [], next_cursor: '' };
        case 'list_evaluations':
          return { evaluations: [], next_cursor: '' };
        case 'list_policies':
          return { policies: [policy] };
        case 'list_releases':
          return { releases: [release], next_cursor: '' };
        case 'get_release':
          return release;
        case 'release_events':
        case 'live_canary_events':
          return { events: [], next_after: 0 };
        case 'get_report':
          if (request.id !== release.report_id) throw { code: 'NOT_FOUND', message: '没有此夹具报告。' };
          return {
            report: {
              id: release.report_id, evaluation_id: 'evaluation-v6',
              counts: { paired_complete: 12 }, categories: {
                build: { stable: { pass: 12, scored: 12 }, candidate: { pass: 12, scored: 12 } },
              },
              pair_matrix: [12, 0, 0, 0], selected: [], superseded: [],
            },
            promotion_eligibility: { eligible: true, reasons: [] },
          };
        case 'get_evaluation':
          return { evaluation: { id: request.id, manifest: { stable, candidate, environment: {} } } };
        case 'preview_release': {
          const { allowed, revision, wrongHash } = window.qa.preview;
          return {
            release_id: release.id, revision, next_state: 'OFFLINE_EVAL',
            evidence_hash: wrongHash ? 'f'.repeat(64) : evidenceHash,
            decision: {
              allowed, policy_hash: policyHash, evidence_hash: evidenceHash,
              rules: [{
                id: 'offline_minimum', observed: allowed ? 12 : 3, required: 12, unit: '例',
                evidence_ids: ['case-v6'], status: allowed ? 'pass' : 'insufficient',
                reason: allowed ? '独立案例达到门槛' : '独立案例不足',
                sample_count: allowed ? 12 : 3, observation_window_ns: 0,
              }],
              reasons: allowed ? [] : ['需要更多独立案例。'],
            },
          };
        }
        case 'list_live_canaries':
          return { releases: [live], next_cursor: '', default_policy: livePolicy, source: 'live_provider', request_limit: 1000 };
        case 'get_live_canary':
          return {
            release: live, arms: { stable: emptyArm, candidate: emptyArm },
            decision: { allowed: false, rules: [], evidence_hash: '', observed_at: '' },
            effective_bps: 0, running: 0, limitations: [],
          };
        case 'list_live_canary_requests':
          return { requests: [], next_cursor: '' };
        default:
          throw { code: 'FIXTURE_READ_ONLY', message: '未提供该操作的夹具：' + request.operation };
      }
    };
  });
}

async function goto(page, route) {
  await page.goto(base + '#' + route);
  await page.waitForURL(base + '#' + route);
  await page.locator('main h1').waitFor();
}

async function verifyNav(nav) {
  const links = nav.getByRole('link');
  assert.deepEqual(await links.allTextContents(), modelNav.map(([label]) => label));
  for (const [label, target] of modelNav) {
    assert.equal(await nav.getByRole('link', { name: label, exact: true }).getAttribute('href'), '#' + target);
  }
}

async function check(name, run) {
  await run();
  console.log('PASS ' + name);
}

(async () => {
  fs.mkdirSync(output, { recursive: true });
  const browser = await chromium.launch({ channel: process.env.QA_BROWSER || 'msedge', headless: true });
  try {
    const desktop = await createContext(browser, { width: 1440, height: 930 }, true, 'reduce', 'windows');
    await addModelFixture(desktop);
    const page = await desktop.newPage();
    page.setDefaultTimeout(12000);
    const nav = page.getByRole('navigation', { name: '模型导航', exact: true });

    await check('every legacy model route preserves its record, search and hash', async () => {
      for (const [from, to] of legacyRoutes) {
        const state = '?probe=kept#scope';
        await page.goto(base + '#' + from + state);
        await page.waitForURL(base + '#' + to + state);
        await nav.waitFor();
        await page.locator('main h1').waitFor();
      }
      await page.goto(base + '#/devops?view=diagnostics');
      await page.waitForURL(base + '#/models/status?view=diagnostics');
      await page.getByRole('heading', { name: '运行状态', level: 1 }).waitFor();
      await page.getByRole('heading', { name: '诊断工具', level: 2 }).waitFor();
    });

    await check('one desktop model navigation follows the selected section by keyboard', async () => {
      await goto(page, '/models/local');
      await page.getByRole('heading', { name: '本地模型', level: 1 }).waitFor();
      assert.equal(await nav.count(), 1);
      await verifyNav(nav);
      const releaseLink = nav.getByRole('link', { name: '发布', exact: true });
      await releaseLink.press('Enter');
      await page.waitForURL(base + '#/models/releases');
      await page.getByRole('heading', { name: '发布', level: 1 }).waitFor();
      assert.equal(await releaseLink.getAttribute('aria-current'), 'page');
      assert.equal(await nav.getByRole('link', { name: '本地模型', exact: true }).getAttribute('aria-current'), null);
      assert.equal(await page.locator('canvas').count(), 0);
    });

    await check('simulation draft reads a real report identity before enabling creation', async () => {
      const drafts = page.getByRole('button', { name: '创建模拟发布草稿', exact: true });
      const previous = page.getByRole('link', { name: '打开模拟发布', exact: true });
      await previous.waitFor();
      assert.equal(await drafts.isDisabled(), true);
      await page.getByRole('textbox', { name: '评测报告 ID', exact: true }).fill('report-v6');
      await page.getByText('已读取报告', { exact: false }).waitFor();
      await page.waitForFunction(() => [...document.querySelectorAll('button')].some(button =>
        button.textContent.trim() === '创建模拟发布草稿' && !button.disabled));
      assert.equal(await page.getByRole('link', { name: '核对报告和失败案例' }).getAttribute('href'), '#/models/reports/report-v6');
      await page.screenshot({ path: path.join(output, 'stage6-releases.png'), animations: 'disabled' });
      await previous.press('Enter');
      await page.waitForURL(base + '#/models/releases/simulation-v6');
      await page.getByRole('heading', { name: '模拟发布', level: 1 }).waitFor();
      assert.equal(await nav.getByRole('link', { name: '发布', exact: true }).getAttribute('aria-current'), 'page');
    });

    await check('simulation confirmation follows server decision, revision, and evidence identity', async () => {
      const read = page.getByRole('button', { name: '读取操作规则', exact: true });
      const confirm = page.getByRole('button', { name: '确认开始离线验证', exact: true });
      const header = page.getByRole('heading', { name: '规则预览与人工决策', exact: true });
      const decisions = page.getByRole('region', { name: '发布规则证据', exact: true });
      await read.waitFor();
      assert.equal(await confirm.isDisabled(), true);
      assert.equal(await page.getByRole('button', { name: '回放当前阶段（模拟）', exact: true }).isDisabled(), true);
      await read.press('Enter');
      await decisions.getByText('需要更多独立案例。', { exact: true }).waitFor();
      assert.equal(await confirm.isDisabled(), true);
      await header.evaluate(element => element.scrollIntoView({ block: 'start' }));
      await page.screenshot({ path: path.join(output, 'stage6-release-review.png'), animations: 'disabled' });

      for (const preview of [
        { allowed: true, revision: 2, wrongHash: false },
        { allowed: true, revision: 1, wrongHash: true },
        { allowed: true, revision: 1, wrongHash: false },
      ]) {
        await page.evaluate(value => { window.qa.preview = value; }, preview);
        const previousCount = await page.evaluate(() => window.qa.releaseOperations.filter(name => name === 'preview_release').length);
        await read.press('Enter');
        await page.waitForFunction(count => window.qa.releaseOperations.filter(name => name === 'preview_release').length > count, previousCount);
        await decisions.getByText('允许此操作', { exact: true }).waitFor();
        assert.equal(await confirm.isDisabled(), preview.revision !== 1 || preview.wrongHash);
      }
      await page.getByRole('combobox', { name: '发布操作', exact: true }).selectOption('reject');
      await decisions.waitFor({ state: 'hidden' });
      assert.equal(await page.getByRole('button', { name: '确认拒绝候选', exact: true }).isDisabled(), true);
      await page.getByText('分类能力、退化、性能区间与资源缺失', { exact: true }).click();
      await page.getByRole('region', { name: '分类统计，可横向滚动' }).getByText('build', { exact: true }).waitFor();
    });

    await check('live draft requires express confirmation and cannot send inference', async () => {
      await page.getByRole('link', { name: '返回发布记录', exact: true }).press('Enter');
      const mode = page.getByRole('button', { name: '真实灰度', exact: true });
      await mode.press('Enter');
      await page.waitForURL(base + '#/models/releases?mode=live');
      await page.getByRole('button', { name: '真实灰度', exact: true, pressed: true }).waitFor();
      await page.getByRole('button', { name: /^打开真实发布/ }).press('Enter');
      await page.waitForURL(base + '#/models/releases?mode=live&live=live-fixture-v6');
      const section = page.getByRole('region', { name: '真实灰度状态与门禁', exact: true });
      await section.waitFor();
      const enable = section.getByRole('button', { name: '启用真实灰度入口' });
      const approval = section.getByRole('checkbox', { name: '我确认在本工作区专用入口启用真实模型分流' });
      assert.equal(await enable.isDisabled(), true);
      await approval.press('Space');
      assert.equal(await approval.isChecked(), true);
      assert.equal(await enable.isEnabled(), true);
      await approval.press('Space');
      assert.equal(await enable.isDisabled(), true);
      assert.equal(await page.getByRole('textbox', { name: '真实灰度输入' }).isDisabled(), true);
      assert.equal(await page.getByRole('button', { name: '发送真实灰度请求' }).isDisabled(), true);
      const called = await page.evaluate(() => window.qa.releaseOperations);
      assert.deepEqual(called.filter(name => [
        'create_release', 'release_command', 'simulate_release', 'create_live_canary',
        'live_canary_command', 'live_canary_request', 'live_canary_feedback',
      ].includes(name)), []);
    });

    await check('narrow model drawer exposes the same links and returns Escape focus', async () => {
      const phone = await createContext(browser, { width: 390, height: 844 }, true, 'reduce', 'windows');
      try {
        await addModelFixture(phone);
        const handset = await phone.newPage();
        handset.setDefaultTimeout(12000);
        await goto(handset, '/models/local');
        const opener = handset.getByRole('button', { name: '打开模型导航', exact: true });
        const drawer = handset.getByRole('dialog', { name: '模型导航', exact: true });
        await opener.press('Enter');
        await drawer.waitFor();
        await verifyNav(drawer.getByRole('navigation', { name: '模型导航', exact: true }));
        const visibleNav = handset.getByRole('navigation', { name: '模型导航', exact: true });
        assert.equal(await visibleNav.count(), 1);
        for (let index = 0; index < 10; index++) {
          await handset.keyboard.press('Tab');
          assert.equal(await drawer.evaluate(element => element.contains(document.activeElement)), true);
        }
        await drawer.getByRole('link', { name: '本地模型', exact: true }).focus();
        await handset.screenshot({ path: path.join(output, 'stage6-model-navigation-mobile.png'), animations: 'disabled' });
        await handset.keyboard.press('Escape');
        await drawer.waitFor({ state: 'hidden' });
        await handset.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '打开模型导航');
        await opener.press('Enter');
        await drawer.getByRole('link', { name: 'API 连接', exact: true }).press('Enter');
        await handset.waitForURL(base + '#/models/api');
        await handset.getByRole('heading', { name: 'API 连接', level: 1 }).waitFor();
        await drawer.waitFor({ state: 'hidden' });
        assert.equal(await handset.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        assert.equal(await handset.locator('canvas').count(), 0);
      } finally { await phone.close(); }
    });

    await check('cold narrow release link keeps comparison data in a keyboard-scrollable region', async () => {
      const phone = await createContext(browser, { width: 390, height: 844 }, true, 'reduce', 'windows');
      try {
        await addModelFixture(phone);
        const handset = await phone.newPage();
        await goto(handset, '/models/releases/simulation-v6');
        const evidence = handset.getByText('分类能力、退化、性能区间与资源缺失', { exact: true });
        await evidence.press('Enter');
        const stats = handset.getByRole('region', { name: '分类统计，可横向滚动', exact: true });
        await stats.getByRole('rowheader', { name: 'build', exact: true }).waitFor();
        assert.equal(await stats.evaluate(element => element.scrollWidth > element.clientWidth), true);
        await stats.press('ArrowRight');
        await handset.waitForFunction(() => document.activeElement?.scrollLeft > 0);
        assert.equal(await handset.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      } finally { await phone.close(); }
    });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
})().catch(error => {
  console.error(error);
  console.error(errors);
  process.exitCode = 1;
});
