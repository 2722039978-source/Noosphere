import { archiveLayout, type ArchiveLayout } from './scene/project-archive';

const layoutKey = 'noosphere-archive-layout-v1';

/** One preference for the startup artwork, compact cover and live archive. */
export function readArchiveLayout() {
  try { return archiveLayout(localStorage.getItem(layoutKey)); }
  catch { return archiveLayout(null); }
}

export function saveArchiveLayout(layout: ArchiveLayout) {
  try { localStorage.setItem(layoutKey, layout); } catch { /* Session state remains usable without storage. */ }
}
