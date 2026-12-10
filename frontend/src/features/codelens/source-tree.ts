import type { SourceLocation } from '@/lib/api';

export interface SourceHit extends SourceLocation { excerpt?: string }

export type SourceTreeNode = {
  kind: 'directory'; name: string; path: string; children: SourceTreeNode[];
} | {
  kind: 'file'; name: string; path: string; location: SourceHit;
};

export function sourcePathParts(path: string) {
  const normalized = path.replace(/\\/g, '/');
  if (!normalized || normalized.startsWith('/') || /^[a-z]:/i.test(normalized) || /[\u0000-\u001f]/.test(normalized)) return;
  const parts = normalized.split('/');
  return parts.every(part => part && part !== '.' && part !== '..') ? parts : undefined;
}

export function isSourceLocation(value: unknown): value is SourceHit {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<SourceHit>;
  return typeof item.file === 'string' && !!sourcePathParts(item.file) &&
    typeof item.start_line === 'number' && Number.isSafeInteger(item.start_line) && item.start_line > 0 &&
    typeof item.end_line === 'number' && Number.isSafeInteger(item.end_line) && item.end_line >= item.start_line &&
    (item.source_hash === undefined || typeof item.source_hash === 'string') &&
    (item.symbol === undefined || typeof item.symbol === 'string') &&
    (item.excerpt === undefined || typeof item.excerpt === 'string');
}

export function buildSourceTree(locations: readonly SourceHit[]): SourceTreeNode[] {
  const roots: SourceTreeNode[] = [];
  const nodes = new Map<string, SourceTreeNode>();
  for (const location of locations) {
    const parts = sourcePathParts(location.file);
    if (!parts) continue;
    let siblings = roots;
    let path = '';
    for (const [index, name] of parts.entries()) {
      path = path ? `${path}/${name}` : name;
      const leaf = index === parts.length - 1;
      const key = `${leaf ? 'file' : 'directory'}:${path}`;
      let node = nodes.get(key);
      if (!node) {
        node = leaf ? { kind: 'file', path, name, location } : { kind: 'directory', path, name, children: [] };
        siblings.push(node);
        nodes.set(key, node);
      }
      if (node.kind === 'directory') siblings = node.children;
    }
  }

  function order(siblings: SourceTreeNode[]) {
    siblings.sort((a, b) => a.kind === b.kind
      ? a.name.localeCompare(b.name, undefined, { numeric: true }) : a.kind === 'directory' ? -1 : 1);
    for (const node of siblings) if (node.kind === 'directory') order(node.children);
  }
  order(roots);
  return roots;
}
