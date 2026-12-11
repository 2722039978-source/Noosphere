// Measure the browser's actual dark palette and installed surface utilities.
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { createContext } = require('./ui-regression.cjs');

async function main() {
  const browser = await chromium.launch({ channel: process.env.QA_BROWSER || 'chromium' });
  try {
    const context = await createContext(browser, { width: 1280, height: 800 });
    const page = await context.newPage();
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto((process.env.QA_URL || 'http://127.0.0.1:1420/') + '#/settings');
    await page.getByRole('heading', { name: '设置', level: 1, exact: true }).waitFor();
    await page.locator('[data-startup-curtain]').waitFor({ state: 'detached' });
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');

    for (const reducedMotion of ['no-preference', 'reduce']) {
      await page.emulateMedia({ reducedMotion });
      const measurements = await page.evaluate(reducedMotion => {
        const root = document.documentElement;
        const sample = document.createElement('div');
        const inkProbe = document.createElement('span');
        sample.style.setProperty('transition', 'none', 'important');
        inkProbe.style.setProperty('transition', 'none', 'important');
        sample.append(inkProbe);
        document.body.append(sample);

        function rgba(css) {
          if (!/^rgba?\(/.test(css)) throw Error('Unsupported browser color: ' + css);
          const [r, g, b, a = 1] = css.match(/[\d.]+/g).map(Number);
          return [r, g, b, a];
        }
        function token(name) {
          if (!getComputedStyle(root).getPropertyValue(name).trim()) throw Error('Missing ' + name);
          inkProbe.style.color = 'var(' + name + ')';
          return rgba(getComputedStyle(inkProbe).color);
        }
        const blend = ([r, g, b, alpha], bg) =>
          [r, g, b].map((channel, i) => alpha * channel + (1 - alpha) * bg[i]);
        const luminance = rgb => rgb.slice(0, 3).map(channel => {
          const srgb = channel / 255;
          return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
        }).reduce((sum, channel, i) => sum + channel * [0.2126, 0.7152, 0.0722][i], 0);
        const contrast = (fg, bg) => {
          const a = luminance(fg), b = luminance(bg);
          return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        };

        const inks = ['--text-1', '--text-2', '--text-3-ink', '--ok', '--warn', '--err', '--info']
          .map(name => [name, token(name)]);
        const backdrops = ['--surface-chassis', '--surface-shell', '--surface-card', '--surface-well']
          .map(name => [name, token(name)]);
        if (new Set(inks.map(([, value]) => value.join(','))).size !== inks.length ||
            new Set(backdrops.map(([, value]) => value.join(','))).size !== backdrops.length) {
          throw Error('The browser did not resolve distinct dark ink and surface colors');
        }
        const materials = ['ns-shell', 'ns-card', 'ns-well', 'ns-frosted'];
        const results = [];
        for (const glass of ['rich', 'subtle', 'solid']) {
          root.dataset.glass = glass;
          for (const quality of ['high', 'low']) {
            sample.dataset.surfaceQuality = quality;
            let minimum = Infinity, worst = '', count = 0;
            for (const material of materials) {
              sample.className = material;
              const css = getComputedStyle(sample);
              const surface = rgba(css.backgroundColor);
              const transparent = material === 'ns-frosted' && CSS.supports('backdrop-filter','blur(18px)')
                && glass !== 'solid' && quality !== 'low' && reducedMotion !== 'reduce';
              if (transparent ? surface[3] >= 1 || css.backdropFilter === 'none'
                  : surface[3] !== 1 || css.backdropFilter !== 'none') {
                throw Error([glass, quality, reducedMotion, material].join('/') + ' has incorrect opacity or blur');
              }
              for (const [backdropName, backdrop] of backdrops) {
                const bg = blend(surface, backdrop);
                for (const [inkName, ink] of inks) {
                  const ratio = contrast(blend(ink, bg), bg);
                  if (ratio < minimum) {
                    minimum = ratio;
                    worst = [material, backdropName, inkName].join('/');
                  }
                  count++;
                }
              }
            }
            results.push({ glass, quality, count, minimum, worst });
          }
        }
        sample.remove();
        return results;
      }, reducedMotion);
      for (const { glass, quality, count, minimum, worst } of measurements) {
        console.log('dark', glass, quality, reducedMotion, count, minimum.toFixed(2), worst);
        assert.ok(minimum >= 4.5, worst + ' requires 4.5:1');
      }
    }
  } finally {
    await browser.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
