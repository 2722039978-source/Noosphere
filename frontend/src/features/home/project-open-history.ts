const key = 'noosphere-project-opened-at-v1';

export function projectOpenedAt(): Record<string, string> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? '{}');
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return {};
    return Object.fromEntries(Object.entries(saved).filter(([, time]) => typeof time === 'string' && Number.isFinite(Date.parse(time))));
  } catch {
    return {};
  }
}

export function rememberProjectOpened(workspaceId: string) {
  try {
    localStorage.setItem(key, JSON.stringify({ ...projectOpenedAt(), [workspaceId]: new Date().toISOString() }));
  } catch {
    // Directory access and session restoration still work when metadata cannot be saved.
  }
}
