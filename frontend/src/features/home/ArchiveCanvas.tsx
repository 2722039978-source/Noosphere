import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { FrameBudget } from './render-budget';
import { ArchiveScene } from './scene/scene';
import { ARCHIVE_MOTION, type ProjectArchiveCard, type ProjectArchiveTransition } from './scene/project-archive';

export type ArchiveCanvasProps = {
  projects: readonly ProjectArchiveCard[];
  selectedId?: string;
  hoveredId?: string;
  transition?: ProjectArchiveTransition;
  highQuality: boolean;
  adaptive: boolean;
  onSelect: (id: string) => void;
  onOpen: (id: string) => void;
  onHover?: (id: string | null) => void;
  onFailure: () => void;
  onAutoQuality: () => void;
  onReady?: () => void;
  onOpeningFrame?: (snapshot: string) => void;
};

const idle: ProjectArchiveTransition = { kind: 'idle' };
const maxSnapshotEdge = 960;
const openingSnapshotLeadMS = 30;

async function readHandoffPixels(gl: WebGL2RenderingContext, width: number, height: number, current: (reserve?: number) => boolean) {
  const buffer = gl.createBuffer();
  if (!buffer) return;
  let fence: WebGLSync | null = null;
  try {
    // Queue the frame into a GPU buffer while the framebuffer is valid. Never wait on the GPU in the draw callback.
    const stride = width * 4;
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, stride * height, gl.STREAM_READ);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (!fence) return;
    gl.flush();
    while (current() && !gl.isContextLost()) {
      await new Promise<void>(resolve => window.setTimeout(resolve, 4));
      if (!current() || gl.isContextLost()) return;
      const status = gl.clientWaitSync(fence, 0, 0);
      if (status === gl.WAIT_FAILED) return;
      if (status === gl.TIMEOUT_EXPIRED) continue;
      if (!current(12)) return;
      const pixels = new Uint8ClampedArray(stride * height);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, pixels);
      return pixels;
    }
  } finally {
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    if (fence) gl.deleteSync(fence);
    gl.deleteBuffer(buffer);
  }
}

async function captureHandoffFrame(gl: WebGL2RenderingContext, current: (reserve?: number) => boolean) {
  const { drawingBufferWidth: width, drawingBufferHeight: height } = gl;
  if (!width || !height || gl.isContextLost()) return;
  try {
    const pixels = await readHandoffPixels(gl, width, height, current);
    if (!pixels || !current(12)) return;
    const frame = document.createElement('canvas');
    frame.width = width;
    frame.height = height;
    const frameContext = frame.getContext('2d');
    if (!frameContext) return;
    frameContext.putImageData(new ImageData(pixels, width, height), 0, 0);
    const scale = Math.min(1, maxSnapshotEdge / Math.max(width, height));
    const snapshot = document.createElement('canvas');
    snapshot.width = Math.max(1, Math.round(width * scale));
    snapshot.height = Math.max(1, Math.round(height * scale));
    const context = snapshot.getContext('2d');
    if (!context) return;
    context.translate(0, snapshot.height);
    context.scale(1, -1);
    context.drawImage(frame, 0, 0, snapshot.width, snapshot.height);
    const blob = await new Promise<Blob | null>(resolve => snapshot.toBlob(resolve, 'image/webp', 0.78));
    if (!blob || blob.type !== 'image/webp' || !current()) return;
    return await new Promise<string | undefined>(resolve => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : undefined);
      reader.readAsDataURL(blob);
    });
  } catch { /* The CSS handoff can still use the application background. */ }
}

