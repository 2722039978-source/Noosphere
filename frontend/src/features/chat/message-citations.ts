import { tr } from '../../lib/language.ts';
import type { Element, Root, Text } from 'hast';
import type { ContextCitation } from '@/lib/api';

const referenceID = /^[A-Z][A-Z0-9_-]{0,63}$/;
const marker = /\[([A-Z][A-Z0-9_-]{0,63})\]/g;
const rawMarker = /(\\*)\[([A-Z][A-Z0-9_-]{0,63})(\\*)\]/g;
const kinds = new Set(['code', 'memory', 'artifact', 'attachment']);
const nonProse = new Set(['a', 'button', 'code', 'pre', 'script', 'style']);

export function messageCitationIndex(citations: readonly ContextCitation[] | undefined, workspaceId?: string, snapshotOnly?: boolean) {
  const index = new Map<string, ContextCitation>();
  const ambiguous = new Set<string>();
  if (!Array.isArray(citations)) return index;
  for (const item of citations) {
    if (!item || !kinds.has(item.kind) || typeof item.id !== 'string' || !referenceID.test(item.id)
      || typeof item.title !== 'string' || !item.title.trim() || typeof item.excerpt !== 'string'
      || typeof item.workspace_id !== 'string' || !item.workspace_id || (!snapshotOnly && workspaceId && item.workspace_id !== workspaceId)) continue;
    if (index.has(item.id)) {
      ambiguous.add(item.id);
      index.delete(item.id);
    } else if (!ambiguous.has(item.id)) {
      index.set(item.id, item);
    }
  }
  return index;
}

export function citationLabel(citation: ContextCitation) {
  const file = typeof citation.file === 'string' && citation.file ? citation.file : citation.title;
  const name = citation.kind === 'memory' ? file : file.slice(Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\')) + 1) || file;
  if (citation.kind === 'attachment' && Number.isSafeInteger(citation.page) && citation.page! > 0) return `${name} p.${citation.page}`;
  if ((citation.kind === 'code' || citation.kind === 'attachment') && Number.isSafeInteger(citation.start_line) && citation.start_line! > 0) return `${name}:${citation.start_line}`;
  return name;
}

function citationElement(id: string): Element {
  return { type: 'element', tagName: 'button', properties: { dataCitationId: id }, children: [{ type: 'text', value: `[${id}]` }] };
}

function markProse(parent: Root | Element, source: string, known: ReadonlyMap<string, ContextCitation>, used: Set<string>) {
  for (let index = 0; index < parent.children.length; index++) {
    const child = parent.children[index];
    if (child.type === 'element') {
      if (!nonProse.has(child.tagName)) markProse(child, source, known, used);
      continue;
    }
    if (child.type !== 'text' || !child.value.includes('[')) continue;

    const matches = [...child.value.matchAll(marker)];
    if (!matches.some(match => known.has(match[1]))) continue;
    const start = child.position?.start.offset;
    const end = child.position?.end.offset;
    const raw = start !== undefined && end !== undefined ? [...source.slice(start, end).matchAll(rawMarker)] : [];
    // Escaped brackets and character entities remain prose, even when Markdown decodes them to the same text.
    if (matches.length !== raw.length || matches.some((match, i) => match[1] !== raw[i][2])) continue;

    const pieces: (Text | Element)[] = [];
    let cursor = 0;
    matches.forEach((match, i) => {
      const startAt = match.index!;
      const id = match[1];
      if (!known.has(id) || raw[i][1].length % 2 || raw[i][3]) return;
      if (startAt > cursor) pieces.push({ type: 'text', value: child.value.slice(cursor, startAt) });
      pieces.push(citationElement(id));
      used.add(id);
      cursor = startAt + match[0].length;
    });
    if (!pieces.length) continue;
    if (cursor < child.value.length) pieces.push({ type: 'text', value: child.value.slice(cursor) });
    parent.children.splice(index, 1, ...pieces);
    index += pieces.length - 1;
  }
}

export function addNotebookCitations(known: ReadonlyMap<string, ContextCitation>, settled: boolean) {
  return () => (tree: Root, file: { value: unknown }) => {
    const source = typeof file.value === 'string' ? file.value : '';
    const used = new Set<string>();
    if (known.size) markProse(tree, source, known, used);
    if (!settled) return;

    const available = [...known.keys()].filter(id => !used.has(id));
    if (available.length) tree.children.push({
      type: 'element', tagName: 'section', properties: { ariaLabel: tr("提供但未引用的资料"), className: ['mt-3', 'text-label', 'text-text-3'] },
      children: [
        { type: 'element', tagName: 'p', properties: {}, children: [{ type: 'text', value: tr("提供但未引用的资料") }] },
        { type: 'element', tagName: 'div', properties: { className: ['mt-1', 'flex', 'flex-wrap', 'gap-1'] }, children: available.map(citationElement) },
      ],
    });
    if (source.trim() && !used.size) tree.children.push({
      type: 'element', tagName: 'p', properties: { className: ['ns-uncited-answer', 'text-meta', 'text-text-3'] },
      children: [{ type: 'text', value: tr("未引用项目资料") }],
    });
  };
}
