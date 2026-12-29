import { tr } from '../../lib/language.ts';
import { Button } from '@/components/ui/button';
import { Bookmark } from 'lucide-react';

interface MemoryHintProps {
  content: string;
  pending: boolean;
  error?: string;
  onRemember: () => void;
  onIgnore: () => void;
}

export function MemoryHint({ content, pending, error, onRemember, onIgnore }: MemoryHintProps) {
  const prompt = content.replace(/[。.!！?？]+$/u, '') || content;
  return (
    <div role="group" aria-label={tr("记忆候选")} aria-busy={pending}
      className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-control border border-amber-edge bg-amber-tint px-3 py-1.5 text-label text-text-2">
      <p className="flex min-w-0 flex-1 items-baseline gap-2 wrap-anywhere"><Bookmark aria-hidden="true" className="size-3.5 shrink-0 self-center text-amber-ink" /><span>{tr("记下「")}<span>{prompt}</span>」？</span></p>
      <div className="inline-flex shrink-0 items-center gap-1">
        <Button type="button" size="sm" variant="link" className="h-6 px-1 text-label" onClick={onRemember} disabled={pending}>
          {pending ? tr("正在记住…") : tr("记住")}
        </Button>
        <Button type="button" size="sm" variant="ghost" className="h-6 px-1 text-label text-text-2" onClick={onIgnore} disabled={pending}>{tr("忽略")}</Button>
      </div>
      {error && <p role="alert" className="basis-full wrap-anywhere text-signal">{error}</p>}
    </div>
  );
}
