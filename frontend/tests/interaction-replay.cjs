const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { createContext, errors } = require('./ui-regression.cjs');
const base = process.env.QA_URL || 'http://127.0.0.1:1420/';
const bench = process.env.QA_PERF === '1';
const report = values => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length < 5 ? values : [values.length, ...[.5, .95, 1].map(p => sorted[Math.ceil(sorted.length * p) - 1])];
};

async function replay(browser, round) {
  const context = await createContext(browser, { width: 1440, height: 930 }, true,
    !bench && round ? 'reduce' : 'no-preference', 'windows');
  try {
    const page = await context.newPage();
    const cdp = bench ? await context.newCDPSession(page) : null;
    await cdp?.send('Performance.enable');
    const counters = async () => {
      if (!cdp) return {};
      const { metrics } = await cdp.send('Performance.getMetrics');
      return Object.fromEntries(metrics.filter(m => ['LayoutCount', 'RecalcStyleCount', 'LayoutDuration',
        'RecalcStyleDuration', 'ScriptDuration', 'TaskDuration'].includes(m.name)).map(m => [m.name, m.value]));
    };
    await page.goto(base + '#/chat');
    const input = page.getByRole('textbox', { name: '输入问题', exact: true });
    const dialog = page.getByRole('dialog', { name: '命令面板' });
    const search = page.getByRole('combobox', { name: '搜索命令和项目内容' });
    const button = name => page.getByRole('button', { name, exact: true });
    await input.waitFor();
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { qa.copied = text; } } });
      qa.frames = []; qa.long = []; qa.metrics = []; qa.last = []; qa.burst = [];
      let previous;
      requestAnimationFrame(function tick(t) {
        if (previous) qa.frames.push(t - previous);
        previous = t;
        requestAnimationFrame(tick);
      });
      new PerformanceObserver(list => qa.long.push(...list.getEntries().map(e => e.duration))).observe({ type: 'longtask' });
      window.addEventListener('keydown', e => {
        if (e.ctrlKey && e.key.toLowerCase() === 'k') {
          const start = performance.now();
          const observer = new MutationObserver(() => {
            const node = document.querySelector('[role="dialog"]');
            if (!node) return;
            observer.disconnect();
            const row = { mount: performance.now() - start };
            qa.metrics.push(row);
            requestAnimationFrame(() => { row.frame = performance.now() - start; });
          });
          observer.observe(document.body, { childList: true, subtree: true });
        }
      }, true);
    });
    const answer = page.locator('.ns-answer-prose').last();
    const code = 'const value = "可复制";\n'.repeat(160);
    const block = '\n\n|列名|数字|\n|---|---|\n|中文|12|\n\n~~~js\n' + code + '~~~\n\n~~~diff\n-旧行\n+新行\n~~~\n\n';
    const send = async (i) => {
      await input.fill('合成问题' + i);
      await button('发送').click();
      await page.waitForFunction(n => qa.runs.length === n, i + 1);
    };
    const samples = [];
    for (let i = 0; i < (bench ? 10 : 2); i++) {
      await send(i);
      samples.push(await page.evaluate(i => new Promise(resolve => {
        const now = performance.now();
        const observer = new MutationObserver(() => {
          if (!document.querySelector('[aria-label="对话消息"]').textContent.includes('首段' + i)) return;
          observer.disconnect();
          requestAnimationFrame(() => resolve(performance.now() - now));
        });
        observer.observe(document.body, { subtree: true, childList: true, characterData: true });
        qa.emit(i, { token: '首段' + i });
      }), i));
      await page.evaluate(({ i, block }) => {
        const start = performance.now();
        const observer = new MutationObserver(() => {
          if (!document.querySelectorAll('.ns-answer-prose')[i]?.querySelector('pre')) return;
          observer.disconnect();
          qa.burst.push(performance.now() - start);
        });
        observer.observe(document.body, { subtree: true, childList: true, characterData: true });
        qa.emit(i, { token: block });
      }, { i, block });
      if (i === 0) {
        await answer.locator('pre').first().waitFor();
        await button('复制').first().click();
        await page.waitForFunction(() => qa.copied);
        assert.equal((await page.evaluate(() => qa.copied)).trimEnd(), code.trimEnd());
      }
      await page.evaluate(i => {
        qa.stream = (async () => {
          for (let j = 0; j < 40; j++) {
            qa.emit(i, { token: '片' + j + '。' });
            await new Promise(resolve => setTimeout(resolve, 6));
          }
          const end = performance.now();
          const observer = new MutationObserver(() => {
            const node = document.querySelectorAll('.ns-answer-prose')[i];
            if (!node?.textContent.includes('片39。') || !node.querySelector('.hljs')) return;
            observer.disconnect();
            qa.last.push(performance.now() - end);
          });
          observer.observe(document.body, { subtree: true, childList: true, characterData: true });
          qa.emit(i, { done: true });
          qa.emit(i, { token: '过期内容' });
        })();
      }, i);
      const scroller = page.locator('[aria-label="对话消息"]');
      await scroller.evaluate(el => { el.scrollTop = 0; });
      await input.fill('中文候选');
      await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true, keyCode: 229 });
      await page.evaluate(() => qa.stream);
      await button('停止生成').waitFor({ state: 'hidden' });
      await page.waitForFunction(() => document.querySelectorAll('.ns-answer-prose')[qa.runs.length - 1]?.textContent.includes('片39。'));
      const text = await answer.textContent();
      assert.equal(text.match(/片\d+。/g)?.join(''), Array.from({ length: 40 }, (_, j) => '片' + j + '。').join(''));
      assert.ok(!text.includes('过期内容'));
      assert.equal(await input.inputValue(), '中文候选');
      assert.equal(await scroller.evaluate(el => el.scrollTop), 0);
      await button('返回最新消息').click();
    }
    const checkSelection = async () => {
      // A selection in the history must pin the viewport even at the bottom.
      const scroll = page.locator('[aria-label="对话消息"]');
      const turn = samples.length;
      await send(turn);
      await page.evaluate(i => qa.emit(i, { token: '正在阅读' }), turn);
      await answer.getByText('正在阅读', { exact: true }).waitFor();
      await scroll.evaluate(node => {
        node.scrollTop = node.scrollHeight;
        const range = document.createRange();
        range.selectNodeContents(node.querySelector('.ns-user-message'));
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      });
      const top = await scroll.evaluate(node => node.scrollTop);
      await page.evaluate(({ turn, block }) => qa.emit(turn, { token: block }), { turn, block });
      await answer.locator('pre').first().waitFor();
      await button('返回最新消息').waitFor();
      assert.ok(Math.abs(await scroll.evaluate(node => node.scrollTop) - top) <= 1);
      await page.evaluate(() => getSelection().removeAllRanges());
      await button('返回最新消息').click();
      await button('停止生成').click();
      await page.waitForFunction(() => qa.cancels.length === 1);
      await page.evaluate(i => qa.emit(i, { done: true, content: '取消后迟到的写入' }), turn);
      assert.ok(!(await answer.textContent()).includes('取消后迟到的写入'));
    };
    const startCounters = await counters();
    const close = [];
    if (round === 1 && !bench) {
      await page.evaluate(() => { document.documentElement.dataset.motion = 'off'; });
    }
    let ime;
    for (let i = 0; i < (bench ? 30 : 3); i++) {
      await input.focus();
      await page.keyboard.press('Control+k');
      await search.waitFor();
      if (!i) {
        await search.dispatchEvent('keydown', { key: 'Escape', isComposing: true, keyCode: 229 });
        await page.evaluate(() => new Promise(requestAnimationFrame));
        ime = await dialog.isVisible();
        assert.equal(ime, true, 'IME Escape must not dismiss the palette');
      }
      await page.evaluate(() => new Promise(requestAnimationFrame));
      const start = performance.now();
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'detached' });
      await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '输入问题' &&
        !document.body.hasAttribute('data-scroll-locked') && getComputedStyle(document.body).pointerEvents !== 'none');
      close.push(performance.now() - start);
    }
    const endCounters = await counters();
    const costs = Object.fromEntries(Object.keys(endCounters).map(key => [key, endCounters[key] - startCounters[key]]));
    const { frames, long, metrics, count, burst, last } = await page.evaluate(() => ({
      frames: qa.frames, long: qa.long, metrics: qa.metrics, burst: qa.burst, last: qa.last, count: qa.runs.length,
    }));
    assert.equal(count, samples.length);
    assert.equal(burst.length, samples.length);
    assert.equal(last.length, samples.length);
    console.log(JSON.stringify({ round, ime, costs, first: report(samples), burst: report(burst), last: report(last), mount: report(metrics.map(m => m.mount)),
      frame: report(metrics.map(m => m.frame).filter(Number.isFinite)), close: report(close),
      raf: report(frames), over4: frames.filter(n => n > 4).length,
      over60Hz: frames.filter(n => n > 1000 / 60).length, long: report(long) }));
    await input.focus();
    await page.keyboard.press('Control+k');
    await search.waitFor();
    await page.keyboard.press('Control+k');
    await page.keyboard.press('Control+k');
    await search.waitFor();
    assert.equal(await dialog.count(), 1);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    await input.and(page.locator(':focus')).waitFor();
    await checkSelection();
    return { first: samples, burst, last, close, raf: frames, long,
      mount: metrics.map(m => m.mount), frame: metrics.map(m => m.frame).filter(Number.isFinite) };
  } finally { await context.close(); }
}
async function switchProjects(browser) {
  const context = await createContext(browser, { width: 1280, height: 800 }, true, 'no-preference', 'windows');
  try {
    await context.addInitScript(() => {
      if (location.protocol !== 'http:') return;
      localStorage.setItem('noosphere-experience-v1', JSON.stringify({ graphics: 'low', motion: 'off', boot: false }));
      qa.workspaces.push({ ...qa.workspaces[0], id: 'second', name: '第二项目', project_path: 'second', project_id: 'other' });
    });
    const page = await context.newPage();
    await page.goto(base + '#/home');
    for (let i = 0; i < (bench ? 30 : 4); i++) {
      const id = i % 2 ? 'local' : 'second';
      const name = i % 2 ? '本地工作区' : '第二项目';
      await page.locator('[data-project-row="' + id + '"]').press('Enter');
      await page.waitForURL(base + '#/chat');
      await page.getByRole('button', { name: '切换项目：' + name, exact: true }).waitFor();
      const input = page.getByRole('textbox', { name: '输入问题', exact: true });
      await input.waitFor();
      assert.equal(await input.inputValue(), '');
      await page.keyboard.press('Control+Shift+O');
      await page.waitForURL(base + '#/home');
      await page.locator('[data-project-row="' + id + '"][aria-pressed="true"]').waitFor();
      assert.equal(await page.locator('[data-startup-curtain], [data-slot="dialog-overlay"]').count(), 0);
    }
    assert.equal(await page.evaluate(() => qa.runs.length), 0);
    console.log('PASS alternating project archive, return and no model traffic');
  } finally { await context.close(); }
}

(async () => {
  const browser = await chromium.launch({ channel: process.env.QA_BROWSER || 'chromium' });
  try {
    const rounds = [];
    for (let i = 0; i < (bench ? 3 : 2); i++) rounds.push(await replay(browser, i));
    if (bench) {
      const combine = key => rounds.flatMap(round => round[key]);
      const combined = Object.fromEntries(Object.keys(rounds[0]).map(key => [key, report(combine(key))]));
      const frames = combine('raf');
      const over = budget => frames.filter(ms => ms > budget).length;
      console.log(JSON.stringify({ combined, over4: over(4), over60Hz: over(1000 / 60), over280Hz: over(1000 / 280) }));
    }
    await switchProjects(browser);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
})().catch(error => { console.error(error, errors); process.exitCode = 1; });
