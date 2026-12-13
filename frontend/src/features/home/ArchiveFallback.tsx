import { useEffect, useRef, useState } from 'react';

import type { ArchiveLayout } from './scene/project-archive';

const archiveAssets = import.meta.env.BASE_URL + 'assets/archive/';

/** A render of the unlabelled archive for the desktop shell without a live canvas. */
export function ArchiveFallback({ layout = 'wave', retiring = false, returning = false }: {
  layout?: ArchiveLayout; retiring?: boolean; returning?: boolean;
}) {
  return <img
    src={archiveAssets + (returning ? 'archive-return.webp' : layout === 'wave' ? 'archive-wave.webp' : 'archive-fallback-dark.webp')}
    alt=""
    aria-hidden="true"
    decoding={returning ? 'sync' : 'async'}
    draggable={false}
    className="pointer-events-none absolute inset-0 size-full object-contain"
    data-archive-fallback={retiring ? undefined : 'dark'}
  />;
}

/** Keep the static plate in front until WebGL has drawn, including while the
 * dynamic import, asset decoder or graphics driver is still preparing. */
export function ArchivePoster({ layout, ready, animate, returning }: {
  layout: ArchiveLayout;
  ready: boolean;
  animate: boolean;
  returning: boolean;
}) {
  const [retired, setRetired] = useState(false);
  const cover = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Warm the matching handoff pose off the critical path. No project
    // snapshot, path or personal label is persisted.
    if (ready && animate && !returning && !retired) {
      const plate = new Image();
      plate.src = archiveAssets + 'archive-return.webp';
      void plate.decode().catch(() => undefined);
    }
  }, [ready, animate, returning, retired]);

  useEffect(() => {
    if (!ready) { setRetired(false); return; }
    if (retired) return;
    // A browser can delay its compositor for longer than the entire scan.
    // Follow the animation's own lifetime, including cancellation by preferences.
    const motion = cover.current?.getAnimations().find(a => a instanceof CSSAnimation &&
      a.animationName === (returning ? 'ns-archive-crossfade' : 'ns-archive-scan'));
    if (!motion) { setRetired(true); return; }
    let active = true;
    const finish = () => { if (active) setRetired(true); };
    void motion.finished.then(finish, finish);
    return () => { active = false; };
  }, [ready, animate, returning, retired]);

  if (ready && (retired || !animate)) return null;
  return <div ref={cover} className="ns-archive-poster ns-plot-guides" aria-hidden="true"
    data-exit={ready ? returning ? 'dissolve' : 'scan' : undefined}>
    <i /><i />
    <ArchiveFallback layout={layout} retiring={ready} returning={returning} />
  </div>;
}
