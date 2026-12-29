import { observeVisibility, workbenchHidden } from '@/lib/workbench-visibility';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { archiveThumbnail, saveArchiveThumbnail } from './archive-thumbnail';
import { FrameBudget } from './render-budget';
import { ArchiveScene } from './scene/scene';
import { ARCHIVE_MOTION, type ArchiveLayout, type ProjectArchiveCard, type ProjectArchiveTransition } from './scene/project-archive';

export type ArchiveCanvasProps = {
  layout?: ArchiveLayout;
  projects: readonly ProjectArchiveCard[];
  selectedId?: string;
  hoveredId?: string;
  inspecting?: boolean;
  zoom?: number;
  resetView?: number;
  motionDisabled?: boolean;
  paused?: boolean;
  entranceSignal?: number;
  transition?: ProjectArchiveTransition;
  highQuality: boolean;
  adaptive: boolean;
  getIndexInset?: () => number;
  captureThumbnails?: boolean;
  onSelect: (id: string) => void;
  onOpen: (id: string) => void;
  onHover?: (id: string | null) => void;
  onFailure: () => void;
  onAutoQuality: () => void;
  onPreparing?: () => void;
  onReady?: () => void;
  onOpeningFrame?: (snapshot: string) => void;
};

const idle: ProjectArchiveTransition = { kind: 'idle' };
const maxSnapshotEdge = 960;
const openingSnapshotLeadMS = 32;
const thumbnailWidth = 160;
const thumbnailHeight = 96;

type ReadRegion = { x: number; y: number; width: number; height: number };

// Do not use gl.finish() here. Returning to the event loop keeps the list
// usable during a slow first draw and allows a route change to cancel the wait.
async function gpuComplete(gl: WebGL2RenderingContext, current: () => boolean, interval: number) {
  const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  if (!fence) return false;
  try {
    gl.flush();
    while (current() && !gl.isContextLost()) {
      await new Promise<void>(resolve => window.setTimeout(resolve, interval));
      if (!current() || gl.isContextLost()) break;
      const status = gl.clientWaitSync(fence, 0, 0);
      if (status !== gl.TIMEOUT_EXPIRED) return status !== gl.WAIT_FAILED;
    }
    return false;
  } finally {
    if (!gl.isContextLost()) gl.deleteSync(fence);
  }
}

async function readHandoffPixels(gl: WebGL2RenderingContext, width: number, height: number, current: (reserve?: number) => boolean) {
  const buffer = gl.createBuffer();
  if (!buffer) return;
  try {
    // Queue the frame into a GPU buffer while the framebuffer is valid. Never wait on the GPU in the draw callback.
    const stride = width * 4;
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, stride * height, gl.STREAM_READ);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    if (!await gpuComplete(gl, current, 4) || !current(12)) return;
    const pixels = new Uint8ClampedArray(stride * height);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, pixels);
    return pixels;
  } finally {
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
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
    const image = await encodeWebp(snapshot);
    if (current()) return image;
  } catch { /* The CSS handoff can still use the application background. */ }
}

async function encodeWebp(frame: HTMLCanvasElement) {
  const blob = await new Promise<Blob | null>(resolve => frame.toBlob(resolve, 'image/webp', .78));
  if (!blob || blob.type !== 'image/webp') return;
  return new Promise<string | undefined>(resolve => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : undefined);
    reader.readAsDataURL(blob);
  });
}

function cropThumbnail(bounds: ReadRegion, bufferWidth: number, bufferHeight: number): ReadRegion | undefined {
  const aspect = thumbnailWidth / thumbnailHeight;
  const paddedWidth = Math.max(bounds.width * bufferWidth, bounds.height * bufferHeight * aspect) * 1.08;
  const width = Math.round(Math.min(paddedWidth, bufferWidth, bufferHeight * aspect));
  const height = Math.round(width / aspect);
  if (width < 12 || height < 8 || width > bufferWidth || height > bufferHeight) return;
  const centerX = (bounds.x + bounds.width / 2) * bufferWidth;
  const centerY = (bounds.y + bounds.height / 2) * bufferHeight;
  if (centerX < 0 || centerX > bufferWidth || centerY < 0 || centerY > bufferHeight) return;
  return {
    x: Math.max(0, Math.min(bufferWidth - width, Math.round(centerX - width / 2))),
    y: Math.max(0, Math.min(bufferHeight - height, Math.round(centerY - height / 2))),
    width,
    height,
  };
}

