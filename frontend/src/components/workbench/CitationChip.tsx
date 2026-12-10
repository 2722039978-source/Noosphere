export function CitationChip({ label, title, onOpen }: {
  label: string;
  title?: string;
  onOpen: (trigger: HTMLButtonElement) => void;
}) {
  return <button type="button" aria-label={`查看出处 ${label}`} title={title ?? label}
    className="inline-block max-w-full rounded-control border border-border-soft bg-bg-panel px-1 align-baseline font-mono text-label leading-4 text-text-1 wrap-anywhere hover:bg-secondary"
    onClick={event => onOpen(event.currentTarget)}>{label}</button>;
}
