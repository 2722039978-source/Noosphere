import * as THREE from 'three';
import type { CardAppearance } from './appearance';
import { cellKey, type ArchiveCell } from './archive-loop';
import { archiveHeight, INSPECTION_LIFT } from './motion';
import { ARCHIVE_MOTION, PROJECT_CELLS, clampProgress, projectEase, type ProjectArchiveCard, type ProjectArchiveTransition } from './project-archive';
import { ProjectLabels } from './project-labels';
import type { ProjectLook } from './project-look';

type Track = { value: number; goal: number; from: number; start: number; duration: number };
const track = (value: number): Track => ({ value, goal: value, from: value, start: 0, duration: 0 });

function advance(track: Track, goal: number, now: number, duration: number) {
  if (track.goal !== goal) {
    track.from = track.value;
    track.goal = goal;
    track.start = now;
    track.duration = duration;
  }
  if (!duration) track.duration = 0;
  const progress = duration && track.duration
    ? clampProgress((now - track.start) * 1000 / track.duration) : 1;
  track.value = THREE.MathUtils.lerp(track.from, track.goal, projectEase(progress));
  return progress < 1;
}

const selectedLift = 1.6;
const selectedLabelScale = 2.8;
const hoverLift = .16;
const defaultAim = new THREE.Vector3(-1.091, -.045, .481);
const archiveYaw = THREE.MathUtils.degToRad(59);
const archiveElevation = THREE.MathUtils.degToRad(19);
const overviewDirection = new THREE.Vector3(
  -Math.sin(archiveYaw) * Math.cos(archiveElevation), Math.sin(archiveElevation),
  Math.cos(archiveYaw) * Math.cos(archiveElevation),
);
const inspectionDirection = new THREE.Vector3(-.05, .08, 1).normalize();
const neutralLight = new THREE.Color('#bfbeba');

type CardPose = { lift: Track; alert: Track; running: Track };
type SceneParts = {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  model: THREE.Group;
  guide?: THREE.Mesh;
  instances: THREE.InstancedMesh[];
  cells: ArchiveCell[];
  positions: THREE.Vector3[];
  appearance: CardAppearance;
  anisotropy: number;
};

/** Supplies project poses and textures to the existing archive rig. */
export class ProjectWall {
  private cards: readonly ProjectArchiveCard[] = [];
  private byCell = new Map<string, ProjectArchiveCard>();
  private poses = new Map<string, CardPose>();
  private labels: ProjectLabels;
  private guide?: THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private layoutHash = '';
  private transition: ProjectArchiveTransition = { kind: 'idle' };
  private transitionStart?: number;
  private motionOwner?: string;
  private settledReturn?: string;
  private selected: string | null = null;
  private hovered: string | null = null;
  private focusX = track(0);
  private focusZ = track(0);
  private box = new THREE.Box3();
  private matrix = new THREE.Matrix4();
  private point = new THREE.Vector3();
  private dummy = new THREE.Object3D();
  private color = new THREE.Color();
  private runningColor = new THREE.Color();
  private signal = new THREE.Color();
  private visibleColor = new THREE.Color(1, 1, 1);
  private blankColor = new THREE.Color();
  private activeId?: string;
  lift = 0;
  detail = 0;
  settled = true;
  completedFrames = 0;

  constructor(private parts: SceneParts, private look: ProjectLook) {
    const { scene, guide, instances, anisotropy } = parts;
    if (guide) {
      guide.visible = false;
      const material = new THREE.MeshBasicMaterial({
        color: '#ffffff', toneMapped: false, fog: false, polygonOffset: true,
        polygonOffsetFactor: -2, polygonOffsetUnits: -3, depthWrite: false,
      });
      this.guide = new THREE.InstancedMesh(guide.geometry, material, instances[0].count);
      this.guide.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.guide.frustumCulled = false;
      scene.add(this.guide);
    }
    this.labels = new ProjectLabels(scene, anisotropy);
    this.applyLook(look);
  }

  dispose() { this.labels.dispose(); }

  updateFont() { this.labels.markFontLoaded(); this.labels.sync(this.cards, this.look); }

  applyLook(look: ProjectLook) {
    this.look = look;
    this.blankColor.setRGB(look.light.blank, look.light.blank, look.light.blank);
    this.signal.set(look.signal);
    this.renderOccupancy();
    this.labels.sync(this.cards, look);
  }

  setCards(cards: readonly ProjectArchiveCard[]) {
    const nextLayout = JSON.stringify(cards.map(card => card.id));
    this.cards = cards;
    this.labels.sync(cards, this.look);
    if (this.layoutHash !== nextLayout) {
      this.layoutHash = nextLayout;
      this.byCell = new Map(cards.map((card, index) => [cellKey(PROJECT_CELLS[index]), card]));
      const ids = new Set(cards.map(card => card.id));
      for (const id of this.poses.keys()) if (!ids.has(id)) this.poses.delete(id);
      this.renderOccupancy();
    } else {
      // Reattach new metadata records without changing the instance layout.
      cards.forEach((card, index) => this.byCell.set(cellKey(PROJECT_CELLS[index]), card));
    }
  }

