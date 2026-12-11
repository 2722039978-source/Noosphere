import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { renderPixelRatio } from '../render-budget';
import { createArchiveLighting } from './archive-lighting';
import { CardAppearance } from './appearance';
import { ARCHIVE_CASSETTES, poolCell, COLUMN_SPACING, ROW_SPACING, type ArchiveCell } from './archive-loop';
import { ARCHIVE_VISIBLE_PROJECTS, type ProjectArchiveCard, type ProjectArchiveTransition } from './project-archive';
import { isArchiveSurface, readProjectLook, type ProjectLook } from './project-look';
import { ProjectWall } from './project-wall';

type ArchiveSceneOptions = { indexInset?: () => number };

function removeBakedLabelRelief(geometry: THREE.BufferGeometry, recess: THREE.Box3) {
  const index = geometry.index;
  if (!index) return;
  const position = geometry.getAttribute('position');
  const isRelief = (vertex: number) =>
    position.getZ(vertex) > recess.max.z + .02 &&
    position.getX(vertex) >= recess.min.x && position.getX(vertex) <= recess.max.x &&
    position.getY(vertex) >= recess.min.y && position.getY(vertex) <= recess.max.y;
  const retained: number[] = [];
  for (let i = 0; i < index.count; i += 3) {
    const a = index.getX(i), b = index.getX(i + 1), c = index.getX(i + 2);
    if (!isRelief(a) || !isRelief(b) || !isRelief(c)) retained.push(a, b, c);
  }
  geometry.setIndex(retained);
}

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
    this.projectWall?.dispose();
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
  private instances: THREE.InstancedMesh[] = [];
  private drawingSize = new THREE.Vector2();
  private model = new THREE.Group();
  private appearance: CardAppearance;
  private cursor = new THREE.Vector2();
  private raycaster = new THREE.Raycaster();
  private positions: THREE.Vector3[] = [];
  private cells: ArchiveCell[] = [];
  private lighting: ReturnType<typeof createArchiveLighting>;
  private floor: THREE.MeshStandardMaterial;
  private reduced = false;
  private highQuality = true;
  private projectCards: readonly ProjectArchiveCard[] = [];
  private projectCardRevision = '[]';
  private projectLook: ProjectLook;
  private projectWall?: ProjectWall;
  private projectSelection: string | null = null;
  private projectHover: string | null = null;
  private pickedProject: string | null = null;
  private inspecting = false;
  private projectTransition: ProjectArchiveTransition = { kind: 'idle' };
  onProjectSelect?: (id: string) => void;
  onProjectOpen?: (id: string) => void;
  onProjectHover?: (id: string | null) => void;
  onInvalidate?: () => void;
  constructor(private container: HTMLElement, private options: ArchiveSceneOptions = {}) {
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: "high-performance",
    });
    this.resize();
    this.renderer.info.autoReset = false;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.transmissionResolutionScale = .5;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.domElement.setAttribute('aria-hidden', 'true');
    container.appendChild(this.renderer.domElement);
    this.projectLook = readProjectLook(container);
    this.scene.background = new THREE.Color(this.projectLook.background);
    this.scene.fog = new THREE.Fog(this.projectLook.background, 22, 47);
    this.lighting = createArchiveLighting(this.renderer, this.scene);
    this.appearance = new CardAppearance(this.projectLook, this.scene.environment);
    this.floor = new THREE.MeshStandardMaterial({ roughness: .95 });
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(200, 200), this.floor);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -4.63;
    floor.receiveShadow = true;
    this.scene.add(floor);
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
    if (previous.dark === next.dark && previous.background === next.background && previous.ink === next.ink &&
      previous.metadata === next.metadata && previous.amber === next.amber && previous.teal === next.teal &&
      previous.signal === next.signal) return false;
    this.projectLook = next;
    this.applyLook(next);
    this.appearance.applyLook(next);
    this.projectWall?.applyLook(next);
    this.onInvalidate?.();
    return true;
  }

  private applyLook(look: ProjectLook) {
    (this.scene.background as THREE.Color).set(look.background);
    (this.scene.fog as THREE.Fog).color.set(look.background);
    this.floor.color.set(look.background);
    this.lighting.apply(look);
  }

  async load() {
    if (this.disposed) return;
    const gltf = await new GLTFLoader().loadAsync(
      "/assets/archive-cassette.glb",
    );
    if (this.disposed) { this.releaseObject(gltf.scene); return; }
    gltf.scene.updateMatrixWorld(true);
    const meshes: THREE.Mesh[] = [];
    const arrayMeshes = new Map<string, THREE.Mesh>();
    gltf.scene.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      const surface: unknown = o.userData.archiveArraySurface;
      if (typeof surface === 'string') arrayMeshes.set(surface, o);
      else meshes.push(o);
    });
    const count = ARCHIVE_CASSETTES;
    for (let index = 0; index < count; index++) {
      const cell = poolCell(index);
      this.cells.push(cell);
      this.positions.push(this.cellPosition(cell));
    }
    let guide: THREE.BufferGeometry | undefined;
    const printed = meshes.find(mesh => (mesh.material as THREE.Material).name.replace(/\.\d+$/, '') === 'Printed_Label');
    printed?.geometry.computeBoundingBox();
    const labelBounds = printed?.geometry.boundingBox?.clone().applyMatrix4(printed.matrixWorld);
    const bounds = new THREE.Box3();
    for (const mesh of meshes) {
      const source = mesh.material as THREE.Material;
      const name = source.name.replace(/\.\d+$/, '');
      if (!isArchiveSurface(name) && name !== 'Amber_Lightguide') continue;
      const geometry = mesh.geometry.clone().applyMatrix4(mesh.matrixWorld);
      geometry.computeBoundingBox();
      if (name === 'Amber_Lightguide') {
        guide = geometry;
        continue;
      }
      bounds.union(geometry.boundingBox!);
      if (name === 'Internal_Ceramic' && labelBounds) removeBakedLabelRelief(geometry, labelBounds);
      const { high, array } = this.appearance.create(name, source.side, geometry);
      const castsShadow = name === 'Optical_Diffuser' || name === 'Ivory_Edges';
      const selectedMesh = new THREE.Mesh(geometry, high);
      selectedMesh.castShadow = castsShadow;
      selectedMesh.receiveShadow = true;
      this.model.add(selectedMesh);
      if (!array) continue;
      // Repeated cassettes use the reduced meshes bundled alongside the
      // original close-up geometry. Both use the same surface palette.
      const arrayMesh = arrayMeshes.get(name);
      const arrayGeometry = arrayMesh ? arrayMesh.geometry.clone().applyMatrix4(arrayMesh.matrixWorld) : geometry;
      const instance = new THREE.InstancedMesh(arrayGeometry, array, count);
      instance.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      instance.castShadow = castsShadow;
      instance.receiveShadow = true;
      instance.frustumCulled = false;
      this.instances.push(instance);
      this.scene.add(instance);
    }
    this.releaseObject(gltf.scene);
    this.scene.add(this.model);
    const wall = new ProjectWall({
      scene: this.scene, camera: this.camera, model: this.model, guide, labelBounds, bounds,
      instances: this.instances, cells: this.cells, positions: this.positions, appearance: this.appearance,
      anisotropy: this.renderer.capabilities.getMaxAnisotropy(),
      aimHeroLight: (target, cx, cy, ambientTime, accent, strength) => this.lighting.aimHero(target, cx, cy, ambientTime, accent, strength),
      insetFraction: () => {
        const width = this.container.clientWidth;
        const inset = this.options.indexInset?.() ?? 0;
        return width && Number.isFinite(inset) ? THREE.MathUtils.clamp(inset / width, 0, .55) : 0;
      },
    }, this.projectLook);
    this.projectWall = wall;
    wall.setCards(this.projectCards);
    wall.select(this.projectSelection);
    wall.hover(this.projectHover);
    wall.setInspecting(this.inspecting);
    wall.setTransition(this.projectTransition);
    void document.fonts.load('600 84px MiSans', '项目档案').then(() => {
      if (this.disposed) return;
      wall.updateFont();
      this.onInvalidate?.();
    }, () => {});
  }

  prepare() {
    this.preparation ??= this.prepareScene();
    return this.preparation;
  }
  private warmShaders() {
    const renderer = this.renderer;
    const context = renderer.getContext();
    const remaining = renderer.compile(this.scene, this.camera);
    const expires = performance.now() + 1800;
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
        if (context.isContextLost()) return stop(new Error('档案墙的图形上下文已丢失。'));
        // Three's compileAsync reads the same program flag but has no
        // cancellation or context-loss guard for its polling timer.
        for (const material of remaining) {
          const properties = renderer.properties.get(material) as { currentProgram?: { isReady(): boolean } };
          if (!properties.currentProgram || properties.currentProgram.isReady()) remaining.delete(material);
        }
        if (!remaining.size) return stop();
        if (performance.now() >= expires) return stop(new Error('档案墙的图形程序尚未就绪。'));
        timer = window.setTimeout(poll, 10);
      };
      poll();
    });
  }
  private async prepareScene() {
    if (this.disposed) return;
    // Compile the stable shader variants before revealing the canvas. Material
    // interpolation only changes uniforms, not shader defines, after this point.
    this.update(0, false);
    this.model.visible = true;
    this.appearance.setQuality(1);
    // Include the extracted card even while its entrance starts outside the view.
    this.model.traverse(object => { if (object instanceof THREE.Mesh) object.frustumCulled = false; });
    // Transmission first renders opaque surfaces into a linear offscreen target.
    // Precompile that variant too, otherwise it first compiles as the card enters.
    const target = new THREE.WebGLRenderTarget(16, 16, { type: THREE.HalfFloatType, colorSpace: THREE.LinearSRGBColorSpace });
    this.warmupTarget = target;
    const toneMapping = this.renderer.toneMapping;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.setRenderTarget(target);
    try { await this.warmShaders(); }
    finally {
      if (!this.disposed) {
        this.renderer.setRenderTarget(null);
        this.renderer.toneMapping = toneMapping;
        target.dispose();
        this.warmupTarget = undefined;
      }
    }
    if (this.disposed) return;
    await this.warmShaders();
    if (this.disposed) return;

    // A draw initializes the programs used by shadows and transmission. Keep
    // this frame small so the first visible frame only pays for the live view.
    const renderer = this.renderer;
    const { x: width, y: height } = renderer.getSize(this.drawingSize);
    const pixelRatio = renderer.getPixelRatio();
    renderer.setDrawingBufferSize(16, 16, 1);
    try {
      renderer.render(this.scene, this.camera);
    } finally {
      renderer.setDrawingBufferSize(width, height, pixelRatio);
    }
  }

  setReduced(value: boolean) {
    if (this.reduced === value) return;
    this.reduced = value;
    this.updateShadowQuality();
  }
  setQuality(high: boolean) {
    if (this.highQuality === high) return;
    this.highQuality = high;
    this.renderer.transmissionResolutionScale = high ? 0.5 : 0.25;
    this.updateShadowQuality();
    this.resize();
  }
  private updateShadowQuality() {
    // Keep the shader variants resident when the preset changes. Low still
    // updates shadows when the project pose changes.
    this.renderer.shadowMap.autoUpdate = this.highQuality && !this.reduced;
    this.renderer.shadowMap.needsUpdate = true;
  }
  private cellPosition(cell: ArchiveCell) {
    return new THREE.Vector3(
      (cell.lane - 2) * COLUMN_SPACING,
      -4.6,
      (cell.row - 15.5) * ROW_SPACING,
    );
  }
  resize() {
    const w = this.container.clientWidth,
      h = this.container.clientHeight;
    if (!w || !h || this.disposed) return;
    const ratio = renderPixelRatio(w, h, devicePixelRatio, this.highQuality);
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
      startX = event.clientX;
      startY = event.clientY;
      if (event.button === 0 && this.projectWall?.isInspecting()) {
        dragging = true;
        canvas.style.cursor = 'grabbing';
        try { canvas.setPointerCapture(event.pointerId); } catch {}
      }
    });
    canvas.addEventListener('pointermove', event => {
      if (dragging && this.projectWall?.isInspecting()) {
        this.projectWall.rotateBy(event.movementX, event.movementY);
        this.onInvalidate?.();
        return;
      }
      const now = performance.now();
      if (now - lastPick < 30) return;
      lastPick = now;
      const bounds = canvas.getBoundingClientRect();
      if (bounds.width && bounds.height && !this.reduced) {
        const nx = (2 * (event.clientX - bounds.left) / bounds.width) - 1;
        const ny = 1 - (2 * (event.clientY - bounds.top) / bounds.height);
        this.projectWall?.setPointer(nx, ny);
        this.onInvalidate?.();
      }
      if (this.projectWall?.isInspecting()) {
        canvas.style.cursor = 'grab';
        return;
      }
      const hit = hitAtPointer(event);
      const id = hit?.id ?? null;
      canvas.style.cursor = hit ? 'pointer' : 'default';
      if (id !== this.pickedProject) {
        this.pickedProject = id;
        this.onProjectHover?.(id);
      }
    });
    canvas.addEventListener('pointerup', event => {
      if (dragging) {
        dragging = false;
        canvas.style.cursor = this.projectWall?.isInspecting() ? 'grab' : 'default';
        return;
      }
      if (event.button !== 0 || Math.hypot(event.clientX - startX, event.clientY - startY) > 6) return;
      if (this.projectWall?.isInspecting()) return;
      // Selection can reframe this part of the array before the second click.
      if (projectClick && event.timeStamp - projectClick.time <= 550 &&
        Math.hypot(event.clientX - projectClick.x, event.clientY - projectClick.y) <= 8) return;
      const hit = hitAtPointer(event);
      if (!hit) return;
      // Every click on the 3D archive wall emits a live radial ripple wave!
      this.projectWall?.emitPulseAt(hit.cell);
      this.onInvalidate?.();
      if (!hit.id) return;
      projectClick = { id: hit.id, x: event.clientX, y: event.clientY, time: event.timeStamp };
      this.onProjectSelect?.(hit.id);
    });
    canvas.addEventListener('pointercancel', () => { dragging = false; });
    canvas.addEventListener('dblclick', event => {
      if (this.projectWall?.isInspecting()) return;
      if (!projectClick || event.timeStamp - projectClick.time > 550 ||
        Math.hypot(event.clientX - projectClick.x, event.clientY - projectClick.y) > 8) return;
      this.onProjectOpen?.(projectClick.id);
      projectClick = undefined;
    });
    canvas.addEventListener('pointerleave', () => {
      dragging = false;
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
    this.container.dataset.inspection = this.projectWall.detail > .98 ? 'ready' : busy ? 'lifting' : 'preview';
    this.renderer.info.reset();
    if (render) this.renderer.render(this.scene, this.camera);
    return busy;
  }

  projectViewportBounds(id: string) {
    return this.projectWall?.projectViewportBounds(id);
  }

  getStats() {
    return {
      drawCalls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
      archiveCount: this.positions.length,
      projectCount: this.projectCards.length,
      extraction: this.projectWall?.lift ?? 0,
      cameraDetail: this.projectWall?.detail ?? 0,
      projectSettled: this.projectWall?.settled ?? true,
      projectFrames: this.projectWall?.completedFrames ?? 0,
    };
  }
}
