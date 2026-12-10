const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { createContext, errors } = require('./ui-regression.cjs');

const base = process.env.QA_URL || 'http://127.0.0.1:1420/';
const output = process.env.QA_OUTPUT;

async function testRuntime(browser) {
  const context = await createContext(browser, { width: 1440, height: 960 }, true, 'reduce');
  try {
    await context.addInitScript(() => {
      const invoke = window.__TAURI_INTERNALS__.invoke;
      const fixture = { metricRequests: 0, phase: 'initial' };
      window.qa.runtime = fixture;
      const gib = 2 ** 30;
      const sample = (value, unit) => ({ value, unit, source: 'fixture', quality: value == null ? 'unknown' : 'host_snapshot' });
      window.__TAURI_INTERNALS__.invoke = async (command, args) => {
        if (command === 'check_health') {
          const health = await invoke(command, args);
          return { ...health, degraded: true, failed_modules: ['nebula'] };
        }
        if (command === 'get_metrics') {
          fixture.metricRequests++;
          if (fixture.phase === 'failure') throw new Error('Fixture: collector offline');
          const current = fixture.phase !== 'initial';
          return {
            timestamp: current ? '2026-12-07T10:01:00Z' : '2026-12-07T10:00:00Z',
            cpu: { usage_percent: 99, cores: 8 },
            memory: { total_gb: 16, used_gb: 8, usage_percent: 50 },
            disk: { total_gb: 400, free_gb: 240, usage_percent: 40 },
            process_count: 126,
            samples: {
              cpu_percent: sample(current ? 0 : null, 'percent'),
              ram_used_bytes: sample(8 * gib, 'bytes'),
              ram_total_bytes: sample(16 * gib, 'bytes'),
              disk_used_percent: sample(40, 'percent'),
              process_count: sample(126, 'count'),
              available_vram_bytes: sample(null, 'bytes'),
            },
          };
        }
        if (command === 'model_engineering' && args.request.operation === 'environment') {
          return { environment: { hardware: {
            schema_version: 1, collector_version: 'fixture', platform: 'windows', status: 'partial',
            system: { manufacturer: '', model: '', source: 'fixture' },
            motherboard: { manufacturer: '', model: '', source: 'fixture' },
            os: { name: 'Windows', version: '', build: '', architecture: '', source: 'fixture' },
            cpus: [], memory: { installed_bytes: null, source: 'fixture', modules: [] }, system_disks: [],
            gpus: [{ model: 'Fixture GPU', manufacturer: '', driver_version: '', source: 'fixture', total_vram_bytes: 8 * gib, vram_source: 'fixture' }],
            issues: [], limitations: [],
          } } };
        }
        if (command === 'list_local_engines') return { engines: [{
          id: 'custom_llama', name: 'llama-server fixture', provider: 'openai_compatible', base_url: 'http://127.0.0.1:9090/v1',
          installed: true, managed: true, state: 'online',
          models: [{ id: 'ready', name: '已加载模型夹具', loaded: true }, { id: 'dormant', name: '闲置模型夹具', loaded: false }],
        }, {
          id: 'ollama', name: 'Ollama fixture', provider: 'ollama', base_url: 'http://127.0.0.1:11434',
          installed: true, managed: false, state: 'online', models: [],
        }] };
        if (command === 'control_local_engine' || command === 'modify_model_library') throw new Error('Runtime status must remain read-only');
        return invoke(command, args);
      };
    });
    const page = await context.newPage();
    await page.clock.install();
    await page.goto(base + '#/devops');
    await page.waitForURL(base + '#/models/status');
    await page.getByRole('heading', { name: '运行状态', exact: true }).waitFor();
    await page.getByRole('status').filter({ hasText: '部分服务暂不可用 · nebula' }).waitFor();
    const nav = page.getByRole('navigation', { name: '模型导航', exact: true });
    assert.equal(await nav.getByRole('link', { name: '运行状态', exact: true }).getAttribute('aria-current'), 'page');

    const host = page.getByRole('region', { name: '系统资源', exact: true });
    const cpu = host.getByText('CPU', { exact: true }).locator('..');
    const sampledTime = host.getByTestId('metrics-updated-at').locator('time');
    await sampledTime.waitFor();
    await cpu.getByText('未采集', { exact: true }).waitFor();
    assert.equal(await cpu.getByText('99.0%', { exact: true }).count(), 0);
    await host.getByRole('progressbar', { name: '内存使用率', exact: true }).waitFor();
    const graphics = page.getByRole('region', { name: '显存', exact: true });
    await graphics.getByText('实时占用未提供。', { exact: true }).waitFor();
    await graphics.getByText('Fixture GPU', { exact: true }).waitFor();
    await graphics.getByText('8.0 GiB', { exact: true }).waitFor();
    const engines = page.getByRole('list', { name: '本地运行时', exact: true });
    await engines.getByText('本应用管理', { exact: true }).waitFor();
    await engines.getByText('外部服务', { exact: true }).waitFor();
    await engines.getByText('已加载 已加载模型夹具', { exact: true }).waitFor();
    assert.equal(await engines.getByText('闲置模型夹具', { exact: false }).count(), 0);

    const pause = host.getByRole('button', { name: '暂停自动采样', exact: true });
    await pause.press('Enter');
    assert.equal(await host.getByTestId('metrics-sampling-state').getAttribute('data-paused'), 'true');
    const calls = await page.evaluate(() => window.qa.runtime.metricRequests);
    await page.clock.fastForward(6000);
    assert.equal(await page.evaluate(() => window.qa.runtime.metricRequests), calls);

    const refresh = host.getByRole('button', { name: '手动刷新系统指标', exact: true });
    await page.evaluate(() => { window.qa.runtime.phase = 'measured'; });
    await refresh.press('Enter');
    await cpu.getByText('0.0%', { exact: true }).waitFor();
    assert.equal(await sampledTime.getAttribute('datetime'), '2026-12-07T10:01:00Z');
    assert.equal(await host.getByTestId('metrics-sampling-state').getAttribute('data-paused'), 'true');

    await page.evaluate(() => { window.qa.runtime.phase = 'failure'; });
    await refresh.press('Enter');
    await host.getByRole('alert').filter({ hasText: '保留上次记录' }).waitFor();
    assert.equal(await cpu.getByText('0.0%', { exact: true }).count(), 1);
    await page.evaluate(() => { window.qa.runtime.phase = 'measured'; });
    await host.getByRole('button', { name: '恢复自动采样', exact: true }).press('Enter');
    await host.getByRole('alert').waitFor({ state: 'hidden' });
    assert.equal(await host.getByTestId('metrics-sampling-state').getAttribute('data-paused'), 'false');

    if (output) await page.screenshot({ path: path.join(output, 'stage6-runtime-status.png'), animations: 'disabled' });
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await engines.scrollIntoViewIfNeeded();
    if (output) await page.screenshot({ path: path.join(output, 'stage6-runtime-narrow.png'), animations: 'disabled' });
    console.log('PASS runtime status, unknown hardware samples, read-only identity, paused sampling, stale error recovery and narrow layout');
  } finally {
    await context.close();
  }
}

(async () => {
  if (output) fs.mkdirSync(output, { recursive: true });
  const browser = await chromium.launch({ channel: process.env.QA_BROWSER || 'msedge', headless: true });
  try {
    await testRuntime(browser);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
