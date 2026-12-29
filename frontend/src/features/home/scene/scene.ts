import { tr } from '../../../lib/language.ts';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { archiveBuffers, renderPixelRatio, softwareRenderer } from '../render-budget';
import { createArchiveLighting } from './archive-lighting';
import { instrumentMaterial } from './appearance';
import { ArchiveRack, type RackPart } from './archive-rack';
import { ARCHIVE_CASSETTES, LOOP_ADDRESSES } from './archive-loop';
import { ARCHIVE_VISIBLE_PROJECTS, type ArchiveLayout, type ProjectArchiveCard, type ProjectArchiveTransition } from './project-archive';
import { readProjectLook, type ProjectLook } from './project-look';
import { ProjectWall } from './project-wall';

type ArchiveSceneOptions = { preferPerformance?: boolean; indexInset?: () => number };

export class ArchiveScene {
  private disposed = false;
  private preparation?: Promise<void>;
  private stopWarmup?: () => void;
  private warmupTarget?: THREE.WebGLRenderTarget;
  private releaseObject(root: THREE.Object3D) {
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    const textures = new Set<THREE.Texture>();
    root.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      geometries.add(object.geometry);
      if (object instanceof THREE.InstancedMesh) object.dispose();
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
        materials.add(material);
        for (const value of Object.values(material)) {
          if (value instanceof THREE.Texture && value !== this.scene.environment) textures.add(value);
        }
      }
    });
    geometries.forEach((value) => value.dispose());
    materials.forEach((value) => value.dispose());
    textures.forEach((value) => value.dispose());
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.onProjectSelect = undefined;
    this.onProjectOpen = undefined;
    this.onProjectHover = undefined;
    this.onInvalidate = undefined;
    this.stopWarmup?.();
    this.release();
  }
  private release() {
    this.warmupTarget?.dispose();
    this.warmupTarget = undefined;
    this.releaseObject(this.scene);
    this.lighting.dispose();
    this.scene.clear();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.renderer.domElement.remove();
  }
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(34, 16 / 9, .5, 150);
  private exposure = -1;
  private drawingSize = new THREE.Vector2();
  private model = new THREE.Group();
  private cursor = new THREE.Vector2();
  private raycaster = new THREE.Raycaster();
  private lighting: ReturnType<typeof createArchiveLighting>;
  readonly software: boolean;
  private reduced = false;
  private highQuality = true;
  private studio = false;
  private atRest = false;
  private sampling: 'native' | 'overview' | 'inspection' = 'native';
  private projectCards: readonly ProjectArchiveCard[] = [];
  private projectCardRevision = '[]';
  private projectLook: ProjectLook;
  private projectWall?: ProjectWall;
  private projectSelection: string | null = null;
  private projectHover: string | null = null;
  private pickedProject: string | null = null;
  private inspecting = false;
  private layout: ArchiveLayout = 'wave';
  private projectTransition: ProjectArchiveTransition = { kind: 'idle' };
  onProjectSelect?: (id: string) => void;
  onProjectOpen?: (id: string) => void;
  onProjectHover?: (id: string | null) => void;
  onInvalidate?: () => void;
  constructor(private container: HTMLElement, private options: ArchiveSceneOptions = {}) {
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: options.preferPerformance ? "high-performance" : "default",
    });
    this.resize();
    this.renderer.info.autoReset = false;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    const gl = this.renderer.getContext();
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    this.software = !!debug && softwareRenderer(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.domElement.setAttribute('aria-hidden', 'true');
    container.appendChild(this.renderer.domElement);
    this.projectLook = readProjectLook(container);
    this.lighting = createArchiveLighting(this.renderer, this.scene);
    this.updateBuffers();
    this.applyLook(this.projectLook);
    this.bindPointer();
  }
  setProjects(cards: readonly ProjectArchiveCard[]) {
    const seen = new Set<string>();
    const visible: ProjectArchiveCard[] = [];
    for (const card of cards) {
      if (!card.id || seen.has(card.id)) continue;
      seen.add(card.id);
      visible.push(card);
      if (visible.length === ARCHIVE_VISIBLE_PROJECTS) break;
    }
    const revision = JSON.stringify(visible);
    if (revision === this.projectCardRevision) return;
    this.projectCardRevision = revision;
    this.projectCards = visible;
    this.projectWall?.setCards(visible);
    this.renderer.shadowMap.needsUpdate = true;
    this.onInvalidate?.();
  }

  selectProject(id: string | null) {
    if (this.projectSelection === id) return;
    this.projectSelection = id;
    this.projectWall?.select(id);
    this.renderer.shadowMap.needsUpdate = true;
    this.onInvalidate?.();
  }

  hoverProject(id: string | null) {
    if (this.projectHover === id) return;
    this.projectHover = id;
    this.projectWall?.hover(id);
    this.renderer.shadowMap.needsUpdate = true;
    this.onInvalidate?.();
  }

  setLayout(layout: ArchiveLayout) {
    if (layout === this.layout) return;
    this.layout = layout;
    this.projectWall?.setLayout(layout);
    this.renderer.shadowMap.needsUpdate = true;
    this.onInvalidate?.();
  }

  setInspecting(value: boolean) {
    if (this.inspecting === value) return;
    this.inspecting = value;
    this.projectWall?.setInspecting(value);
    this.renderer.shadowMap.needsUpdate = true;
    this.onInvalidate?.();
  }

  triggerEntrance() {
    this.projectWall?.triggerEntrance();
    this.onInvalidate?.();
  }

  setProjectTransition(transition: ProjectArchiveTransition) {
    const current = this.projectTransition;
    if (current.kind === transition.kind && current.id === transition.id && current.startedAt === transition.startedAt) return;
    this.projectTransition = transition;
    this.projectWall?.setTransition(transition);
    this.onInvalidate?.();
  }

  refreshTheme() {
    const next = readProjectLook(this.container);
    const previous = this.projectLook;
    if (previous.background === next.background && previous.amber === next.amber && previous.teal === next.teal &&
      previous.signal === next.signal) return false;
    this.projectLook = next;
    this.applyLook(next);
    this.projectWall?.applyLook(next);
    this.onInvalidate?.();
    return true;
  }

  private applyLook(look: ProjectLook) {
    this.renderer.setClearColor(look.background, 0);
    this.lighting.apply(look);
  }

  async load() {
    if (this.disposed) return;
    const [gltf] = await Promise.all([
      new GLTFLoader().loadAsync("/assets/archive-cassette.glb"),
      this.lighting.load(),
    ]);
    const asset = new THREE.Group().add(...gltf.scenes);
    if (this.disposed) { this.releaseObject(asset); return; }
    asset.updateMatrixWorld(true);
    const bounds = new THREE.Box3();
    let labelBounds: THREE.Box3 | undefined;
    const parts: RackPart[] = [];
    let dial: THREE.Texture | null = null;
    let pipe: THREE.MeshPhysicalMaterial | undefined, latch: THREE.MeshPhysicalMaterial | undefined;
    const anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    // One shared dial texture is retained for the whole rack. Size it once
    // for the opening viewport, keeping the full print on large displays.
    const dialDensity = this.software ? 240 : this.studio || this.renderer.domElement.width > 1600 ? 480 : 320;
    asset.traverse(object => {
      if (!(object instanceof THREE.Mesh)) return;
      const array = object.userData.archiveArraySurface;
      const geometry = object.geometry.clone().applyMatrix4(object.matrixWorld);
      geometry.computeBoundingBox();
      const source = object.material as THREE.MeshStandardMaterial;
      if (array) {
        parts.push({ name: array, geometry, source });
        return;
      }
      const name = source.name.replace(/\.\d+$/, '');
      bounds.union(geometry.boundingBox!);
      const material = instrumentMaterial(name, source, geometry, anisotropy, this.software, dialDensity);
      if (name === 'Internal_Ceramic') dial = material.map;
      if (name === 'Printed_Label') labelBounds = geometry.boundingBox!;
      if (name === 'Amber_Lightguide') pipe = material;
      if (name === 'Index_Latch') latch = material;
      const mesh = new THREE.Mesh(geometry, material);
      mesh.name = name;
      mesh.castShadow = !material.transmission && !material.transparent;
      mesh.receiveShadow = name === 'Internal_Ceramic' || name === 'Satin_Steel';
      this.model.add(mesh);
    });
    this.scene.add(this.model);
    if (!dial || !labelBounds || !pipe || !latch) throw new Error(tr("档案模型缺少必要的部件"));
    const rack = new ArchiveRack(this.scene, parts, dial, this.software);
    this.releaseObject(asset);
    const wall = new ProjectWall({
      scene: this.scene, camera: this.camera, model: this.model, rack, pipe, latch, bounds, labelBounds,
      anisotropy,
      aimHeroLight: (target, cx, cy, ambientTime, accent, strength) => this.lighting.aimHero(target, cx, cy, ambientTime, accent, strength),
      insetFraction: () => {
        const width = this.container.clientWidth;
        const inset = this.options.indexInset?.() ?? 0;
        return width && Number.isFinite(inset) ? THREE.MathUtils.clamp(inset / width, 0, .55) : 0;
      },
    }, this.projectLook);
    this.projectWall = wall;
    wall.setLayout(this.layout);
    wall.setCards(this.projectCards);
    wall.select(this.projectSelection);
    wall.hover(this.projectHover);
    wall.setInspecting(this.inspecting);
    wall.setTransition(this.projectTransition);
    void document.fonts.load('600 84px MiSans', tr("项目档案")).then(() => {
      if (this.disposed) return;
      wall.updateFont();
      this.onInvalidate?.();
    }, () => {});
  }

  prepare() {
    this.preparation ??= this.prepareScene();
    return this.preparation;
  }
  private warmShaders(scope: THREE.Object3D = this.scene) {
    const renderer = this.renderer;
    const context = renderer.getContext();
    const remaining = renderer.compile(scope, this.camera, this.scene);
    // A cold graphics driver can spend several seconds on the glass and
    // transmission programs. The poster and project rows stay usable meanwhile.
    const expires = performance.now() + 6000;
    return new Promise<void>((resolve, reject) => {
      let timer: number | undefined;
      const stop = (error?: Error) => {
        clearTimeout(timer);
        this.stopWarmup = undefined;
        if (error) reject(error);
        else resolve();
      };
      this.stopWarmup = () => stop();
      const poll = () => {
        if (this.disposed) return stop();
        if (context.isContextLost()) return stop(new Error(tr("档案墙的图形上下文已丢失。")));
        // Three's compileAsync reads the same program flag but has no
        // cancellation or context-loss guard for its polling timer.
        for (const material of remaining) {
          const properties = renderer.properties.get(material) as { currentProgram?: { isReady(): boolean } };
          if (!properties.currentProgram || properties.currentProgram.isReady()) remaining.delete(material);
        }
        if (!remaining.size) return stop();
        if (performance.now() >= expires) return stop(new Error(tr("档案墙的图形程序尚未就绪。")));
        timer = window.setTimeout(poll, 10);
      };
      poll();
    });
  }
  private async prepareScene() {
    if (this.disposed) return;
    // Precompile both the full instrument and the instanced ribbon.
    this.update(0, false);
    this.model.visible = true;
    // Include the extracted card even while its entrance starts outside the view.
    this.model.traverse(object => { if (object instanceof THREE.Mesh) object.frustumCulled = false; });
    if (!this.software) await this.prepareTransmission();
    if (this.disposed) return;
    await this.warmShaders();
    if (this.disposed) return;
    this.primeRenderer();
  }
  private async prepareTransmission() {
    // The transmission pass only draws opaque objects. Give compile() a
    // read-only view without reparenting meshes or compiling glass twice.
    const opaque = new THREE.Group();
    this.scene.traverse(object => {
      if (object instanceof THREE.Mesh && !object.material.transparent && !object.material.transmission) {
        opaque.children.push(object);
      }
    });
    const target = new THREE.WebGLRenderTarget(16, 16, { type: THREE.HalfFloatType, colorSpace: THREE.LinearSRGBColorSpace });
    this.warmupTarget = target;
    const toneMapping = this.renderer.toneMapping;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.setRenderTarget(target);
    try { await this.warmShaders(opaque); }
    finally {
      if (!this.disposed) {
        this.renderer.setRenderTarget(null);
        this.renderer.toneMapping = toneMapping;
        target.dispose();
        this.warmupTarget = undefined;
      }
    }
  }
  private primeRenderer() {
    // A draw initializes the programs used by shadows and transmission. Keep
    // this frame small so the first visible frame only pays for the live view.
    const renderer = this.renderer;
    const { x: width, y: height } = renderer.getSize(this.drawingSize);
    const pixelRatio = renderer.getPixelRatio();
    // A single triangle per part exercises the same programs. Sending all
    // 317k faces to a temporary 16px surface stalls software renderers.
    const ranges = new Map<THREE.BufferGeometry, number>();
    this.scene.traverse(object => {
      if (!(object instanceof THREE.Mesh) || ranges.has(object.geometry)) return;
      const geometry: THREE.BufferGeometry = object.geometry;
      ranges.set(geometry, geometry.drawRange.count);
      geometry.setDrawRange(geometry.drawRange.start, 3);
    });
    renderer.setDrawingBufferSize(16, 16, 1);
    try {
      renderer.render(this.scene, this.camera);
    } finally {
      for (const [geometry, count] of ranges) geometry.setDrawRange(geometry.drawRange.start, count);
      renderer.shadowMap.needsUpdate = true;
      renderer.setDrawingBufferSize(width, height, pixelRatio);
    }
  }

  setReduced(value: boolean) {
    if (this.reduced === value) return;
    this.reduced = value;
    this.updateShadowQuality();
  }
  setQuality(high: boolean, studio = false) {
    if (this.highQuality === high && this.studio === studio) return;
    this.studio = studio;
    this.highQuality = high;
    this.updateBuffers();
    this.updateShadowQuality();
    this.resize();
  }
  private updateBuffers() {
    const sizes = archiveBuffers(this.software, this.highQuality, this.studio);
    this.lighting.resizeShadow(sizes.shadow);
    if (sizes.transmission) this.renderer.transmissionResolutionScale = sizes.transmission;
  }
  private updateShadowQuality() {
    // Keep the shader variants resident when the preset changes. Low still
    // updates shadows when the project pose changes.
    this.renderer.shadowMap.autoUpdate = this.highQuality && !this.reduced;
    this.renderer.shadowMap.needsUpdate = true;
  }
  setZoom(value: number) {
    this.projectWall?.setZoom(value);
    this.renderer.shadowMap.needsUpdate = true;
    this.onInvalidate?.();
  }
  resetView() {
    this.projectWall?.resetView();
    this.renderer.shadowMap.needsUpdate = true;
    this.onInvalidate?.();
  }
  resize() {
    const w = this.container.clientWidth,
      h = this.container.clientHeight;
    if (!w || !h || this.disposed) return;
    const ratio = renderPixelRatio(w, h, devicePixelRatio, this.highQuality,
      this.sampling === 'inspection', this.sampling === 'overview', this.software);
    const size = this.renderer.getSize(this.drawingSize);
    if (size.x !== w || size.y !== h || this.renderer.getPixelRatio() !== ratio) {
      this.renderer.setDrawingBufferSize(w, h, ratio);
    }
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }
  private bindPointer() {
    const canvas = this.renderer.domElement;
    let lastPick = 0;
    let startX = 0, startY = 0;
    let dragging = false;
    let projectClick: { id: string; x: number; y: number; time: number } | undefined;

    const hitAtPointer = (event: MouseEvent) => {
      if (!this.projectWall) return null;
      const bounds = canvas.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return null;
      this.cursor.set(2 * (event.clientX - bounds.left) / bounds.width - 1,
        1 - 2 * (event.clientY - bounds.top) / bounds.height);
      this.raycaster.setFromCamera(this.cursor, this.camera);
      return this.projectWall.pickDetailed(this.raycaster.ray);
    };

    canvas.addEventListener('pointerdown', event => {
      if (event.button !== 0 || !this.projectWall) return;
      startX = event.clientX;
      startY = event.clientY;
      dragging = true;
      canvas.style.cursor = 'grabbing';
      try { canvas.setPointerCapture(event.pointerId); } catch { /* Synthetic pointers have no capture. */ }
    });
    canvas.addEventListener('pointermove', event => {
      if (dragging && this.projectWall) {
        const height = Math.max(1, canvas.clientHeight);
        this.projectWall.dragBy(event.movementX / height, event.movementY / height, event.shiftKey);
        this.renderer.shadowMap.needsUpdate = true;
        this.onInvalidate?.();
        return;
      }
      const now = performance.now();
      if (now - lastPick < 28) return;
      lastPick = now;
      const bounds = canvas.getBoundingClientRect();
      if (bounds.width && bounds.height && !this.reduced) {
        const nx = (2 * (event.clientX - bounds.left) / bounds.width) - 1;
        const ny = 1 - 2 * (event.clientY - bounds.top) / bounds.height;
        this.projectWall?.setPointer(nx, ny);
        this.onInvalidate?.();
      }
      const id = this.projectWall?.isInspecting() ? null : hitAtPointer(event)?.id ?? null;
      canvas.style.cursor = id ? 'pointer' : 'grab';
      if (id !== this.pickedProject) {
        this.pickedProject = id;
        this.onProjectHover?.(id);
      }
    });
    const stopDrag = () => {
      dragging = false;
      canvas.style.cursor = 'grab';
      this.projectWall?.releaseOrbit();
      this.renderer.shadowMap.needsUpdate = true;
      this.onInvalidate?.();
    };
    canvas.addEventListener('pointerup', event => {
      if (dragging) stopDrag();
      if (event.button !== 0 || Math.hypot(event.clientX - startX, event.clientY - startY) > 6) return;
      if (this.projectWall?.isInspecting()) return;
      // Selection can shift a plate before the second click.
      if (projectClick && event.timeStamp - projectClick.time <= 550 &&
        Math.hypot(event.clientX - projectClick.x, event.clientY - projectClick.y) <= 8) return;
      const hit = hitAtPointer(event);
      if (!hit) return;
      this.projectWall?.emitPulseAt(hit.cell);
      this.onInvalidate?.();
      if (!hit.id) return;
      projectClick = { id: hit.id, x: event.clientX, y: event.clientY, time: event.timeStamp };
      this.onProjectSelect?.(hit.id);
    });
    canvas.addEventListener('pointercancel', stopDrag);
    canvas.addEventListener('lostpointercapture', () => { if (dragging) stopDrag(); });
    canvas.addEventListener('dblclick', event => {
      if (this.projectWall?.isInspecting()) return;
      if (!projectClick || event.timeStamp - projectClick.time > 550 ||
        Math.hypot(event.clientX - projectClick.x, event.clientY - projectClick.y) > 8) return;
      this.onProjectOpen?.(projectClick.id);
      projectClick = undefined;
    });
    canvas.addEventListener('pointerleave', () => {
      if (dragging) return;
      canvas.style.cursor = 'default';
      this.pickedProject = null;
      this.projectWall?.setPointer(0, 0);
      this.onInvalidate?.();
      this.onProjectHover?.(null);
    });
  }

  update(time: number, render = true) {
    if (this.disposed || !this.projectWall) return false;
    const busy = this.projectWall.update(time, this.reduced);
    const exposure = Math.min(1, this.projectWall.layoutProgress * 1.9 + this.projectWall.detail * 2.1);
    if (this.exposure !== exposure) {
      this.exposure = exposure;
      this.container.style.setProperty('--ns-exposed', String(exposure));
    }
    const arrangement = this.projectWall.layoutProgress === 0 ? 'wave'
      : this.projectWall.layoutProgress === 1 ? 'mobius' : 'moving';
    const inspection = this.projectWall.detail > .98 ? 'ready' : busy ? 'lifting' : 'preview';
    if (this.container.dataset.arrangement !== arrangement) this.container.dataset.arrangement = arrangement;
    if (this.container.dataset.inspection !== inspection) this.container.dataset.inspection = inspection;
    if (render) {
      // Keep the live camera at its native budget during travel. Supersample
      // the final frame for the small type, glass edges and etched divisions.
      const still = !busy && this.highQuality;
      if (still !== this.atRest) {
        this.atRest = still;
        this.container.toggleAttribute('data-rest', still);
      }
      const sampling = still && this.inspecting ? 'inspection' : still && this.studio ? 'overview' : 'native';
      if (sampling !== this.sampling) {
        this.sampling = sampling;
        this.resize();
      }
      this.renderer.info.reset();
      this.renderer.render(this.scene, this.camera);
    }
    return busy;
  }

  projectViewportBounds(id: string) {
    return this.projectWall?.projectViewportBounds(id);
  }

  getStats() {
    return {
      drawCalls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
      archiveCount: this.layout === 'wave' ? ARCHIVE_CASSETTES : LOOP_ADDRESSES.length,
      archiveLayout: this.layout,
      layoutProgress: this.projectWall?.layoutProgress ?? 0,
      projectCount: this.projectCards.length,
      extraction: this.projectWall?.lift ?? 0,
      cameraDetail: this.projectWall?.detail ?? 0,
      projectSettled: this.projectWall?.settled ?? true,
      projectFrames: this.projectWall?.completedFrames ?? 0,
    };
  }
}
