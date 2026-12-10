import { Button } from '@/components/ui/button';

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
    <div role="group" aria-label="记忆候选" aria-busy={pending}
      className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-label text-text-2">
      <p className="min-w-0 wrap-anywhere">记下：<span>{prompt}</span>？</p>
      <div className="inline-flex shrink-0 items-center gap-1">
        <Button type="button" size="sm" variant="link" className="h-6 px-1 text-label" onClick={onRemember} disabled={pending}>
          {pending ? '正在记住…' : '记住'}
        </Button>
        <Button type="button" size="sm" variant="ghost" className="h-6 px-1 text-label text-text-2" onClick={onIgnore} disabled={pending}>忽略</Button>
      </div>
      {error && <p role="alert" className="basis-full wrap-anywhere text-signal">{error}</p>}
    </div>
  );
}
