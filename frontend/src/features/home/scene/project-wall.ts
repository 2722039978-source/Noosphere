import * as THREE from 'three';
import type { CardAppearance } from './appearance';
import { cellKey, COLUMN_SPACING, ROW_SPACING, type ArchiveCell } from './archive-loop';
import {
  archiveWave,
  baselineSelectionWave,
  columnStrength,
  damp,
  idleWave,
  INSPECTION_LIFT,
  returnStep,
  settlingWave,
  smooth,
  spring,
  type Spring,
} from './motion';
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

const selectedLift = 1.65;
const occupiedLift = .16;
const hoverLift = .24;
const defaultAim = new THREE.Vector3(-1.091, .72, .481);
const archiveYaw = THREE.MathUtils.degToRad(52);
const archiveElevation = THREE.MathUtils.degToRad(25);
const overviewDirection = new THREE.Vector3(
  -Math.sin(archiveYaw) * Math.cos(archiveElevation), Math.sin(archiveElevation),
  Math.cos(archiveYaw) * Math.cos(archiveElevation),
);
const inspectionDirection = new THREE.Vector3(-.10, .09, 1).normalize();

type Pulse = { row: number; lane: number; time: number };
type CardPose = { lift: Spring; emphasis: Track; alert: Track; running: Track };
type SceneParts = {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  model: THREE.Group;
  guide?: THREE.BufferGeometry;
  labelBounds?: THREE.Box3;
  bounds: THREE.Box3;
  instances: THREE.InstancedMesh[];
  cells: ArchiveCell[];
  positions: THREE.Vector3[];
  appearance: CardAppearance;
  anisotropy: number;
  aimHeroLight?: (target: THREE.Vector3, cursorX: number, cursorY: number, ambientTime: number, accent?: THREE.Color, accentStrength?: number) => void;
  insetFraction: () => number;
};

/** Supplies dynamic wave, ripple, spring extraction, inspection & texture state to the archive rig. */
export class ProjectWall {
  private cards: readonly ProjectArchiveCard[] = [];
  private byCell = new Map<string, ProjectArchiveCard>();
  private poses = new Map<string, CardPose>();
  private labels?: ProjectLabels;
  private guide?: THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private layoutHash = '';
  private transition: ProjectArchiveTransition = { kind: 'idle' };
  private transitionStart?: number;
  private motionOwner?: string;
  private settledReturn?: string;
  private selected: string | null = null;
  private hovered: string | null = null;
  private inspecting = false;

  /* Spring-damped spatial motion & wave choreography (restored from 8902496) */
  private lastTime = 0;
  private focusX = spring(0);
  private focusZ = spring(0);
  private shoulder = spring(12);
  private laneFocus = spring(2);
  private inspectBlend = spring(0);
  private rotationY = 0;
  private targetRotationY = 0;
  private rotationX = 0;
  private targetRotationX = 0;

  /* Entrance sweeping scan wave + radial click/selection ripple pulses */
  private entranceScan = 22.0;
  private entranceBlend = 1.0;
  private entranceTriggered = false;
  private pulses: Pulse[] = [];
  private pendingSelectionPulse = false;

  private cursorX = track(0);
  private cursorY = track(0);
  private pointerGoalX = 0;
  private pointerGoalY = 0;
  private heroAccent = new THREE.Color('#FF9442');
  private heroAccentStrength = 0;
  private heroLightTarget = new THREE.Vector3();
  private box = new THREE.Box3();
  private matrix = new THREE.Matrix4();
  private point = new THREE.Vector3();
  private inspectionTarget = new THREE.Vector3();
  private dummy = new THREE.Object3D();
  private color = new THREE.Color();
  private amber = new THREE.Color();
  private teal = new THREE.Color();
  private signal = new THREE.Color();
  private visibleColor = new THREE.Color(1, 1, 1);
  private blankColor = new THREE.Color();
  private activeId?: string;
  lift = 0;
  detail = 0;
  settled = true;
  completedFrames = 0;

