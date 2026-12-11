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

function composite(overlay, base) {
  const [red, green, blue, alpha] = overlay.match(/[\d.]+/g).map(Number);
  const backdrop = base.slice(1).match(/../g).map(channel => Number.parseInt(channel, 16));
  return '#' + [red, green, blue].map((channel, index) =>
    Math.round(channel * alpha + backdrop[index] * (1 - alpha)).toString(16).padStart(2, '0'),
  ).join('');
}

test('notebook text and signal contrast in dark-only theme', () => {
  const css = readFileSync(new URL('../src/styles/tokens.css', import.meta.url), 'utf8');
  const tokens = new Map();
  for (const [, selectors, declarations] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!selectors.trim().split(/\s*,\s*/).some(selector => selector === '.dark' || selector === ':root')) continue;
    for (const [, name, value] of declarations.matchAll(/--([\w-]+):\s*([^;]+);/g)) {
      tokens.set(name, value.trim());
    }
  }
  function resolve(name) {
    const value = tokens.get(name);
    assert.ok(value, name + ' is defined in dark theme');
    const alias = value.match(/^var\(--([\w-]+)\)$/);
    return alias ? resolve(alias[1]) : value;
  }

  const surfaces = ['surface-chassis', 'surface-shell', 'surface-card', 'surface-well'];
  assert.equal(new Set(surfaces.map(resolve)).size, surfaces.length, 'the four surfaces have distinct colors');
  for (const [legacy, surface] of [
    ['bg-app', 'surface-chassis'], ['bg-panel', 'surface-shell'],
    ['bg-elevated', 'surface-card'], ['bg-input', 'surface-well'],
  ]) {
    assert.equal(resolve(legacy), resolve(surface), legacy + ' uses the new surface');
  }
  const pairs = [
    ...surfaces.flatMap(surface =>
      ['text-1', 'text-2', 'text-3-ink', 'signal', 'signal-hover', 'accent-amber-ink', 'accent-optics', 'ok'].map(ink => [ink, surface])),
    ['primary-foreground', 'primary'],
    ['primary-foreground', 'primary-hover'],
    ['signal-on', 'signal-fill'],
    ['signal-on', 'signal-fill-hover'],
  ];
  for (const [ink, surface] of pairs) {
    const ratio = contrast(resolve(ink), resolve(surface));
    assert.ok(ratio >= 4.5, ink + ' on ' + surface + ' is ' + ratio.toFixed(2) + ':1');
  }
  for (const [ink, tint] of [
    ['accent-amber-ink', 'accent-amber-tint'],
    ['accent-optics-ink', 'accent-optics-tint'],
    ['signal-tint-ink', 'accent-signal-tint'],
  ]) {
    for (const surface of surfaces) {
      const ratio = contrast(resolve(ink), composite(resolve(tint), resolve(surface)));
      assert.ok(ratio >= 4.5, ink + ' on ' + tint + ' over ' + surface + ' is ' + ratio.toFixed(2) + ':1');
    }
  }
});
