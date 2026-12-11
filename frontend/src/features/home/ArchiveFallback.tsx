/** An illustration of the dark bronze archive cabinet when a live canvas cannot be used. */
export function ArchiveFallback() {
  return <img
    src={import.meta.env.BASE_URL + 'assets/archive/archive-fallback-dark.webp'}
    alt=""
    aria-hidden="true"
    decoding="async"
    draggable={false}
    className="pointer-events-none absolute inset-0 size-full object-cover"
    data-archive-fallback="dark"
  />;
}
