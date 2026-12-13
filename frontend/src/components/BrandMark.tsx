export function BrandMark({ className = 'size-5' }: { className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" className={'shrink-0 text-amber ' + className} fill="none">
      <path d="M8 0v16M0 8h16M2.35 2.35l11.3 11.3m0-11.3L2.35 13.65" stroke="currentColor" strokeWidth="2.4" />
    </svg>
  );
}
