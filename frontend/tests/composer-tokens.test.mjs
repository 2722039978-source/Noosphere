import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

const source = await readFile(new URL('../src/features/chat/composer-tokens.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
});
const { findComposerToken, projectFileCandidate, readRememberCommand, replaceComposerToken } =
  await import('data:text/javascript;base64,' + Buffer.from(outputText).toString('base64'));

test('project mentions read the token at the cursor and preserve surrounding text', () => {
  const text = '回顾@serverRoot 后文';
  const token = findComposerToken(text, '回顾@server'.length);
  assert.deepEqual(token, { kind: 'mention', start: 2, end: 13, query: 'server' });
  const inserted = replaceComposerToken(text, token, '@[有空格/main.go:42]');
  assert.equal(inserted.text, '回顾@[有空格/main.go:42] 后文');
  assert.equal(inserted.cursor, '回顾@[有空格/main.go:42]'.length);
  assert.equal(findComposerToken(inserted.text, inserted.cursor), undefined);
});

test('email addresses, existing references and selections do not begin mention search', () => {
  for (const text of ['person@example.com', '链接 @[cmd/main.go:42]', '看看 @符号，继续', 'foo@@bar']) {
    assert.equal(findComposerToken(text, text.length), undefined, text);
  }
  assert.equal(findComposerToken('@name', 1, 4), undefined);
  assert.deepEqual(findComposerToken('请看 @', 4), { kind: 'mention', start: 3, end: 4, query: '' });
});

test('slash command matches the leading token without matching URLs or paths in prose', () => {
  const text = '  /转为任务 后续目标';
  const token = findComposerToken(text, 5);
  assert.deepEqual(token, { kind: 'command', start: 2, end: 7, query: '转为' });
  assert.equal(replaceComposerToken(text, token, '').text, '   后续目标');
  for (const prose of ['https://a.example/test', '路径 /src/server.go', '/var/log/run']) {
    assert.equal(findComposerToken(prose, prose.length), undefined, prose);
  }
});

test('remember command extracts the explicit note and preserves ordinary chat', () => {
  assert.equal(readRememberCommand('/记住'), '');
  assert.equal(readRememberCommand('  /记住：换行约定\n原样保留'), '换行约定\n原样保留');
  assert.equal(readRememberCommand('/记住　使用统一命名'), '使用统一命名');
  assert.equal(readRememberCommand('请问 /记住 怎么使用'), undefined);
  assert.equal(readRememberCommand('/记住一词匹配'), undefined);
});


test('only relative file-like inputs get an exact file lookup', () => {
  assert.equal(projectFileCandidate('cmd\\main.go'), 'cmd/main.go');
  assert.equal(projectFileCandidate('.gitignore'), '.gitignore');
  assert.equal(projectFileCandidate('Makefile'), 'Makefile');
  assert.equal(projectFileCandidate('lookupSymbol'), undefined);
  for (const file of ['../secret.go', '/root/secret.go', 'C:\\repo\\readme.md', 'cmd//main.go', 'cmd/']) {
    assert.equal(projectFileCandidate(file), undefined, file);
  }
});
