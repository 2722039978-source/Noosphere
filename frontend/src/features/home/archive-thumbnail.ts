type ThumbnailTheme = 'light' | 'dark';
type Project = { id: string; path: string };
const maximumEntries = 24;
const thumbnails = new Map<string, string>();
const listeners = new Set<() => void>();

function key(project: Project, theme: ThumbnailTheme) {
  return JSON.stringify([project.id, project.path, theme]);
}

export function archiveThumbnail(project: Project, theme: ThumbnailTheme) {
  return thumbnails.get(key(project, theme));
}

export function saveArchiveThumbnail(project: Project, theme: ThumbnailTheme, image: string) {
  const id = key(project, theme);
  thumbnails.delete(id);
  thumbnails.set(id, image);
  if (thumbnails.size > maximumEntries) {
    const oldest = thumbnails.keys().next().value;
    if (oldest !== undefined) thumbnails.delete(oldest);
  }
  listeners.forEach(notify => notify());
}

export function listenForArchiveThumbnails(notify: () => void) {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
}
