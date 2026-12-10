import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

function luminance(color) {
  const channels = color.slice(1).match(/../g).map(channel => Number.parseInt(channel, 16) / 255);
  const [red, green, blue] = channels.map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
  return red * 0.2126 + green * 0.7152 + blue * 0.0722;
}

function contrast(first, second) {
  const [dark, light] = [luminance(first), luminance(second)].sort((a, b) => a - b);
  return (light + 0.05) / (dark + 0.05);
}

for (const theme of ['light', 'dark']) {
  test('notebook text and signal contrast in ' + theme + ' theme', () => {
    const css = readFileSync(new URL('../src/styles/tokens.css', import.meta.url), 'utf8');
    const scope = css.match(new RegExp('\\.' + theme + '\\s*\\{([^}]+)\\}'))?.[1];
    assert.ok(scope, theme + ' token scope');
    const palette = Object.fromEntries([...scope.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)].map(([, name, value]) => [name, value]));
    const pairs = [
      ...['bg-app', 'bg-panel', 'bg-elevated'].flatMap(surface =>
        ['text-1', 'text-2', 'text-3', 'signal', 'signal-hover'].map(ink => [ink, surface])),
      ['signal-on', 'signal-fill'],
      ['signal-on', 'signal-fill-hover'],
    ];
    for (const [ink, surface] of pairs) {
      assert.ok(palette[ink] && palette[surface], ink + ' and ' + surface + ' are colors');
      const ratio = contrast(palette[ink], palette[surface]);
      assert.ok(ratio >= 4.5, ink + ' on ' + surface + ' is ' + ratio.toFixed(2) + ':1');
    }
  });
}
