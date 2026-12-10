import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSource } from './load-source.mjs';

const { sourcePreviewWindow, sourcePreviewLines } = await loadSource('../src/components/workbench/source-preview.ts');

test('source preview includes context without shifting the cited range off the 200-line window', () => {
  assert.deepEqual(sourcePreviewWindow({ file: 'main.go', start_line: 42, end_line: 45, source_hash: 'a' }), {
    file: 'main.go', start_line: 39, end_line: 48, source_hash: 'a',
  });
  assert.deepEqual(sourcePreviewWindow({ file: 'main.go', start_line: 1, end_line: 2 }), {
    file: 'main.go', start_line: 1, end_line: 5,
  });
  assert.deepEqual(sourcePreviewWindow({ file: 'main.go', start_line: 25, end_line: 500 }), {
    file: 'main.go', start_line: 25, end_line: 224,
  });
});

test('source excerpt keeps blank lines and their original numbers', () => {
  assert.deepEqual(sourcePreviewLines('first\r\n\r\nthird\n[truncated]', 41, 49), [
    { line: 41, text: 'first' }, { line: 42, text: '' }, { line: 43, text: 'third' },
  ]);
});

test('an automatic title omits reference tokens before or after a question', async () => {
  const { automaticSessionTitle, splitProjectReferences } = await loadSource('../src/features/chat/chat-backup.ts');
  const question = '@[cmd/main.go:42] 这个服务怎么启动？ @[README.md:1]';
  assert.deepEqual(splitProjectReferences(question), ['', '@[cmd/main.go:42]', ' 这个服务怎么启动？ ', '@[README.md:1]', '']);
  assert.equal(automaticSessionTitle(question), '这个服务怎么启动？');
  assert.equal(automaticSessionTitle('参考 [R1]'), '参考 [R1]');
});