/** Only the launch page holds a WebGL context. Each update schedules its successor while moving. */
export default function ArchiveCanvas(props: ArchiveCanvasProps) {
  const host = useRef<HTMLDivElement>(null);
  const current = useRef(props);
  const synchronize = useRef<(() => void) | undefined>(undefined);
  const [loaded, setLoaded] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);

  useLayoutEffect(() => { current.current = props; }, [props]);
  useEffect(() => { synchronize.current?.(); }, [
    props.projects, props.selectedId, props.hoveredId, props.transition, props.highQuality,
  ]);

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const container = element;

    let scene: ArchiveScene;
    try {
      scene = new ArchiveScene(container);
    } catch {
      current.current.onFailure();
      return;
    }

    const canvas = scene.renderer.domElement;
    canvas.setAttribute('aria-hidden', 'true');
    canvas.removeAttribute('aria-label');
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    const budget = new FrameBudget();
    let disposed = false;
    let assetsReady = false;
    let compiled = false;
    let firstFrame = true;
    let intersecting = false;
    let frame = 0;
    let layout = '';
    let renderedFrames = 0;
    let applied: Pick<ArchiveCanvasProps, 'projects' | 'selectedId' | 'hoveredId' | 'transition'> | undefined;
    let appliedHighQuality: boolean | undefined;
    let capturedOpening: number | undefined;
    let requestedLow = false;

    function canDraw() {
      return compiled && !disposed && !document.hidden && intersecting && container.clientWidth > 0 && container.clientHeight > 0;
    }

    function stopDrawing() {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      budget.reset();
    }

    function requestDraw() {
      if (!frame && canDraw()) frame = requestAnimationFrame(draw);
    }

    function draw(now: number) {
      frame = 0;
      if (!canDraw()) return;
      let moving: boolean;
      const seconds = now / 1000;
      try {
        moving = scene.update(seconds);
      } catch {
        fail();
        return;
      }
      if (import.meta.env.DEV) container.dataset.archiveFrames = String(++renderedFrames);
      if (firstFrame) {
        firstFrame = false;
        setLoaded(true);
        current.current.onReady?.();
      }
      const awaitingSnapshot = captureOpening(seconds);
      if (moving && current.current.adaptive && current.current.highQuality && !requestedLow && budget.sample(now)) {
        requestedLow = true;
        current.current.onAutoQuality();
      }
      if (moving || awaitingSnapshot) requestDraw();
      else budget.pause();
    }

    function captureOpening(seconds: number) {
      const transition = applied?.transition;
      const capture = current.current.onOpeningFrame;
      if (!capture || media.matches || !current.current.highQuality || transition?.kind !== 'opening' ||
          transition.startedAt == null || capturedOpening === transition.startedAt) return false;
      const startedAt = transition.startedAt;
      // Start the read near the end of the push to leave time for asynchronous encoding.
      if ((seconds - startedAt) * 1000 < ARCHIVE_MOTION.openMs - openingSnapshotLeadMS) return true;
      capturedOpening = startedAt;
      const deadline = startedAt * 1000 + ARCHIVE_MOTION.transferMs;
      const isCurrent = (reserve = 0) => !disposed && !media.matches && current.current.highQuality &&
        applied?.transition?.kind === 'opening' && applied.transition.startedAt === startedAt &&
        performance.now() + reserve < deadline;
      const gl = scene.renderer.getContext();
      if ('fenceSync' in gl && isCurrent(12)) {
        void captureHandoffFrame(gl, isCurrent).then(image => {
          if (image && isCurrent()) capture(image);
        });
      }
      return false;
    }

    function updateScene() {
      if (disposed) return;
      const next = current.current;
      const qualityChanged = appliedHighQuality !== next.highQuality;
      if (qualityChanged) {
        appliedHighQuality = next.highQuality;
        requestedLow = false;
        budget.reset();
        scene.setQuality(next.highQuality);
        scene.setReduced(media.matches || !next.highQuality);
      }
      if (!assetsReady) return;
      const projectDataChanged = !applied || applied.projects !== next.projects;
      const selectionChanged = !applied || applied.selectedId !== next.selectedId;
      const hoverChanged = !applied || applied.hoveredId !== next.hoveredId;
      const previousPhase = applied?.transition ?? idle;
      const phase = next.transition ?? idle;
      const phaseChanged = !applied || previousPhase.kind !== phase.kind || previousPhase.id !== phase.id ||
        previousPhase.startedAt !== phase.startedAt;
      if (projectDataChanged) scene.setProjects(next.projects);
      if (projectDataChanged || selectionChanged) scene.selectProject(next.selectedId ?? null);
      if (projectDataChanged || hoverChanged) scene.hoverProject(next.hoveredId ?? null);
      if (phaseChanged) scene.setProjectTransition(phase);
      if (qualityChanged) requestDraw();
      applied = {
        projects: next.projects,
        selectedId: next.selectedId,
        hoveredId: next.hoveredId,
        transition: next.transition,
      };
    }

    const resize = () => {
      if (disposed) return;
      const size = `${container.clientWidth}:${container.clientHeight}:${window.devicePixelRatio}`;
      if (layout === size) return;
      layout = size;
      scene.resize();
      if (canDraw()) requestDraw();
      else stopDrawing();
    };
    const changeMotion = () => {
      setReducedMotion(media.matches);
      scene.setReduced(media.matches || !current.current.highQuality);
      requestDraw();
    };
    const changeVisibility = () => {
      if (canDraw()) requestDraw();
      else stopDrawing();
    };
    const resizeObserver = new ResizeObserver(resize);
    const intersectionObserver = new IntersectionObserver(([entry]) => {
      intersecting = entry.isIntersecting;
      changeVisibility();
    });
    const themeObserver = new MutationObserver(() => {
      if (!disposed) scene.refreshTheme();
    });

    function dispose() {
      if (disposed) return;
      disposed = true;
      stopDrawing();
      resizeObserver.disconnect();
      intersectionObserver.disconnect();
      themeObserver.disconnect();
      canvas.removeEventListener('webglcontextlost', fail);
      media.removeEventListener('change', changeMotion);
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', changeVisibility);
      synchronize.current = undefined;
      scene.onInvalidate = undefined;
      scene.onProjectSelect = undefined;
      scene.onProjectOpen = undefined;
      scene.onProjectHover = undefined;
      scene.dispose();
    }

    function fail(event?: Event) {
      if (disposed) return;
      event?.preventDefault();
      dispose();
      setLoaded(false);
      current.current.onFailure();
    }

    resizeObserver.observe(container);
    intersectionObserver.observe(container);
    for (let parent: HTMLElement | null = container; parent; parent = parent.parentElement) {
      themeObserver.observe(parent, { attributeFilter: ['class', 'style'] });
    }
    canvas.addEventListener('webglcontextlost', fail);
    media.addEventListener('change', changeMotion);
    window.addEventListener('resize', resize, { passive: true });
    document.addEventListener('visibilitychange', changeVisibility);
    scene.onInvalidate = requestDraw;
    scene.onProjectSelect = id => current.current.onSelect(id);
    scene.onProjectOpen = id => current.current.onOpen(id);
    scene.onProjectHover = id => current.current.onHover?.(id);
    synchronize.current = updateScene;

    async function load() {
      try {
        scene.setProjects([]);
        setReducedMotion(media.matches);
        updateScene();
        await scene.load();
        if (disposed) return;
        assetsReady = true;
        updateScene();
        await scene.prepare();
        if (disposed) return;
        compiled = true;
        requestDraw();
      } catch {
        fail();
      }
    }
    void load();
    return dispose;
  }, []);

  return <div ref={host} className="ns-full-scene" aria-hidden="true" data-loaded={loaded}
    data-static={reducedMotion || !props.highQuality} />;
}
