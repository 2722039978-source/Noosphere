// WebView2 can stay "visible" while its owning Win32 window is minimized.
// A loss of keyboard focus alone must not pause a visible secondary window.
let minimized = false;
const listeners = new Set<() => void>();

export function workbenchHidden() {
  return minimized || document.hidden || document.visibilityState === 'hidden';
}

export function setWindowMinimized(value: boolean) {
  if (minimized === value) return;
  const wasHidden = workbenchHidden();
  minimized = value;
  document.documentElement.toggleAttribute('data-minimized', value);
  if (wasHidden !== workbenchHidden()) listeners.forEach(listener => listener());
}

export function observeVisibility(listener: () => void) {
  listeners.add(listener);
  document.addEventListener('visibilitychange', listener);
  return () => {
    listeners.delete(listener);
    document.removeEventListener('visibilitychange', listener);
  };
}