  constructor(private parts: SceneParts, private look: ProjectLook) {
    const { scene, guide, anisotropy, labelBounds } = parts;
    if (guide) {
      const material = new THREE.MeshBasicMaterial({
        color: '#ffffff', toneMapped: false, fog: true, transparent: true, polygonOffset: true,
        polygonOffsetFactor: -2, polygonOffsetUnits: -3, depthWrite: false,
      });
      this.guide = new THREE.InstancedMesh(guide, material, parts.cells.length);
      this.guide.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.guide.frustumCulled = false;
      scene.add(this.guide);
    }
    if (labelBounds) this.labels = new ProjectLabels(scene, anisotropy, labelBounds);
    parts.bounds.getCenter(this.inspectionTarget);
    this.applyLook(look);
  }

  dispose() { this.labels?.dispose(); }

  updateFont() { this.labels?.markFontLoaded(); this.labels?.sync(this.cards, this.look); }

  applyLook(look: ProjectLook) {
    this.look = look;
    this.blankColor.set(look.blank);
    this.amber.set(look.amber);
    this.teal.set(look.teal);
    this.signal.set(look.signal);
    this.renderOccupancy();
    this.labels?.sync(this.cards, look);
  }

  setCards(cards: readonly ProjectArchiveCard[]) {
    const nextLayout = JSON.stringify(cards.map(card => card.id));
    this.cards = cards;
    this.labels?.sync(cards, this.look);
    if (this.layoutHash !== nextLayout) {
      this.layoutHash = nextLayout;
      this.byCell = new Map(cards.map((card, index) => [cellKey(PROJECT_CELLS[index]), card]));
      const ids = new Set(cards.map(card => card.id));
      for (const id of this.poses.keys()) if (!ids.has(id)) this.poses.delete(id);
      this.renderOccupancy();
    } else {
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

  triggerEntrance() {
    this.entranceScan = 22.0;
    this.entranceBlend = 1.0;
    this.entranceTriggered = true;
    this.emitPulseAt({ row: 12, lane: 2 });
  }

  emitPulseAt(cell: ArchiveCell) {
    const now = this.lastTime || performance.now() / 1000;
    this.pulses.push({ row: cell.row, lane: cell.lane, time: now });
    if (this.pulses.length > 6) this.pulses.shift();
  }

  select(id: string | null) {
    if (this.selected !== id) {
      this.settledReturn = undefined;
      if (this.selected !== null && id !== null) this.pendingSelectionPulse = true;
      this.targetRotationY = 0;
      this.targetRotationX = 0;
    }
    this.selected = id;
  }

  hover(id: string | null) { this.hovered = id; }

  setInspecting(value: boolean) {
    if (this.inspecting === value) return;
    this.inspecting = value;
    if (!value) {
      this.targetRotationY = 0;
      this.targetRotationX = 0;
    }
  }

  isInspecting() { return this.inspecting; }

  rotateBy(dx: number, dy: number) {
    if (!this.inspecting) return;
    this.targetRotationY = THREE.MathUtils.clamp(this.targetRotationY + dx * 0.0055, -0.85, 0.85);
    this.targetRotationX = THREE.MathUtils.clamp(this.targetRotationX + dy * 0.0032, -0.26, 0.26);
  }

  setPointer(nx: number, ny: number) {
    this.pointerGoalX = THREE.MathUtils.clamp(nx, -1, 1);
    this.pointerGoalY = THREE.MathUtils.clamp(ny, -1, 1);
  }

  setTransition(transition: ProjectArchiveTransition) {
    const previous = this.transition;
    if (previous.kind === transition.kind && previous.id === transition.id && previous.startedAt === transition.startedAt) return;
    this.transition = transition;
    this.transitionStart = transition.startedAt;
    this.motionOwner = transition.id ?? this.selected ?? undefined;
    if (transition.kind === 'returning') {
      this.settledReturn = this.motionOwner;
      this.inspecting = false;
      this.targetRotationY = 0;
      this.targetRotationX = 0;
    }
    if (transition.kind === 'opening') {
      this.inspecting = false;
      this.targetRotationY = 0;
      this.targetRotationX = 0;
    }
  }

  private getPose(card: ProjectArchiveCard, lift: number, emphasis: number) {
    let pose = this.poses.get(card.id);
    if (!pose) {
      pose = {
        lift: spring(lift),
        emphasis: track(emphasis),
        alert: track(Number(Boolean(card.pendingApprovalCount))),
        running: track(Number(Boolean(card.running && !card.pendingApprovalCount))),
      };
      this.poses.set(card.id, pose);
    }
    return pose;
  }

  update(now: number, reduced: boolean) {
    const { cells, positions, instances, model, appearance, camera, scene } = this.parts;
    const dt = this.lastTime > 0 ? Math.min(Math.max(now - this.lastTime, 0.001), 0.05) : 0.016;
    this.lastTime = now;

    if (!this.entranceTriggered && !reduced) {
      this.entranceTriggered = true;
      this.entranceScan = 22.0;
      this.entranceBlend = 1.0;
    }

    const kind = this.transition.kind;
    const transitioning = kind !== 'idle' && this.cards.some(card => card.id === this.motionOwner);
    const transitionId = transitioning ? this.motionOwner : undefined;
    const activeId = transitionId ?? this.selected;
    const reverseHold = kind === 'returning' && this.transitionStart === undefined;
    if (transitioning && this.transitionStart === undefined && !reverseHold) this.transitionStart = now;
    const currentTime = (now - (this.transitionStart ?? now)) * 1000;

    let transitionDetail = 0, overrideLift: number | undefined, print = 1, busy = false;
    if (transitioning && !reduced) {
      if (kind === 'printing') {
        print = clampProgress(currentTime / ARCHIVE_MOTION.printMs);
        busy = print < 1;
      } else if (kind === 'opening') {
        transitionDetail = projectEase((currentTime - 90) / (ARCHIVE_MOTION.openMs - 90));
        overrideLift = THREE.MathUtils.lerp(selectedLift, INSPECTION_LIFT, projectEase(currentTime / 285));
        busy = currentTime < ARCHIVE_MOTION.openMs;
      } else if (kind === 'returning') {
        transitionDetail = reverseHold ? 1 : 1 - projectEase(currentTime / 390);
        overrideLift = reverseHold ? INSPECTION_LIFT : INSPECTION_LIFT * (1 - projectEase((currentTime - 130) / (ARCHIVE_MOTION.returnMs - 130)));
        busy = !reverseHold && currentTime < ARCHIVE_MOTION.returnMs;
      }
    } else if (transitioning && kind === 'returning') {
      overrideLift = 0;
    }

    const selectedIndex = this.cards.findIndex(card => card.id === activeId);
    const selectedCell = PROJECT_CELLS[selectedIndex];
    if (this.pendingSelectionPulse && selectedCell && !reduced) {
      this.pulses.push({ row: selectedCell.row, lane: selectedCell.lane, time: now });
      if (this.pulses.length > 6) this.pulses.shift();
      this.pendingSelectionPulse = false;
    }

    /* Advance entrance sweep wave & expire completed radial ripple pulses */
    if (reduced) {
      this.entranceBlend = 0;
      this.pulses.length = 0;
    } else if (this.entranceBlend > 0.002) {
      this.entranceScan += dt * 1.45;
      if (this.entranceScan > 25.4) this.entranceBlend *= Math.exp(-dt * 2.8);
      if (this.entranceBlend > 0.004) busy = true;
      else this.entranceBlend = 0;
    }
    this.pulses = this.pulses.filter(p => now - p.time < 3.2);
    if (this.pulses.length > 0) busy = true;

    const firstFrame = this.completedFrames === 0;
    const rate = reduced ? 35 : 5.4;
    const goalFocusX = selectedCell ? (selectedCell.lane - 2) * COLUMN_SPACING : 0;
    const goalFocusZ = selectedCell ? (selectedCell.row - 12) * ROW_SPACING : 0;
    const goalShoulder = selectedCell ? selectedCell.row : 12;
    const goalLane = selectedCell ? selectedCell.lane : 2;
    const goalInspect = this.inspecting && !transitioning && Boolean(selectedCell) ? 1 : 0;

    if (firstFrame || reverseHold) {
      this.focusX.value = goalFocusX; this.focusX.velocity = 0;
      this.focusZ.value = goalFocusZ; this.focusZ.velocity = 0;
      this.shoulder.value = goalShoulder; this.shoulder.velocity = 0;
      this.laneFocus.value = goalLane; this.laneFocus.velocity = 0;
      this.inspectBlend.value = goalInspect; this.inspectBlend.velocity = 0;
    } else {
      damp(this.focusX, goalFocusX, rate, dt);
      damp(this.focusZ, goalFocusZ, rate, dt);
      damp(this.shoulder, goalShoulder, reduced ? 35 : 5.0, dt);
      damp(this.laneFocus, goalLane, reduced ? 35 : 4.2, dt);
      damp(this.inspectBlend, goalInspect, reduced ? 35 : 5.8, dt);
      if (
        Math.abs(this.focusX.value - goalFocusX) > 0.003 ||
        Math.abs(this.focusZ.value - goalFocusZ) > 0.003 ||
        Math.abs(this.shoulder.value - goalShoulder) > 0.01 ||
        Math.abs(this.inspectBlend.value - goalInspect) > 0.003
      ) busy = true;
    }

    /* Smooth drag rotation in inspection mode, aligned cleanly via returnStep on exit */
    const rotBlend = 1 - Math.exp(-dt * (reduced ? 35 : 8.5));
    if (this.inspecting) {
      this.rotationY = THREE.MathUtils.lerp(this.rotationY, this.targetRotationY, rotBlend);
      this.rotationX = THREE.MathUtils.lerp(this.rotationX, this.targetRotationX, rotBlend);
      if (Math.abs(this.rotationY - this.targetRotationY) > 0.002 || Math.abs(this.rotationX - this.targetRotationX) > 0.002) busy = true;
    } else {
      this.rotationY = returnStep(this.rotationY, dt, reduced);
      this.rotationX = returnStep(this.rotationX, dt, reduced);
      if (this.rotationY !== 0 || this.rotationX !== 0) busy = true;
    }

    busy = advance(this.cursorX, reduced ? 0 : this.pointerGoalX, now, reduced ? 0 : 220) || busy;
    busy = advance(this.cursorY, reduced ? 0 : this.pointerGoalY, now, reduced ? 0 : 220) || busy;

    const detail = Math.max(transitionDetail, THREE.MathUtils.clamp(this.inspectBlend.value, 0, 1));
    const waveField = (row: number, lane: number) => {
      let h = 0.76 * settlingWave(row - this.shoulder.value, 26.56) * columnStrength(lane, this.laneFocus.value);
      if (!reduced) {
        if (this.entranceBlend > 0.001) {
          h += archiveWave(row, lane, this.entranceScan) * this.entranceBlend * 0.85;
        }
        h += idleWave(row, lane, now) * (1 - detail * 0.75);
        if (this.pulses.length) {
          let ripple = 0;
          for (const pulse of this.pulses) {
            const dist = Math.hypot(row - pulse.row, (lane - pulse.lane) * 2.2);
            ripple += baselineSelectionWave(dist, now - pulse.time);
          }
          h += THREE.MathUtils.clamp(ripple, -0.75, 0.75) * (1 - detail * 0.85);
        }
      }
      return h;
    };

    model.visible = false;
    this.activeId = undefined;
    this.lift = 0;
    this.detail = detail;
    this.heroAccentStrength = 0;
    appearance.setDetail(detail);

    for (const [index, cell] of cells.entries()) {
      const p = positions[index];
      const card = this.byCell.get(cellKey(cell));
      const selected = card?.id === activeId && Boolean(card);
      const hover = card?.id === this.hovered && Boolean(card);
      const standing = selected && this.settledReturn !== card?.id;
      const goalLift = standing
        ? (this.inspecting ? INSPECTION_LIFT : selectedLift)
        : hover ? hoverLift : 0;
      const emphasis = Number(selected || hover);
      const pose = card ? this.getPose(card, firstFrame ? (this.entranceBlend > 0.2 ? 0 : goalLift) : 0, firstFrame ? emphasis : 0) : undefined;
      if (pose) {
        if (reduced || (selected && overrideLift !== undefined)) {
          pose.lift.value = overrideLift ?? goalLift;
          pose.lift.velocity = 0;
        } else {
          /* Delay initial extraction slightly until the intro wave reaches the center */
          const effectiveGoal = this.entranceBlend > 0.55 && this.entranceScan < 23.6 ? 0.25 : goalLift;
          damp(pose.lift, effectiveGoal, standing ? 5.6 : 6.8, dt);
          if (Math.abs(pose.lift.value - effectiveGoal) > 0.004 || Math.abs(pose.lift.velocity) > 0.01) busy = true;
        }
        busy = advance(pose.emphasis, emphasis, now, reduced ? 0 : ARCHIVE_MOTION.hoverMs) || busy;
        const pending = Boolean(card?.pendingApprovalCount && card.pendingApprovalCount > 0);
        busy = advance(pose.alert, Number(pending), now, reduced ? 0 : ARCHIVE_MOTION.hoverMs) || busy;
        busy = advance(pose.running, Number(Boolean(card?.running) && !pending), now, reduced ? 0 : ARCHIVE_MOTION.hoverMs) || busy;
      }

      const lift = selected && overrideLift !== undefined ? overrideLift : Math.max(0, pose?.lift.value ?? 0);
      const extracted = selected && lift > .18;
      const fieldY = waveField(cell.row, cell.lane);
      const tilt = (waveField(cell.row + .5, cell.lane) - waveField(cell.row - .5, cell.lane)) * .034 * (1 - smooth(lift / selectedLift));
      this.dummy.position.set(p.x, p.y + fieldY + (card ? occupiedLift : 0) + lift, p.z);
      this.dummy.rotation.set(
        extracted ? tilt + this.rotationX : tilt,
        extracted ? this.rotationY : 0,
        0,
      );
      this.dummy.scale.setScalar(extracted ? 0 : 1);
      this.dummy.updateMatrix();
      for (const inst of instances) inst.setMatrixAt(index, this.dummy.matrix);
      if (extracted) {
        model.visible = true;
        model.position.copy(this.dummy.position);
        model.rotation.copy(this.dummy.rotation);
        appearance.setQuality(smooth(lift / selectedLift));
        this.activeId = card?.id;
      }
      if (selected) this.lift = lift;
      if (card) {
        this.labels?.attach(card.id, this.dummy.position, this.dummy.rotation,
          card.id === transitionId && kind === 'printing' ? print : 1);
      }
      if (this.guide) {
        this.dummy.scale.setScalar(pose ? 1 : 0);
        this.dummy.updateMatrix();
        this.guide.setMatrixAt(index, this.dummy.matrix);
        if (pose) {
          const activity = Math.max(pose.running.value, pose.alert.value);
          const hoveredOnly = hover && !selected && !pose.alert.value;
          const limeAmount = hoveredOnly ? 1 : pose.running.value;
          this.color.copy(this.amber).lerp(this.teal, limeAmount).lerp(this.signal, pose.alert.value);
          this.color.multiplyScalar(THREE.MathUtils.lerp(.42, 1.0, Math.max(pose.emphasis.value, activity)));
          if (extracted) {
            this.heroAccent.copy(this.color);
            const breathe = reduced ? 1 : .86 + .14 * Math.sin(now * 1.9);
            this.heroAccentStrength = THREE.MathUtils.lerp(.08, .38, smooth(lift / selectedLift)) * breathe;
          }
        } else {
          this.color.setRGB(0, 0, 0);
        }
        this.guide.setColorAt(index, this.color);
      }
    }
    for (const instance of instances) instance.instanceMatrix.needsUpdate = true;
    if (this.guide) {
      this.guide.instanceMatrix.needsUpdate = true;
      this.guide.instanceColor!.needsUpdate = true;
    }

    /* Camera sweeps gently from side-orbit during entrance wave, and smoothly pushes in for detail/inspection */
    const aim = defaultAim.clone().add(new THREE.Vector3(this.focusX.value, 0, this.focusZ.value));
    this.heroLightTarget.copy(model.visible ? model.position : aim);
    if (model.visible) this.heroLightTarget.y += 1.9;
    this.parts.aimHeroLight?.(this.heroLightTarget, this.cursorX.value, this.cursorY.value, reduced ? 0 : now, this.heroAccent, this.heroAccentStrength);

    const introOrbit = reduced ? 0 : this.entranceBlend * (1 - smooth((this.entranceScan - 22.4) / 2.2));
    const dynamicYaw = archiveYaw + THREE.MathUtils.degToRad(16 * introOrbit) - this.cursorX.value * 0.045 * (1 - detail);
    const dynamicElev = archiveElevation + THREE.MathUtils.degToRad(6 * introOrbit) + this.cursorY.value * 0.025 * (1 - detail);
    const liveOverviewDir = new THREE.Vector3(
      -Math.sin(dynamicYaw) * Math.cos(dynamicElev),
      Math.sin(dynamicElev),
      Math.cos(dynamicYaw) * Math.cos(dynamicElev),
    );
    const direction = liveOverviewDir.lerp(inspectionDirection, detail).normalize();
    const distance = THREE.MathUtils.lerp(29 + 3.5 * introOrbit, 13.8, detail);
    if (model.visible && detail > 0) {
      aim.lerp(this.point.copy(model.position).add(this.inspectionTarget), detail);
    }
    camera.position.copy(aim).addScaledVector(direction, distance);
    camera.lookAt(aim);
    const inset = this.parts.insetFraction();
    const clearAspect = camera.aspect * (1 - inset);
    const overviewSpan = Math.max(6.85, 6.7 / clearAspect);
    const inspectionSpan = Math.max(4.65, 5.4 / clearAspect);
    const span = THREE.MathUtils.lerp(overviewSpan, inspectionSpan, detail);
    camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(span / (2 * distance)));
    camera.setViewOffset(camera.aspect, 1, -.5 * inset * camera.aspect, 0, camera.aspect, 1);
    camera.updateMatrixWorld();
    const fog = scene.fog as THREE.Fog;
    fog.near = distance + THREE.MathUtils.lerp(5.5, 2.0, detail);
    fog.far = distance + THREE.MathUtils.lerp(22, 16, detail);
    scene.updateMatrixWorld();
    this.completedFrames++;
    this.settled = !busy;
    return busy;
  }

  projectViewportBounds(id: string) {
    const cardIndex = this.cards.findIndex(card => card.id === id);
    if (cardIndex < 0 || !this.completedFrames) return;
    const { bounds, camera, cells, instances, model } = this.parts;
    if (bounds.isEmpty() || !instances.length) return;
    if (model.visible && this.activeId === id) {
      this.matrix.copy(model.matrixWorld);
    } else {
      const key = cellKey(PROJECT_CELLS[cardIndex]);
      const cellIndex = cells.findIndex(cell => cellKey(cell) === key);
      if (cellIndex < 0) return;
      instances[0].getMatrixAt(cellIndex, this.matrix);
      this.matrix.premultiply(instances[0].matrixWorld);
    }
    let left = 1, top = 1, right = 0, bottom = 0;
    for (const x of [bounds.min.x, bounds.max.x]) {
      for (const y of [bounds.min.y, bounds.max.y]) {
        for (const z of [bounds.min.z, bounds.max.z]) {
          this.point.set(x, y, z).applyMatrix4(this.matrix).project(camera);
          if (this.point.z < -1 || this.point.z > 1) continue;
          const screenX = (.5 + this.point.x * .5);
          const screenY = (.5 - this.point.y * .5);
          left = Math.min(left, screenX);
          top = Math.min(top, screenY);
          right = Math.max(right, screenX);
          bottom = Math.max(bottom, screenY);
        }
      }
    }
    left = Math.max(0, left);
    top = Math.max(0, top);
    right = Math.min(1, right);
    bottom = Math.min(1, bottom);
    if (right <= left || bottom <= top) return;
    return { x: left, y: top, width: right - left, height: bottom - top };
  }

  pickDetailed(ray: THREE.Ray): { id: string | null; cell: ArchiveCell } | null {
    const { instances, cells, model } = this.parts;
    const instance = instances[0];
    if (!instance) return null;
    if (!instance.geometry.boundingBox) instance.geometry.computeBoundingBox();
    const bounds = instance.geometry.boundingBox!;
    let nearest = Infinity;
    let best: { id: string | null; cell: ArchiveCell } | null = null;
    const test = (matrix: THREE.Matrix4, cell: ArchiveCell, cardId?: string) => {
      this.box.copy(bounds).applyMatrix4(matrix);
      if (!ray.intersectBox(this.box, this.point)) return;
      const distance = ray.origin.distanceToSquared(this.point);
      if (distance < nearest) {
        nearest = distance;
        best = { id: cardId ?? null, cell };
      }
    };
    for (let index = 0; index < cells.length; index++) {
      instance.getMatrixAt(index, this.matrix);
      if (!this.matrix.elements[0] && !this.matrix.elements[1] && !this.matrix.elements[2]) continue;
      this.matrix.premultiply(instance.matrixWorld);
      test(this.matrix, cells[index], this.byCell.get(cellKey(cells[index]))?.id);
    }
    if (model.visible && this.activeId) {
      const idx = this.cards.findIndex(c => c.id === this.activeId);
      const cell = PROJECT_CELLS[idx] ?? { row: 12, lane: 2 };
      test(model.matrixWorld, cell, this.activeId);
    }
    return best;
  }

  pick(ray: THREE.Ray) {
    return this.pickDetailed(ray)?.id ?? null;
  }
}