async function captureThumbnailWebp(source: HTMLCanvasElement, crop: ReadRegion) {
  const thumbnail = document.createElement('canvas');
  thumbnail.width = thumbnailWidth;
  thumbnail.height = thumbnailHeight;
  const output = thumbnail.getContext('2d');
  if (!output) return;
  if (typeof createImageBitmap === 'function') {
    // Snapshot before WebGL presents the frame and resample asynchronously.
    const bitmap = await createImageBitmap(source, crop.x, crop.y, crop.width, crop.height, {
      resizeWidth: thumbnailWidth, resizeHeight: thumbnailHeight, resizeQuality: 'high',
    });
    try { output.drawImage(bitmap, 0, 0); }
    finally { bitmap.close(); }
  } else {
    output.drawImage(source, crop.x, crop.y, crop.width, crop.height, 0, 0, thumbnailWidth, thumbnailHeight);
  }
  return encodeWebp(thumbnail);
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
    props.layout, props.projects, props.selectedId, props.hoveredId, props.inspecting, props.zoom, props.resetView, props.motionDisabled, props.paused, props.entranceSignal, props.transition, props.highQuality, props.adaptive,
  ]);

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const container = element;

    let scene: ArchiveScene;
    try {
      scene = new ArchiveScene(container, {
        preferPerformance: current.current.highQuality && !current.current.adaptive,
        indexInset: () => current.current.getIndexInset?.() ?? 0,
      });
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
    let drawingEnabled = false;
    let firstFrame = true;
    let intersecting = false;
    let frame = 0;
    let ambientTimer = 0;
    let ambientUntil = 0;
    const noteActivity = () => { ambientUntil = performance.now() + 1600; };
    const context = scene.renderer.getContext();
    const gpu = 'fenceSync' in context ? context : undefined;
    const submitted: { sync: WebGLSync; time: number }[] = [];
    let allowOverlap = false;
    let layout = '';
    let renderedFrames = 0;
    let applied: Pick<ArchiveCanvasProps, 'layout' | 'projects' | 'selectedId' | 'hoveredId' | 'inspecting' | 'zoom' | 'resetView' | 'motionDisabled' | 'paused' | 'entranceSignal' | 'transition'> | undefined;
    let appliedHighQuality: boolean | undefined;
    let appliedAdaptive: boolean | undefined;
    let capturedOpening: number | undefined;
    const thumbnailAttempts = new Set<string>();
    let requestedLow = false;

    function canDraw() {
      return drawingEnabled && !disposed && !workbenchHidden() && intersecting && container.clientWidth > 0 && container.clientHeight > 0;
    }

    function stopDrawing() {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      if (ambientTimer) clearTimeout(ambientTimer);
      ambientTimer = 0;
      budget.reset();
    }

    function ambientMotionAllowed() {
      // A stationary pointer can hover the full-window canvas indefinitely.
      // Let the final ripples fade, then sleep until input or data changes.
      return performance.now() < ambientUntil && !media.matches && !current.current.motionDisabled
        && current.current.highQuality && canvas.matches(':hover');
    }

    function requestDraw() {
      if (ambientTimer) {
        clearTimeout(ambientTimer);
        ambientTimer = 0;
      }
      if (!frame && canDraw()) frame = requestAnimationFrame(draw);
    }

    async function presentFirstFrame() {
      // renderer.render() submits commands. The driver may still be drawing
      // the first frame when it returns, particularly on a software GPU.
      const gl = scene.renderer.getContext();
      const submittedAt = performance.now();
      const expires = submittedAt + 15000;
      const currentFrame = () => !disposed && performance.now() < expires;
      if ('fenceSync' in gl && !await gpuComplete(gl, currentFrame, 10)) return fail();
      if (disposed) return;
      // A software driver can take seconds per frame. Waiting for three
      // more moving frames here queues work long after the last input.
      if (scene.software && current.current.adaptive && current.current.highQuality &&
          performance.now() - submittedAt > 250 && !workbenchHidden()) {
        requestedLow = true;
        current.current.onAutoQuality();
        scene.setReduced(true);
      }
      drawingEnabled = true;
      if (!applied?.transition || applied.transition.kind === 'idle') scene.triggerEntrance();
      noteActivity();
      setLoaded(true);
      current.current.onReady?.();
      requestDraw();
    }

    function draw(now: number) {
      frame = 0;
      if (!canDraw()) return;
      // Let a fast driver prepare the next frame while it finishes this one.
      // Start serially, so slow software renderers never build a backlog.
      while (gpu && submitted.length) {
        const { sync, time } = submitted[0];
        const status = gpu.clientWaitSync(sync, 0, 0);
        if (status === gpu.TIMEOUT_EXPIRED) {
          if (allowOverlap && submitted.length === 1 && now - time < 24) break;
          requestDraw();
          return;
        }
        gpu.deleteSync(sync);
        submitted.shift();
        if (status === gpu.WAIT_FAILED && gpu.isContextLost()) return fail();
        allowOverlap = status !== gpu.WAIT_FAILED && now - time < 28;
      }
      const renderStart = performance.now();
      let moving: boolean;
      const seconds = now / 1000;
      try {
        moving = scene.update(seconds);
      } catch (error) {
        if (import.meta.env.DEV) console.warn("Archive rendering failed", error);
        fail();
        return;
      }
      const renderMs = performance.now() - renderStart;
      if (import.meta.env.DEV) container.dataset.archiveFrames = String(++renderedFrames);
      if (firstFrame) {
        firstFrame = false;
        drawingEnabled = false;
        void presentFirstFrame().catch(() => fail());
        return;
      }
      const awaitingSnapshot = captureOpening(seconds);
      if (!moving) captureThumbnail();
      if (moving && current.current.adaptive && current.current.highQuality && !requestedLow && budget.sample(now)) {
        requestedLow = true;
        current.current.onAutoQuality();
      }
      if (current.current.paused) {
        budget.pause();
        return;
      }
      if (moving || awaitingSnapshot) {
        if (gpu) {
          const sync = gpu.fenceSync(gpu.SYNC_GPU_COMMANDS_COMPLETE, 0);
          if (sync) submitted.push({ sync, time: now });
          gpu.flush();
        }
        requestDraw();
      } else {
        budget.pause();
        if (ambientMotionAllowed() && !ambientTimer) {
          const delay = Math.max(34, Math.min(240, Math.round(renderMs * 2.5)));
          ambientTimer = window.setTimeout(() => {
            ambientTimer = 0;
            if (canDraw()) frame = requestAnimationFrame(draw);
          }, delay);
        }
      }
    }

    function captureThumbnail() {
      const next = current.current;
      if (!next.captureThumbnails || !next.selectedId || next.transition?.kind === 'printing') return;
      const project = next.projects.find(card => card.id === next.selectedId);
      if (!project) return;
      const theme = getComputedStyle(container).getPropertyValue('--notebook-color-scheme').trim() === 'dark' ? 'dark' : 'light';
      const attempt = JSON.stringify([project.id, project.path, theme]);
      if (thumbnailAttempts.has(attempt) || archiveThumbnail(project, theme)) return;
      const bounds = scene.projectViewportBounds?.(project.id);
      if (!bounds) return;
      const crop = cropThumbnail(bounds, canvas.width, canvas.height);
      if (!crop) return;
      thumbnailAttempts.add(attempt);
      void captureThumbnailWebp(canvas, crop)
        .then(image => {
          if (image) saveArchiveThumbnail(project, theme, image);
          else thumbnailAttempts.delete(attempt);
        }, () => thumbnailAttempts.delete(attempt));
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
      const qualityChanged = appliedHighQuality !== next.highQuality || appliedAdaptive !== next.adaptive ||
        applied?.motionDisabled !== next.motionDisabled;
      if (qualityChanged) {
        appliedHighQuality = next.highQuality;
        appliedAdaptive = next.adaptive;
        requestedLow = false;
        budget.reset();
        scene.setQuality(next.highQuality, next.highQuality && !next.adaptive);
        scene.setReduced(media.matches || !next.highQuality || !!next.motionDisabled);
      }
      if (!assetsReady) return;
      const projectDataChanged = !applied || applied.projects !== next.projects;
      const selectionChanged = !applied || applied.selectedId !== next.selectedId;
      const hoverChanged = !applied || applied.hoveredId !== next.hoveredId;
      const inspectChanged = !applied || Boolean(applied.inspecting) !== Boolean(next.inspecting);
      const entranceChanged = applied && next.entranceSignal !== undefined && applied.entranceSignal !== next.entranceSignal;
      const previousPhase = applied?.transition ?? idle;
      const phase = next.transition ?? idle;
      const phaseChanged = !applied || previousPhase.kind !== phase.kind || previousPhase.id !== phase.id ||
        previousPhase.startedAt !== phase.startedAt;
      if (applied?.layout !== next.layout) {
        scene.setLayout(next.layout ?? 'wave');
        budget.reset();
      }
      if (projectDataChanged) scene.setProjects(next.projects);
      if (projectDataChanged || selectionChanged) scene.selectProject(next.selectedId ?? null);
      if (projectDataChanged || hoverChanged) scene.hoverProject(next.hoveredId ?? null);
      if (inspectChanged) scene.setInspecting(Boolean(next.inspecting));
      if (next.resetView && next.resetView !== applied?.resetView) scene.resetView();
      if (next.zoom !== undefined && (next.zoom !== applied?.zoom || inspectChanged || selectionChanged)) {
        scene.setZoom(next.zoom);
      }
      if (entranceChanged) scene.triggerEntrance();
      if (phaseChanged) scene.setProjectTransition(phase);
      const changed = qualityChanged || projectDataChanged || selectionChanged || hoverChanged || inspectChanged ||
        entranceChanged || phaseChanged || applied?.layout !== next.layout || applied?.zoom !== next.zoom ||
        applied?.resetView !== next.resetView || applied?.paused !== next.paused;
      if (qualityChanged || (changed && !next.paused)) requestDraw();
      applied = {
        layout: next.layout,
        projects: next.projects,
        selectedId: next.selectedId,
        hoveredId: next.hoveredId,
        inspecting: next.inspecting,
        zoom: next.zoom,
        resetView: next.resetView,
        motionDisabled: next.motionDisabled,
        paused: next.paused,
        entranceSignal: next.entranceSignal,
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
      scene.setReduced(media.matches || !current.current.highQuality || !!current.current.motionDisabled);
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
      canvas.removeEventListener('pointermove', noteActivity);
      media.removeEventListener('change', changeMotion);
      window.removeEventListener('resize', resize);
      stopVisibility();
      synchronize.current = undefined;
      scene.onInvalidate = undefined;
      scene.onProjectSelect = undefined;
      scene.onProjectOpen = undefined;
      scene.onProjectHover = undefined;
      if (gpu && !gpu.isContextLost()) for (const { sync } of submitted) gpu.deleteSync(sync);
      submitted.length = 0;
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
    canvas.addEventListener('pointermove', noteActivity, { passive: true });
    media.addEventListener('change', changeMotion);
    window.addEventListener('resize', resize, { passive: true });
    const stopVisibility = observeVisibility(changeVisibility);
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
        current.current.onPreparing?.();
        updateScene();
        await scene.prepare();
        if (disposed) return;
        drawingEnabled = true;
        requestDraw();
      } catch (error) {
        if (import.meta.env.DEV) console.warn("Archive loading failed", error);
        fail();
      }
    }
    void load();
    return dispose;
  }, []);

  return <div ref={host} className="ns-full-scene" aria-hidden="true" data-loaded={loaded}
    data-static={reducedMotion || !props.highQuality || !!props.motionDisabled} />;
}
