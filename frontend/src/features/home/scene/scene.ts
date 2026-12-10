import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { renderPixelRatio } from '../render-budget';
import { createArchiveLighting } from './archive-lighting';
import { CardAppearance } from './appearance';
import { ARCHIVE_CASSETTES, poolCell, COLUMN_SPACING, ROW_SPACING, type ArchiveCell } from './archive-loop';
import { ARCHIVE_VISIBLE_PROJECTS, type ProjectArchiveCard, type ProjectArchiveTransition } from './project-archive';
import { applyProjectLighting, readProjectLook, type ProjectLook } from './project-look';
import { ProjectWall } from './project-wall';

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
        for (const value of Object.values(material)) if (value instanceof THREE.Texture) textures.add(value);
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
    this.appearance.disposePalettes();
    this.scene.userData.disposeEnvironment?.();
    this.light.shadow.map?.dispose();
    this.scene.clear();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.renderer.domElement.remove();
  }
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(34, 16 / 9, 0.1, 300);
  private instances: THREE.InstancedMesh[] = [];
  private model = new THREE.Group();
  private appearance = new CardAppearance();
  private cursor = new THREE.Vector2();
  private raycaster = new THREE.Raycaster();
  private positions: THREE.Vector3[] = [];
  private cells: ArchiveCell[] = [];
  private light: THREE.DirectionalLight;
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
  private projectTransition: ProjectArchiveTransition = { kind: 'idle' };
  onProjectSelect?: (id: string) => void;
  onProjectOpen?: (id: string) => void;
  onProjectHover?: (id: string | null) => void;
  onInvalidate?: () => void;
  constructor(private container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: "high-performance",
    });
    this.renderer.setPixelRatio(renderPixelRatio(container.clientWidth, container.clientHeight, devicePixelRatio, true));
    this.renderer.setSize(container.clientWidth, container.clientHeight);
    this.renderer.info.autoReset = false;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.domElement.setAttribute('aria-hidden', 'true');
    container.appendChild(this.renderer.domElement);
    this.projectLook = readProjectLook(container);
    this.scene.background = new THREE.Color(this.projectLook.background);
    this.scene.fog = new THREE.Fog(this.projectLook.background, 22, 47);
    this.light = createArchiveLighting(this.renderer, this.scene);
    this.light.castShadow = true;
    Object.assign(this.light.shadow.camera, {
      left: -16,
      right: 16,
      top: 15,
      bottom: -15,
      near: 0.1,
      far: 45,
    });
    this.light.shadow.mapSize.set(2048, 2048);
    this.light.shadow.normalBias = 0.035;
    this.light.shadow.bias = -0.0003;
    this.light.shadow.radius = 4;
    this.floor = new THREE.MeshStandardMaterial({ roughness: 0.95 });
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(200, 200), this.floor);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -4.63;
    floor.receiveShadow = true;
    this.scene.add(floor);
    applyProjectLighting(this.renderer, this.scene, this.light, this.floor, this.projectLook);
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
    this.onInvalidate?.();
  }

  hoverProject(id: string | null) {
    if (this.projectHover === id) return;
    this.projectHover = id;
    this.projectWall?.hover(id);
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
    if (previous.dark === next.dark && previous.background === next.background && previous.paper === next.paper &&
      previous.ink === next.ink && previous.metadata === next.metadata && previous.signal === next.signal) return false;
    this.projectLook = next;
    applyProjectLighting(this.renderer, this.scene, this.light, this.floor, next);
    this.appearance.applyProjectLook(next);
    this.projectWall?.applyLook(next);
    this.onInvalidate?.();
    return true;
  }

  async load() {
    if (this.disposed) return;
    const gltf = await new GLTFLoader().loadAsync(
      "/assets/archive-cassette.glb",
    );
    if (this.disposed) { this.releaseObject(gltf.scene); return; }
    gltf.scene.updateMatrixWorld(true);
    const meshes: THREE.Mesh[] = [];
    gltf.scene.traverse((o) => {
      if (o instanceof THREE.Mesh) meshes.push(o);
    });
    const count = ARCHIVE_CASSETTES;
    for (let index = 0; index < count; index++) {
      const cell = poolCell(index);
      this.cells.push(cell);
      this.positions.push(this.cellPosition(cell));
    }
    for (const mesh of meshes) {
      const geom = mesh.geometry
        .clone().applyMatrix4(mesh.matrixWorld);
      const source = mesh.material as THREE.MeshStandardMaterial;
      const name = source.name.replace(/\.\d+$/, "");
      const mat = source.clone() as THREE.MeshPhysicalMaterial;
      mat.envMapIntensity = 0.6;
      if (name === "Frosted_Polymer") {
        mat.transmission = 0.9;
        mat.thickness = 0.12;
        mat.roughness = 0.21;
        mat.ior = 1.46;
        mat.attenuationColor = new THREE.Color();
        mat.attenuationDistance = 2;
      }
      if (name === "Internal_Ceramic") {
        mat.roughness = 0.6;
      }
      if (name === "Ivory_Edges") {
        mat.roughness = 0.31;
        mat.transmission = 0.65;
        mat.thickness = 0.04;
      }
      if (name === "Optical_Diffuser") {
        mat.transmission = 0;
        mat.roughness = 0.7;
      }
      if (name === "Subsurface_Optics") {
        mat.roughness = 0.48;
        mat.metalness = 0.05;
      }
      if (name === "Optical_Edges") {
        // Internal refractive shoulders must be in the opaque capture: WebGL's
        // screen-space transmission cannot recursively sample another glass mesh.
        mat.transmission = 0;
        mat.roughness = 0.26;
        mat.metalness = 0.08;
      }
      if (name === "Amber_Lightguide") {
        // The guide sits only 0.002 ahead of the cover. At the long camera
        // distance that gap can quantize to one depth value at oblique angles.
        // Bias this narrow overlay only; retain the camera and global AO depth.
        mat.polygonOffset = true;
        mat.polygonOffsetFactor = -1;
        mat.polygonOffsetUnits = -2;
      }
      if (name === "Carbon_Ink") { geom.dispose(); mat.dispose(); continue; }
      const selectedMesh = new THREE.Mesh(geom, mat);
      selectedMesh.userData.surface = name;
      selectedMesh.castShadow = name === "Optical_Diffuser";
      selectedMesh.receiveShadow = true;
      this.model.add(selectedMesh);
      // Only the shell, edge and fasteners remain visible within tightly packed rows.
      // Keep sub-millimetre optical/typographic geometry on the extracted cassette.
      if (
        ![
          "Frosted_Polymer",
          "Ivory_Edges",
          "Titanium_Fasteners",
          "Champagne_Index",
          "Optical_Diffuser",
        ].includes(name)
      ) {
        this.appearance.register(name, mat);
        continue;
      }
      const arrayMat = mat.clone();
      if (name === "Frosted_Polymer") {
        // Hundreds of background shells use a frosted surface approximation;
        // the extracted cassette retains true transmission for inspection.
        arrayMat.transmission = 0;
        arrayMat.transparent = false;
        arrayMat.onBeforeCompile = (shader) => {
          shader.vertexShader =
            "varying float vPanelHeight;\n" + shader.vertexShader;
          shader.vertexShader = shader.vertexShader.replace(
            "#include <begin_vertex>",
            "#include <begin_vertex>\nvPanelHeight = position.y / 3.7;",
          );
          shader.fragmentShader =
            "varying float vPanelHeight;\n" + shader.fragmentShader;
          shader.fragmentShader = shader.fragmentShader.replace(
            "#include <color_fragment>",
            "#include <color_fragment>\ndiffuseColor.rgb *= mix(vec3(0.46), vec3(1.0), smoothstep(0.1, 1.0, vPanelHeight));",
          );
        };
        arrayMat.roughness = 0.28;
        arrayMat.clearcoat = 0.3;
        arrayMat.clearcoatRoughness = 0.25;
      }
      if (name === "Ivory_Edges") {
        arrayMat.transmission = 0;
        arrayMat.roughness = 0.38;
      }
      if (name === "Champagne_Index") {
        arrayMat.metalness = 0.05;
      }
      this.appearance.register(name, mat, arrayMat);
      // Preserve the bevels and openings of each material layer. A bounding box
      // fills the gaps between fasteners and overlaps the shell with dark faces.
      const inst = new THREE.InstancedMesh(geom, arrayMat, count);
      inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      inst.castShadow = name === "Optical_Diffuser";
      inst.receiveShadow = true;
      inst.frustumCulled = false;
      this.instances.push(inst);
      this.scene.add(inst);
    }
    this.appearance.applyProjectLook(this.projectLook);
    this.appearance.prepare(this.model);
    this.appearance.apply(this.model, 0);
    this.scene.add(this.model);
    const guide = this.model.children.find(child => child.userData.surface === 'Amber_Lightguide') as THREE.Mesh | undefined;
    const wall = new ProjectWall({
      scene: this.scene, camera: this.camera, model: this.model, guide,
      instances: this.instances, cells: this.cells, positions: this.positions, appearance: this.appearance,
      anisotropy: this.renderer.capabilities.getMaxAnisotropy(),
    }, this.projectLook);
    this.projectWall = wall;
    wall.setCards(this.projectCards);
    wall.select(this.projectSelection);
    wall.hover(this.projectHover);
    wall.setTransition(this.projectTransition);
    void document.fonts.load('600 83px MiSans', '项目档案').then(() => {
      if (this.disposed) return;
      wall.updateFont();
      this.onInvalidate?.();
    }, () => {});
    this.releaseObject(gltf.scene);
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
    this.appearance.apply(this.model, 1);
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
    this.update(performance.now() / 1000, false);
    this.renderer.render(this.scene, this.camera);
    this.appearance.apply(this.model, 0);
  }

  setReduced(value: boolean) {
    this.reduced = value;
  }
  setQuality(high: boolean) {
    this.highQuality = high;
    this.renderer.transmissionResolutionScale = high ? 0.5 : 0.25;
    this.renderer.shadowMap.enabled = high;

    this.resize();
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
    this.renderer.setPixelRatio(renderPixelRatio(w, h, devicePixelRatio, this.highQuality));
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }
  private bindPointer() {
    const canvas = this.renderer.domElement;
    let lastPick = 0;
    let startX = 0, startY = 0;
    let projectClick: { id: string; x: number; y: number; time: number } | undefined;

    const projectAtPointer = (event: MouseEvent) => {
      if (!this.projectWall || this.projectWall.detail > .12) return null;
      const bounds = canvas.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return null;
      this.cursor.set(2 * (event.clientX - bounds.left) / bounds.width - 1,
        1 - 2 * (event.clientY - bounds.top) / bounds.height);
      this.raycaster.setFromCamera(this.cursor, this.camera);
      return this.projectWall.pick(this.raycaster.ray);
    };

    canvas.addEventListener('pointerdown', event => {
      startX = event.clientX;
      startY = event.clientY;
    });
    canvas.addEventListener('pointermove', event => {
      const now = performance.now();
      if (now - lastPick < 30) return;
      lastPick = now;
      const id = projectAtPointer(event);
      canvas.style.cursor = id ? 'pointer' : 'default';
      if (id !== this.pickedProject) {
        this.pickedProject = id;
        this.onProjectHover?.(id);
      }
    });
    canvas.addEventListener('pointerup', event => {
      if (event.button !== 0 || Math.hypot(event.clientX - startX, event.clientY - startY) > 6) return;
      // Selection can reframe this part of the array before the second click.
      if (projectClick && event.timeStamp - projectClick.time <= 550 &&
        Math.hypot(event.clientX - projectClick.x, event.clientY - projectClick.y) <= 8) return;
      const id = projectAtPointer(event);
      if (!id) return;
      projectClick = { id, x: event.clientX, y: event.clientY, time: event.timeStamp };
      this.onProjectSelect?.(id);
    });
    canvas.addEventListener('dblclick', event => {
      if (!projectClick || event.timeStamp - projectClick.time > 550 ||
        Math.hypot(event.clientX - projectClick.x, event.clientY - projectClick.y) > 8) return;
      this.onProjectOpen?.(projectClick.id);
      projectClick = undefined;
    });
    canvas.addEventListener('pointerleave', () => {
      canvas.style.cursor = 'default';
      this.pickedProject = null;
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
