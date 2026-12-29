// Local Windows performance probe. Only isolated empty profiles, no inference or project files.
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } = require('node:fs');
const { createRequire } = require('node:module');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { chromium } = createRequire(path.resolve(__dirname, '../frontend/package.json'))('playwright');

const name = 'Noosphere.exe';
const localRelease = path.resolve(__dirname, '../release');
const localApp = path.join(localRelease, 'app');
const exe = path.resolve(process.argv[2] || (existsSync(path.join(localApp, name)) ? localApp : localRelease), name);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(check, label, timeout = 30000, checkProcess) {
  const deadline = Date.now() + timeout;
  let recent;
  while (Date.now() < deadline) {
    checkProcess?.();
    try { const value = await check(); if (value) return value; } catch (error) { recent = error; }
    await pause(200);
  }
  const reason = [recent?.message, recent?.cause?.code].filter(Boolean).join(' ');
  throw Error(`${label} timed out${reason ? ': ' + reason : ''}`);
}


async function run(root, kind, soak = false) {
  const data = path.join(root, 'data');
  const profile = path.join(root, 'webview');
  if (!existsSync(data)) {
    mkdirSync(data);
    writeFileSync(path.join(data, 'models.yaml'), JSON.stringify({ providers: [] }));
    writeFileSync(path.join(data, 'config.yaml'), JSON.stringify({
      modules: { nebula: { embedding: { provider: 'mock' } } },
    }));
  }
  const portFile = path.join(profile, 'EBWebView', 'DevToolsActivePort');
  if (existsSync(portFile)) require('node:fs').unlinkSync(portFile);
  const launchedAt = Date.now();
  const child = spawn(exe, [], {
    cwd: path.dirname(exe), windowsHide: true, stdio: ['ignore', 'ignore', 'inherit'],
    env: { ...process.env,
      PATH: ['System32', '.', 'System32/Wbem'].map(directory => path.resolve(process.env.SystemRoot, directory)).join(';'),
      NOOSPHERE_DATA_DIR: data, NOOSPHERE_RUNTIME_DIAGNOSTICS: '1',
      WEBVIEW2_USER_DATA_FOLDER: profile,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=0 --remote-debugging-address=127.0.0.1 ${kind === "150%" ? "--force-device-scale-factor=1.5" : ""}`,
    },
  });
  let launchError;
  child.on('error', error => { launchError = error; });
  let browser;
  try {
    // On a cold runner the desktop can take over 45 s just to initialize its WebView.
    // Chromium publishes both the allocated port and browser identity in this fresh profile.
    const socket = await waitFor(async () => {
      const [rawPort, target] = readFileSync(portFile, 'utf8').trim().split(/\r?\n/);
      const port = Number(rawPort);
      if (!Number.isInteger(port) || port < 1 || port > 65535 || !/^\/devtools\/browser\/[\w-]+$/.test(target)) return;
      const origin = '127.0.0.1:' + port;
      const response = await fetch('http://' + origin + '/json/version', { signal: AbortSignal.timeout(2000) });
      if (!response.ok) return;
      const info = await response.json();
      const url = new URL(info.webSocketDebuggerUrl);
      if (url.protocol === 'ws:' && url.host === origin && url.pathname === target) return url.href;
    }, 'WebView2 CDP', 120000, () => {
      if (child.exitCode === 0) throw Error('Noosphere exited before WebView2 opened. Run one desktop test at a time and check for a running instance.');
      if (launchError || child.exitCode !== null || child.signalCode) throw launchError || Error('Desktop exited: ' + (child.exitCode ?? child.signalCode));
    });
    console.log('WebView2 CDP ready after %d ms', Date.now() - launchedAt);
    browser = await chromium.connectOverCDP(socket);
    const page = await waitFor(() => browser.contexts().flatMap(context => context.pages())
      .find(page => /^(?:https?:\/\/tauri\.localhost|tauri:\/\/localhost)\//.test(page.url())), 'packaged WebView');
    const ipc = (command, args = {}) => page.evaluate(async ({ command, args }) => {
      try { return await window.__TAURI_INTERNALS__.invoke(command, args); }
      catch (error) { throw Error(JSON.stringify(error)); }
    }, { command, args });
    const healthy = async () => {
      const status = await ipc('get_backend_status');
      if (!status.running) return false;
      assert.equal(path.resolve(status.data_dir).toLowerCase(), data.toLowerCase());
      const health = await ipc('check_health');
      return health.modules.codelens?.state === 'running' && health.modules.workspaces?.state === 'running' && health;
    };

    const elapsed = () => Date.now() - launchedAt;
    const services = waitFor(healthy, 'workspace and CodeLens', 60000).then(elapsed);
    // Observe rejection even when the UI fails before we reach the timing report.
    void services.catch(() => {});
    // Locator backoff can defer the first action until after the lazy canvas
    // starts. Observe readiness every frame and then check the accessible UI.
    await page.waitForFunction(() => document.querySelector('#startup-projects-heading') &&
      !document.querySelector('[data-startup-curtain]'));
    await page.getByRole('heading', { name: '项目', level: 1, exact: true }).waitFor();
    const archive = elapsed();
    await page.evaluate(() => { location.hash = '/chat'; });
    const input = page.getByRole('textbox', { name: '输入问题', exact: true });
    await page.waitForFunction(() => document.querySelector('textarea[aria-label="输入问题"]:enabled'));
    await input.fill('中文输入');
    const editable = elapsed();
    const screen = await page.evaluate(start => ({
      width: innerWidth, height: innerHeight, scale: devicePixelRatio,
      paint: performance.getEntriesByType('paint').map(entry =>
        [entry.name, Math.round(performance.timeOrigin + entry.startTime - start)]),
    }), launchedAt);
    const dialog = page.getByRole('dialog', { name: '命令面板' });
    async function cycle(first = false) {
      await input.focus();
      if (first) await page.evaluate(() => {
        const sample = window.__paletteSample = {};
        function pressed(event) {
          if (!event.ctrlKey || event.key.toLowerCase() !== 'k') return;
          window.removeEventListener('keydown', pressed, true);
          const start = performance.now();
          function focused(event) {
            if (!event.target.matches?.('[role="dialog"] [role="combobox"]')) return;
            document.removeEventListener('focusin', focused, true);
            sample.focus = performance.now() - start;
          }
          document.addEventListener('focusin', focused, true);
          const observer = new MutationObserver(() => {
            if (!document.querySelector('[role="dialog"] [role="combobox"]')) return;
            observer.disconnect();
            sample.mount = performance.now() - start;
            requestAnimationFrame(() => { sample.frame = performance.now() - start; });
          });
          observer.observe(document.body, { childList: true, subtree: true });
        }
        window.addEventListener('keydown', pressed, true);
      });
      const start = elapsed();
      await page.keyboard.press('Control+k');
      await dialog.waitFor();
      const open = elapsed() - start;
      if (first) await page.waitForFunction(() =>
        Number.isFinite(window.__paletteSample.frame) && Number.isFinite(window.__paletteSample.focus));
      const closing = elapsed();
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'detached' });
      await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '输入问题' &&
        !document.body.hasAttribute('data-scroll-locked') && getComputedStyle(document.body).pointerEvents !== 'none');
      return { open, close: elapsed() - closing,
        palette: first ? await page.evaluate(() => window.__paletteSample) : undefined };
    }
    const timings = await cycle(true);
    console.log(JSON.stringify({ kind, archive, editable, services: await services, ...screen, ...timings }));
    if (soak) {
      const sample = label => {
        const json = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
          $all = Get-CimInstance Win32_Process
          $ids = @(${child.pid})
          do {
            $more = @($all | Where-Object { $_.ParentProcessId -in $ids -and $_.ProcessId -notin $ids } | ForEach-Object ProcessId)
            $ids += $more
          } while ($more.Count)
          Get-Process -Id $ids -ErrorAction SilentlyContinue | Select-Object Id,ProcessName,CPU,WorkingSet64,Handles,@{n='threads';e={$_.Threads.Count}} | ConvertTo-Json -Compress
        `], { windowsHide: true, encoding: 'utf8' });
        console.log(JSON.stringify({ label, time: elapsed(), processes: JSON.parse(json) }));
      };
      await pause(5000);
      sample('idle');
      await pause(10000);
      sample('idle-end');
      const start = elapsed();
      for (let i = 0; elapsed() - start < 600000; i++) {
        await cycle();
        await input.fill('回放 ' + i);
        if (i % 5 === 0) {
          await page.evaluate(() => { location.hash = '/chat/tasks'; });
          await page.getByRole('heading', { name: '任务', exact: true }).first().waitFor();
          await page.evaluate(() => { location.hash = '/chat'; });
          await input.waitFor();
        }
        if (i % 10 === 0) sample('mixed' + i);
        await pause(5000);
      }
      await pause(6000);
      sample('settle');
      await pause(10000);
      sample('settle-end');
      await ipc('plugin:window|minimize', { label: 'main' });
      await pause(3000);
      assert.equal(await ipc('plugin:window|is_minimized', { label: 'main' }), true);
      assert.ok(await page.evaluate(() => document.hidden || document.documentElement.hasAttribute('data-minimized')),
        'The minimized window must suspend UI observation');
      sample('min');
      await pause(15000);
      sample('min-end');
      execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
        Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class WindowProbe {
  public delegate bool Callback(IntPtr window, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumWindows(Callback callback, IntPtr data);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
  [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr window, int command);
  public static bool Restore(uint child) {
    bool restored = false;
    EnumWindows((window, data) => {
      uint pid;
      GetWindowThreadProcessId(window, out pid);
      if (pid == child && IsIconic(window)) restored = ShowWindowAsync(window, 9);
      return !restored;
    }, IntPtr.Zero);
    return restored;
  }
}
"@
        if (![WindowProbe]::Restore(${child.pid})) { exit 1 }
      `], { windowsHide: true });
      await waitFor(async () => !await ipc('plugin:window|is_minimized', { label: 'main' }), 'restore native window');
      await page.waitForFunction(() => !document.hidden && !document.documentElement.hasAttribute('data-minimized'),
        null, { polling: 100 });
      await cycle();
      sample('restored');
    }
    await ipc('plugin:window|close', { label: 'main' }).catch(error => {
      if (!page.isClosed() && child.exitCode === null) throw error;
    });
    await waitFor(() => child.exitCode !== null, 'desktop exit');
    assert.equal(child.exitCode, 0);
  } finally {
    await browser?.close().catch(() => {});
    if (child.pid && child.exitCode === null) child.kill();
  }
}

async function main() {
  assert.ok(process.platform === 'win32' && existsSync(exe), 'Expected a Windows portable directory');
  const temp = path.resolve(tmpdir());
  async function withProfile(measure) {
    const root = mkdtempSync(path.join(temp, 'noosphere-perf-'));
    try {
      await measure(root);
    } finally {
      // Only clean the private directory allocated for this measurement.
      assert.equal(path.dirname(path.resolve(root)), temp);
      assert.match(path.basename(root), /^noosphere-perf-[a-z0-9]{6}$/i);
      // WebView2 may hold its database handles briefly after the host exits.
      await waitFor(() => {
        rmSync(root, { recursive: true, force: true });
        return !existsSync(root);
      }, 'WebView2 profile cleanup', 12000);
    }
  }
  for (let i = 0; i < 3; i++) {
    await withProfile(async root => {
      await run(root, 'fresh');
      await run(root, 'warm');
    });
  }
  await withProfile(root => run(root, '150%'));
  if (process.argv.includes('--soak')) await withProfile(root => run(root, 'mixed', true));
}
main().catch(error => { console.error(error); process.exitCode = 1; });
