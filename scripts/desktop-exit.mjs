// extract-and-run has two processes: the runtime that owns the temporary
// directory and the actual desktop that owns the backend and WebKit. Only the
// latter handles SIGTERM. The launcher must return the desktop's exit code.
export async function closeAppImage({ launcher, desktop, backend, signal, snapshot, wait }) {
  const stillOwned = () => {
    const children = snapshot(launcher);
    return children.some(p => p.pid === desktop.pid && p.parent === desktop.parent && p.executable === desktop.executable)
      && children.some(p => p.pid === backend.pid && p.parent === desktop.pid && p.executable === backend.executable);
  };
  const request = () => {
    if (!stillOwned()) return;
    try { signal(desktop.pid, 'SIGTERM'); }
    catch (error) { if (error.code !== 'ESRCH') throw error; }
  };
  request();
  if (await wait(4000)) return true;
  // The frontend can veto the normal close. Repeat only for the same live
  // desktop, invoking its native exit hooks. Never interrupt launcher cleanup.
  request();
  return wait(10000);
}
