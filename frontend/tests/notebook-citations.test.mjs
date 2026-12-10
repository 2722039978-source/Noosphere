import assert from 'node:assert/strict';
import test from 'node:test';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkRehype from 'remark-rehype';
import { loadSource } from './load-source.mjs';

const { addNotebookCitations, citationLabel, messageCitationIndex } = await loadSource('../src/features/chat/message-citations.ts');

const code = (id, file = 'src/main.go') => ({ id, title: file, file, kind: 'code', workspace_id: 'test', excerpt: 'package main', start_line: 42 });
const buttonIds = (node) => [
  ...(node.properties?.dataCitationId ? [node.properties.dataCitationId] : []),
  ...(node.children ?? []).flatMap(buttonIds),
];
const uncitedNote = node => node.children.some(child => child.children?.[0]?.value === '未引用项目资料');
const appendix = node => node.children.find(child => child.properties?.ariaLabel === '提供但未引用的资料');

async function render(source, citations, settled) {
  const index = messageCitationIndex(citations, 'test');
  const md = unified().use(remarkParse).use(remarkGfm).use(remarkRehype).use(addNotebookCitations(index, settled));
  return md.run(md.parse(source), source);
}

test('only paired prose markers use citation chips, while Markdown code, links and escapes preserve their literal text', async () => {
  const source = 'See [R1] and **[S1]**. Literal \\[R2\\], `[R2]`, [link \\[R2\\]](https://example.test/) and unknown [R25].\n\n```go\n[R2]\n```';
  const tree = await render(source, [code('R1'), code('S1'), code('R2')], true);
  const paragraph = tree.children.find(node => node.tagName === 'p');
  assert.deepEqual(buttonIds(paragraph), ['R1', 'S1']);
  assert.deepEqual(buttonIds(appendix(tree)), ['R2']);
  assert.equal(uncitedNote(tree), false);
  assert.equal(citationLabel(code('R1', 'src\\main.go')), 'main.go:42');
  assert.equal(citationLabel({ kind: 'attachment', title: '需求v2.pdf', page: 3 }), '需求v2.pdf p.3');
});

test('only settled answers show citation status, and unavailable or ambiguous evidence cannot be paired', async () => {
  const input = [code('R1'), code('R1', 'other.go'), { ...code('R2'), workspace_id: 'another' }, code('R3')];
  const finished = await render('Unknown [R1], out of scope [R2], escaped \\[R3\\].', input, true);
  assert.equal(uncitedNote(finished), true);
  assert.deepEqual(buttonIds(finished), ['R3']);
  assert.deepEqual(buttonIds(appendix(finished)), ['R3']);
  const streaming = await render('Live [R3]', input, false);
  assert.deepEqual(buttonIds(streaming), ['R3']);
  assert.equal(appendix(streaming), undefined);
  assert.equal(uncitedNote(streaming), false);
  assert.equal(uncitedNote(await render('Plain answer', [], true)), true);
});
