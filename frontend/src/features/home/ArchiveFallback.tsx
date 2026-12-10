import { useThemeStore, type Theme } from '@/stores/theme-store';

/** An illustration of the cabinet when a live canvas cannot be used. */
export function ArchiveFallback({ theme }: { theme?: Theme }) {
  const activeTheme = useThemeStore(state => state.theme);
  const appearance = theme ?? activeTheme;

  return <img
    src={import.meta.env.BASE_URL + `assets/archive/archive-fallback-${appearance}.webp`}
    alt=""
    aria-hidden="true"
    draggable={false}
    className="pointer-events-none absolute inset-0 size-full object-cover"
    data-archive-fallback={appearance}
  />;
}