  private renderOccupancy() {
    for (const instance of this.parts.instances) {
      this.parts.cells.forEach((cell, index) => instance.setColorAt(index,
        this.byCell.has(cellKey(cell)) ? this.visibleColor : this.blankColor));
      if (instance.instanceColor) instance.instanceColor.needsUpdate = true;
    }
  }

  select(id: string | null) {
    if (this.selected !== id) this.settledReturn = undefined;
    this.selected = id;
  }

  hover(id: string | null) { this.hovered = id; }

  setTransition(transition: ProjectArchiveTransition) {
    const previous = this.transition;
    if (previous.kind === transition.kind && previous.id === transition.id && previous.startedAt === transition.startedAt) return;
    this.transition = transition;
    this.transitionStart = transition.startedAt;
    this.motionOwner = transition.id ?? this.selected ?? undefined;
    if (transition.kind === 'returning') this.settledReturn = this.motionOwner;
  }

  private getPose(card: ProjectArchiveCard, lift: number) {
    let pose = this.poses.get(card.id);
    if (!pose) {
      pose = { lift: track(lift), alert: track(Number(Boolean(card.pendingApprovalCount))), running: track(Number(Boolean(card.running && !card.pendingApprovalCount))) };
      this.poses.set(card.id, pose);
    }
    return pose;
  }

