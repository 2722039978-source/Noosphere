import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { loadSource } from './load-source.mjs';

const src = fileURLToPath(new URL('../src/', import.meta.url));
const dictionary = JSON.parse(readFileSync(join(src, 'lib/en.json'), 'utf8'));

test('English covers literal UI calls and preserves every placeholder', () => {
  const slots = text => (text.match(/\{\d+\}/g) ?? []).sort();
  for (const [key, english] of Object.entries(dictionary)) {
    assert.ok(english.trim(), key);
    assert.deepEqual(slots(english), slots(key), key);
  }
  const missing = [];
  for (const file of readdirSync(src, { recursive: true }).filter(file => /\.tsx?$/.test(file))) {
    const unit = ts.createSourceFile(file, readFileSync(join(src, file), 'utf8'), ts.ScriptTarget.Latest);
    function visit(node) {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'tr') {
        const [key, ...args] = node.arguments;
        if (key && ts.isStringLiteralLike(key)) {
          if (!Object.hasOwn(dictionary, key.text)) missing.push([file, key.text]);
          for (const index of slots(key.text)) {
            assert.ok(Number(index.slice(1, -1)) < args.length, file + ' ' + key.text);
          }
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(unit);
  }
  assert.deepEqual(missing, []);
});

test('the latest language choice wins and substitutions are never translated or reinterpreted', async () => {
  const { setLanguage, tr, language, localizeLabels, subscribeLanguage, restoreLanguage } =
    await loadSource('../src/lib/language.ts');
  const values = new Map();
  globalThis.localStorage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) };
  globalThis.document = { documentElement: { lang: 'zh-CN' } };
  const labels = localizeLabels([{ label: '设置', path: '/settings' }]);
  let notifications = 0;
  const unsubscribe = subscribeLanguage(() => notifications++);
  await Promise.all([setLanguage('en'), setLanguage('zh-CN')]);
  assert.equal(language(), 'zh-CN');
  assert.equal(notifications, 0);
  await setLanguage('en');
  assert.equal(labels[0].label, 'Settings');
  assert.equal(labels[0].path, '/settings');
  assert.equal(tr('运行记录：{0}', '设置 {0} $&'), 'Run log: 设置 {0} $&');
  assert.equal(tr('constructor'), 'constructor');
  assert.equal(notifications, 1);
  unsubscribe();
  await setLanguage('zh-CN', false);
  assert.equal(labels[0].label, '设置');
  await restoreLanguage();
  assert.equal(document.documentElement.lang, 'en');
  assert.equal(notifications, 1);
});
