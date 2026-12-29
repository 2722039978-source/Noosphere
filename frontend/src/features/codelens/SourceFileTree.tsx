import { tr } from '../../lib/language.ts';
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, FileText, Folder, FolderOpen } from 'lucide-react';
import { cn } from '@/lib/utils';
import { type SourceHit, type SourceTreeNode } from './source-tree';

type Row = { node: SourceTreeNode; id: string; level: number; parent?: string; position: number; size: number };

function visibleRows(nodes: SourceTreeNode[], collapsed: ReadonlySet<string>, level = 1, parent?: string): Row[] {
  return nodes.flatMap((node, index) => {
    const id = `${node.kind}:${node.path}`;
    const row = { node, id, level, parent, position: index + 1, size: nodes.length };
    return node.kind === 'directory' && !collapsed.has(id) ? [row, ...visibleRows(node.children, collapsed, level + 1, id)] : [row];
  });
}

export function SourceFileTree({ nodes, onOpen }: { nodes: SourceTreeNode[]; onOpen: (location: SourceHit, trigger: HTMLElement) => void }) {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [focused, setFocused] = useState('');
  const [selected, setSelected] = useState('');
  const treeId = useId();
  const tree = useRef<HTMLDivElement>(null);
  const rows = visibleRows(nodes, collapsed);
  const tabStop = rows.some(row => row.id === focused) ? focused : rows[0]?.id;
  const siblings = new Map<string | undefined, { row: Row; index: number }[]>();
  rows.forEach((row, index) => {
    const group = siblings.get(row.parent) ?? [];
    group.push({ row, index });
    siblings.set(row.parent, group);
  });

  function toggle(id: string) {
    setCollapsed(current => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function focus(id?: string) {
    if (id) tree.current?.querySelector<HTMLButtonElement>(`[data-source-node="${CSS.escape(id)}"]`)?.focus();
  }

  function move(event: KeyboardEvent<HTMLButtonElement>, row: Row, index: number) {
    const branch = row.node.kind === 'directory';
    if (!['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    if (event.key === 'Home') focus(rows[0]?.id);
    else if (event.key === 'End') focus(rows[rows.length - 1]?.id);
    else if (event.key === 'ArrowUp') focus(rows[index - 1]?.id);
    else if (event.key === 'ArrowDown') focus(rows[index + 1]?.id);
    else if (event.key === 'ArrowRight' && branch) {
      if (collapsed.has(row.id)) toggle(row.id);
      else if (rows[index + 1]?.parent === row.id) focus(rows[index + 1].id);
    } else if (event.key === 'ArrowLeft') {
      if (branch && !collapsed.has(row.id)) toggle(row.id);
      else focus(row.parent);
    }
  }

  function renderLevel(parent?: string): ReactNode {
    return siblings.get(parent)?.map(({ row, index }) => {
      const { node, id, level, position, size } = row;
      const expanded = node.kind === 'directory' ? !collapsed.has(id) : undefined;
      const Disclosure = expanded ? ChevronDown : ChevronRight;
      const Icon = expanded === undefined ? FileText : expanded ? FolderOpen : Folder;
      const group = `${treeId}-group-${index}`;
      return <div key={id} role="none"><button type="button" role="treeitem" data-source-node={id} tabIndex={tabStop === id ? 0 : -1}
        aria-expanded={expanded} aria-selected={node.kind === 'file' ? selected === id : undefined}
        aria-level={level} aria-posinset={position} aria-setsize={size} aria-owns={expanded ? group : undefined} title={node.path}
        className={cn('flex min-h-8 w-full min-w-0 items-center gap-2 rounded-control px-2 text-left text-label hover:bg-secondary',
          node.kind === 'file' && selected === id && 'ns-lightguide bg-amber-tint font-medium text-amber-ink')}
        style={{ paddingInlineStart: 8 + Math.min(level - 1, 6) * 12 }} onFocus={() => setFocused(id)} onKeyDown={event => move(event, row, index)}
        onClick={event => {
          if (node.kind === 'directory') toggle(id);
          else {
            setSelected(id);
            onOpen(node.location, event.currentTarget);
          }
        }}>
        {expanded === undefined ? <span aria-hidden="true" className="w-3 shrink-0" /> : <Disclosure aria-hidden="true" className="size-3 shrink-0 text-text-3" />}
        <Icon aria-hidden="true" className={cn('size-4 shrink-0 stroke-[1.5]', expanded === undefined ? 'text-text-3' : 'text-optics-ink')} />
        <span className="min-w-0 truncate font-mono">{node.name}</span>
      </button>
      {expanded && <div id={group} role="group" className="space-y-1">{renderLevel(id)}</div>}</div>;
    });
  }

  return <div ref={tree} role="tree" aria-label={tr("搜索结果文件树")} className="min-w-0 space-y-1">
    {renderLevel()}
  </div>;
}