  update(now: number, reduced: boolean) {
    const { cells, positions, instances, model, appearance, camera, scene } = this.parts;
    const kind = this.transition.kind;
    const transitioning = kind !== 'idle' && this.cards.some(card => card.id === this.motionOwner);
    const transitionId = transitioning ? this.motionOwner : undefined;
    const activeId = transitionId ?? this.selected;
    const reverseHold = kind === 'returning' && this.transitionStart === undefined;
    if (transitioning && this.transitionStart === undefined && !reverseHold) this.transitionStart = now;
    const currentTime = (now - (this.transitionStart ?? now)) * 1000;
    let detail = 0, overrideLift: number | undefined, print = 1, busy = false;
    if (transitioning && !reduced) {
      if (kind === 'printing') {
        print = clampProgress(currentTime / ARCHIVE_MOTION.printMs);
        busy = print < 1;
      } else if (kind === 'opening') {
        detail = projectEase((currentTime - 105) / (ARCHIVE_MOTION.openMs - 105));
        overrideLift = THREE.MathUtils.lerp(selectedLift, INSPECTION_LIFT, projectEase(currentTime / 285));
        busy = currentTime < ARCHIVE_MOTION.openMs;
      } else if (kind === 'returning') {
        detail = reverseHold ? 1 : 1 - projectEase(currentTime / 390);
        overrideLift = reverseHold ? INSPECTION_LIFT : INSPECTION_LIFT * (1 - projectEase((currentTime - 130) / (ARCHIVE_MOTION.returnMs - 130)));
        busy = !reverseHold && currentTime < ARCHIVE_MOTION.returnMs;
      }
    } else if (transitioning && kind === 'returning') overrideLift = 0;

    const selectedIndex = this.cards.findIndex(card => card.id === activeId);
    const selectedCell = PROJECT_CELLS[selectedIndex];
    const firstFrame = this.completedFrames === 0;
    const motion = reduced || firstFrame || reverseHold ? 0 : ARCHIVE_MOTION.selectMs;
    const focusX = selectedCell ? (selectedCell.lane - 2) * 3.35 : 0;
    const focusZ = selectedCell ? (selectedCell.row - 12) * .51 : 0;
    busy = advance(this.focusX, focusX, now, motion) || busy;
    busy = advance(this.focusZ, focusZ, now, motion) || busy;

    model.visible = false;
    this.activeId = undefined;
    this.lift = 0;
    this.detail = detail;
    let labelAim: THREE.Vector3 | undefined;
    const darkness = this.look.dark ? .002 : .013;
    for (const [index, cell] of cells.entries()) {
      const p = positions[index];
      const card = this.byCell.get(cellKey(cell));
      const selected = card?.id === activeId && Boolean(card);
      const hover = card?.id === this.hovered && Boolean(card);
      const standing = selected && this.settledReturn !== card?.id;
      const target = standing ? selectedLift : hover ? hoverLift : 0;
      const pose = card ? this.getPose(card, firstFrame ? target : 0) : undefined;
      if (pose) {
        const duration = reduced || selected && overrideLift !== undefined
          ? 0 : standing || pose.lift.goal >= selectedLift ? ARCHIVE_MOTION.selectMs : ARCHIVE_MOTION.hoverMs;
        busy = advance(pose.lift, target, now, duration) || busy;
        const pending = Boolean(card?.pendingApprovalCount && card.pendingApprovalCount > 0);
        busy = advance(pose.alert, Number(pending), now, reduced ? 0 : ARCHIVE_MOTION.hoverMs) || busy;
        busy = advance(pose.running, Number(Boolean(card?.running) && !pending), now, reduced ? 0 : ARCHIVE_MOTION.hoverMs) || busy;
      }
      const lift = selected && overrideLift !== undefined ? overrideLift : pose?.lift.value ?? 0;
      const extracted = selected && lift > .2;
      const tilt = (archiveHeight(cell.row + .5, cell.lane) - archiveHeight(cell.row - .5, cell.lane)) * .024 * (1 - projectEase(lift / selectedLift));
      this.dummy.position.set(p.x, p.y + archiveHeight(cell.row, cell.lane) + lift, p.z);
      this.dummy.rotation.set(tilt, 0, 0);
      this.dummy.scale.setScalar(extracted ? 0 : 1);
      this.dummy.updateMatrix();
      for (const inst of instances) inst.setMatrixAt(index, this.dummy.matrix);
      if (extracted) {
        model.visible = true;
        model.position.copy(this.dummy.position);
        model.rotation.copy(this.dummy.rotation);
        appearance.apply(model, projectEase(lift / selectedLift));
        this.activeId = card?.id;
      }
      if (selected) this.lift = lift;
      if (card) {
        const scale = selected ? THREE.MathUtils.lerp(1, selectedLabelScale, projectEase(lift / selectedLift)) : 1;
        const position = this.labels.attach(card.id, this.dummy.position, this.dummy.rotation, scale,
          card.id === transitionId && kind === 'printing' ? print : 1);
        if (selected) labelAim = position;
      }
      if (this.guide) {
        this.dummy.scale.setScalar(Boolean(pose && pose.alert.value + pose.running.value > darkness) ? 1 : 0);
        this.dummy.updateMatrix();
        this.guide.setMatrixAt(index, this.dummy.matrix);
        this.color.copy(this.signal).multiplyScalar(pose?.alert.value ?? 0);
        if (pose?.running.value) this.color.add(this.runningColor.copy(neutralLight).multiplyScalar(pose.running.value * .58));
        this.guide.setColorAt(index, this.color);
      }
    }
    for (const instance of instances) instance.instanceMatrix.needsUpdate = true;
    if (this.guide) {
      this.guide.instanceMatrix.needsUpdate = true;
      this.guide.instanceColor!.needsUpdate = true;
    }

    const aim = defaultAim.clone().add(new THREE.Vector3(this.focusX.value, 0, this.focusZ.value));
    const direction = overviewDirection.clone().lerp(inspectionDirection, detail).normalize();
    const distance = THREE.MathUtils.lerp(140, 10 * selectedLabelScale, detail);
    if (labelAim && detail > 0) aim.lerp(labelAim, detail);
    camera.position.copy(aim).addScaledVector(direction, distance);
    camera.lookAt(aim);
    const overviewSpan = Math.max(7.33, 6.5 / camera.aspect);
    const labelSpan = Math.max(.53, 1.11 / camera.aspect) * selectedLabelScale;
    const span = THREE.MathUtils.lerp(overviewSpan, labelSpan, detail);
    camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(span / (2 * distance)));
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    const fog = scene.fog as THREE.Fog;
    fog.near = distance + THREE.MathUtils.lerp(5, -1, detail);
    fog.far = distance + THREE.MathUtils.lerp(25, 12, detail);
    scene.updateMatrixWorld();
    this.completedFrames++;
    this.settled = !busy;
    return busy;
  }

  pick(ray: THREE.Ray) {
    const { instances, cells, model } = this.parts;
    const instance = instances[0];
    if (!instance) return null;
    if (!instance.geometry.boundingBox) instance.geometry.computeBoundingBox();
    const bounds = instance.geometry.boundingBox!;
    let nearest = Infinity, id: string | null = null;
    const test = (matrix: THREE.Matrix4, cardId?: string) => {
      this.box.copy(bounds).applyMatrix4(matrix);
      if (!ray.intersectBox(this.box, this.point)) return;
      const distance = ray.origin.distanceToSquared(this.point);
      if (distance < nearest) { nearest = distance; id = cardId ?? null; }
    };
    for (let index = 0; index < cells.length; index++) {
      instance.getMatrixAt(index, this.matrix);
      if (!this.matrix.elements[0] && !this.matrix.elements[1] && !this.matrix.elements[2]) continue;
      this.matrix.premultiply(instance.matrixWorld);
      test(this.matrix, this.byCell.get(cellKey(cells[index]))?.id);
    }
    if (model.visible) test(model.matrixWorld, this.activeId);
    return id;
  }
}
