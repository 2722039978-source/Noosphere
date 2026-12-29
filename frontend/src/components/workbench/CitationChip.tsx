import { tr } from '../../lib/language.ts';
import { FileCode } from 'lucide-react';

export function CitationChip({ label, title, onOpen }: {
  label: string;
  title?: string;
  onOpen: (trigger: HTMLButtonElement) => void;
}) {
  return <button type="button" aria-label={tr("查看出处 {0}", label)} title={title ?? label}
    className="inline-flex max-w-full items-baseline gap-1.5 rounded-control border border-optics-edge bg-optics-tint px-2 py-0.5 align-baseline font-mono text-label leading-4 text-optics-ink transition-colors duration-(--motion-fast) hover:border-optics hover:bg-surface-card"
    onClick={event => onOpen(event.currentTarget)}>
    <FileCode aria-hidden="true" className="size-3.5 shrink-0 self-center" />
    <span className="min-w-0 wrap-anywhere">{label}</span>
  </button>;
}
