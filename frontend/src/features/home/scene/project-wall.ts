import * as THREE from 'three';
import { ARCHIVE_CASSETTES, createArchiveLoop, LOOP_ADDRESSES, PROJECT_SLOTS, type ArchiveCell } from './archive-loop';
import { ArchiveLayouts } from './archive-layouts';
import type { ArchiveRack } from './archive-rack';
import { contactShadow } from './contact-shadow';
import { baselineSelectionWave, damp, motionStep, smooth, spring, type Spring } from './motion';
import { ARCHIVE_MOTION, clampProgress, type ArchiveLayout, type ProjectArchiveCard, type ProjectArchiveTransition } from './project-archive';
import { ProjectLabel } from './project-labels';
import { indexColors, type ProjectLook } from './project-look';

type SceneParts = {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  model: THREE.Group;
  rack: ArchiveRack;
  pipe: THREE.MeshPhysicalMaterial;
  latch: THREE.MeshPhysicalMaterial;
  labelBounds: THREE.Box3;
  bounds: THREE.Box3;
  anisotropy: number;
  aimHeroLight: (target: THREE.Vector3, cursorX: number, cursorY: number, time: number, accent: THREE.Color, strength: number) => void;
  insetFraction: () => number;
};

const { lerp, clamp } = THREE.MathUtils;
const ivory = new THREE.Color('#c5b299');
const standby = new THREE.Color('#ae9070');
const colors = indexColors.map(color => new THREE.Color(color));

/** Keep one continuous pose from the selected leaf through to the optical instrument. */
export class ProjectWall {
  private cells = createArchiveLoop();
  private mounts = LOOP_ADDRESSES.map(index => this.cells[index]);
  private layouts = new ArchiveLayouts();
  private frustum = new THREE.Frustum();
  private crop = new THREE.Matrix4();
  private sphere = new THREE.Sphere();
  private cards: readonly ProjectArchiveCard[] = [];
  private slots = new Map<number, ProjectArchiveCard>();
  private lifts = new Map<string, Spring>();
  private label: ProjectLabel;
  private transition: ProjectArchiveTransition = { kind: 'idle' };
  private selected: string | null = null;
  private hovered: string | null = null;
  private inspecting = false;
  private activeId?: string;
  private lastTime?: number;
  private studioTime = 0;
  private entrance?: number;
  private pulses: { index: number; time: number }[] = [];

  private inspectBlend = spring(0);
  private zoom = spring(1);
  private magnification = 1;
  private yaw = spring(0);
  private pitch = spring(0);
  private targetYaw = 0;
  private targetPitch = 0;
  private pan = new THREE.Vector2();
  private pointer = new THREE.Vector2();
  private cursor = new THREE.Vector2();

  private shadow = contactShadow();
  private amber = new THREE.Color();
  private teal = new THREE.Color();
  private signal = new THREE.Color();
  private light = new THREE.Color();
  private color = new THREE.Color();
  private pose = new THREE.Object3D();
  private euler = new THREE.Euler();
  private rig = new THREE.Quaternion();
  private facing = new THREE.Quaternion();
  private matrix = new THREE.Matrix4();
  private localRay = new THREE.Ray();
  private point = new THREE.Vector3();
  private target = new THREE.Vector3();

  lift = 0;
  detail = 0;
  settled = true;
  completedFrames = 0;

  constructor(private parts: SceneParts, look: ProjectLook) {
    this.label = new ProjectLabel(parts.model, parts.anisotropy, parts.labelBounds);
    parts.scene.add(this.shadow);
    this.applyLook(look);
  }

  applyLook(look: ProjectLook) {
    this.amber.set(look.amber);
    this.teal.set(look.teal);
    this.signal.set(look.signal);
  }

  updateFont() {
    this.label.refreshFont();
    this.parts.rack.labelProjects(this.cards);
  }

  setCards(cards: readonly ProjectArchiveCard[]) {
    this.cards = cards;
    this.parts.rack.labelProjects(cards);
    this.slots.clear();
    cards.forEach((card, index) => this.slots.set(PROJECT_SLOTS[index], card));
    for (const id of this.lifts.keys()) {
      if (!cards.some(card => card.id === id)) this.lifts.delete(id);
    }
  }

  setLayout(layout: ArchiveLayout) { this.layouts.setLayout(layout); }
  get layoutProgress() { return this.layouts.progress; }

  triggerEntrance() { this.entrance = undefined; }

  emitPulseAt(cell: ArchiveCell) {
    this.pulses.push({ index: cell.index, time: performance.now() / 1000 });
    if (this.pulses.length > 4) this.pulses.shift();
  }

  select(id: string | null) {
    if (id === this.selected) return;
    this.selected = id;
    this.resetView();
    const index = this.cards.findIndex(card => card.id === id);
    if (index >= 0 && this.completedFrames) this.emitPulseAt(this.cells[PROJECT_SLOTS[index]]);
  }
  hover(id: string | null) { this.hovered = id; }
  setInspecting(value: boolean) {
    if (this.inspecting === value) return;
    this.inspecting = value;
    this.resetView();
  }
  isInspecting() { return this.inspecting; }
  resetView() {
    // Reset over the short arc even after several complete turns.
    this.yaw.value = THREE.MathUtils.euclideanModulo(this.yaw.value + Math.PI, 2 * Math.PI) - Math.PI;
    this.targetPitch = this.targetYaw = 0;
    this.pan.set(0, 0);
    this.magnification = 1;
  }
  setZoom(value: number) {
    this.magnification = value;
    const limit = (value - 1) * .5;
    this.pan.clampScalar(-limit, limit);
  }

  dragBy(dx: number, dy: number, pan: boolean) {
    if (pan && this.magnification > 1 && this.inspecting) {
      const limit = (this.magnification - 1) * .5;
      this.pan.set(clamp(this.pan.x + dx, -limit, limit), clamp(this.pan.y - dy, -limit, limit));
      return;
    }
    this.targetYaw = this.inspecting ? this.targetYaw + dx * 4.95 : clamp(this.targetYaw + dx * 3.8, -.75, .75);
    const pitchLimit = this.inspecting ? 1.41 : .74;
    this.targetPitch = clamp(this.targetPitch + dy * 3.1, -pitchLimit, pitchLimit);
  }
  releaseOrbit() {
    if (!this.inspecting) this.resetView();
  }

  setPointer(x: number, y: number) {
    this.pointer.set(clamp(x, -1, 1), clamp(y, -1, 1));
  }

  setTransition(transition: ProjectArchiveTransition) {
    this.transition = transition;
    if (transition.kind !== 'idle') this.resetView();
  }

  private motion(now: number, reduced: boolean) {
    const { kind, startedAt } = this.transition;
    const elapsed = (now - (startedAt ?? now)) * 1000;
    const dt = motionStep(this.lastTime, now, this.settled);
    this.lastTime = now;
    if (!reduced) this.studioTime += Math.min(dt, .064);
    this.entrance ??= now;
    const intro = reduced || kind !== 'idle' ? 0 : 1 - clampProgress((now - this.entrance) / .94);
    let busy = intro > 0;
    const ease = (state: Spring, goal: number, rate: number) => {
      if (!reduced && this.completedFrames) damp(state, goal, rate, dt);
      if (reduced || !this.completedFrames || Math.abs(state.value - goal) < .0005 && Math.abs(state.velocity) < .003) {
        state.value = goal;
        state.velocity = 0;
      } else busy = true;
      return state.value;
    };

    this.cursor.lerp(this.pointer, reduced ? 1 : 1 - Math.exp(-dt * 11));
    if (this.cursor.distanceToSquared(this.pointer) > .00001) busy = true;
    if (reduced) this.pulses.length = 0;
    while (this.pulses.length && now - this.pulses[0].time > 1.4) this.pulses.shift();
    const transitioning = kind !== 'idle';
    const active = (transitioning ? this.transition.id : undefined) ?? this.selected;
    // Opening the already inspected card should never briefly fold it back.
    const inspecting = this.inspecting && (!transitioning || kind === 'opening');
    let detail = ease(this.inspectBlend, inspecting ? 1 : 0, 12);
    let print = 1;
    if (!reduced) {
      if (kind === 'opening') {
        // Travel is eased once in the pose calculation. A second ease here
        // squeezes most of the movement into the very first few frames.
        detail = Math.max(detail, clampProgress(elapsed / ARCHIVE_MOTION.openMs));
        busy ||= elapsed < ARCHIVE_MOTION.openMs;
      } else if (kind === 'returning') {
        // Let the poster dissolve before seating the project in its slot.
        detail = 1 - clampProgress((elapsed - 70) / (ARCHIVE_MOTION.returnMs - 70));
        busy ||= startedAt !== undefined && elapsed < ARCHIVE_MOTION.returnMs;
      } else if (kind === 'printing') {
        print = clampProgress(elapsed / ARCHIVE_MOTION.printMs);
        busy ||= print < 1;
      }
    }
    const pitch = ease(this.pitch, this.targetPitch, 16);
    const yaw = ease(this.yaw, this.targetYaw, 16);
    const zoom = ease(this.zoom, this.inspecting ? this.magnification : 1, 14);
    for (const card of this.cards) {
      const goal = card.id === active ? 1 : card.id === this.hovered ? .116 : 0;
      let lift = this.lifts.get(card.id);
      if (!lift) {
        lift = spring(goal);
        this.lifts.set(card.id, lift);
      }
      ease(lift, goal, 17);
    }
    const selectedIndex = Math.max(this.cards.findIndex(card => card.id === active), 0);
    const focus = this.cells[PROJECT_SLOTS[selectedIndex]];
    if (this.layouts.update(focus, reduced || !this.completedFrames, dt)) busy = true;
    this.settled = !busy && !this.pulses.length;
    this.detail = detail;
    return { detail, print, pitch, yaw, zoom, active, intro };
  }

  update(now: number, reduced: boolean) {
    const { scene, camera, rack, pipe, latch, model } = this.parts;
    const { detail, print, pitch, yaw, zoom, active, intro } = this.motion(now, reduced);
    const inset = this.parts.insetFraction();
    const clearAspect = camera.aspect * (1 - inset);
    const span = Math.max(10.15, 14.05 / clearAspect);
    const distance = 25;
    camera.position.set(0, 0, distance);
    camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(span / (2 * distance)));
    camera.setViewOffset(camera.aspect, 1, -.5 * inset * camera.aspect, 0, camera.aspect, 1);
    camera.updateMatrixWorld();

    // Work in the visible aperture. The left part of the canvas lies behind
    // the project list and must not cost another column of glass and shadows.
    this.crop.set(1 / (1 - inset), 0, 0, -inset / (1 - inset), 0, 1, 0, 0,
      0, 0, 1, 0, 0, 0, 0, 1);
    this.matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.matrix.premultiply(this.crop));
    const mix = smooth(this.layoutProgress);
    const time = reduced ? 0 : this.studioTime;
    const cx = reduced ? 0 : this.cursor.x, cy = reduced ? 0 : this.cursor.y;
    const drift = Math.sin(time * .66) * .044;
    const arc = Math.sin(Math.PI * intro);
    this.rig.setFromEuler(this.euler.set(.065 * mix + cy * .077 + pitch + arc * .062,
      -.09 * mix + cx * .124 + yaw - arc * .081 + drift, -.024 * mix + drift * .31, 'YXZ'));
    this.facing.setFromEuler(this.euler.set(.067 + pitch + cy * .045, .432 + yaw + cx * .065, .097, 'YXZ'));
    const zoomScale = Math.min(span * .1545, span * clearAspect * .149);
    const closed = smooth((detail - .045) / .77);

    this.lift = 0;
    this.activeId = undefined;
    model.visible = false;
    rack.begin();
    const pose = this.pose;
    this.light.copy(this.amber);

    for (const cell of this.layoutProgress < .5 ? this.cells : this.mounts) {
      const { index } = cell;
      const card = this.slots.get(index);
      // A first-run specimen can be inspected without creating a project,
      // a click target or a thumbnail in the user's archive.
      const specimen = !this.cards.length && index === PROJECT_SLOTS[0];
      const selected = specimen || (!!card && card.id === active);
      if (closed >= 1 && !selected) continue;
      const lift = card ? this.lifts.get(card.id)!.value : specimen ? 1 : 0;
      let ripple = 0;
      for (const pulse of this.pulses) {
        const gap = Math.abs(index - pulse.index);
        const center = this.cells[pulse.index].field;
        const grid = Math.hypot(cell.field.row - center.row, (cell.field.lane - center.lane) * 2.2);
        const radius = lerp(grid, Math.min(gap, ARCHIVE_CASSETTES - gap) * .37, mix);
        ripple += baselineSelectionWave(radius, (now - pulse.time) * 2.3);
      }
      if (!this.layouts.arrange(pose, cell, time, intro, lift, !!card || specimen, selected,
          clamp(ripple, -.78, .78), reduced, closed)) continue;
      pose.position.applyQuaternion(this.rig);
      pose.quaternion.premultiply(this.rig);
      pose.position.y += drift;
      // Leave a guard band for the neighbouring cases that cast into view.
      if (!selected && !card) {
        this.sphere.set(pose.position, 3.72 * pose.scale.x);
        if (!this.frustum.intersectsSphere(this.sphere)) continue;
      }
      const highlight = !!card && card.id === this.hovered && !selected;
      const accent = card?.pendingApprovalCount ? this.signal : card?.running || highlight ? this.teal : this.amber;
      if (selected) {
        this.lift = lift;
        this.light.copy(accent);
        this.activeId = card?.id;
        const expand = smooth(detail);
        // The same assembly stays under the cursor throughout the entire
        // extraction. Neither the case depth nor the surface set is swapped.
        model.visible = true;
        model.position.copy(pose.position).lerp(this.target.set(
          this.pan.x * zoomScale * 4.6, (.092 + this.pan.y * 3.5) * zoomScale, 5), expand);
        model.position.z += 1.32 * Math.sin(expand * Math.PI);
        model.quaternion.copy(pose.quaternion).slerp(this.facing, expand);
        const size = zoomScale * zoom * (distance - 5) / distance;
        model.scale.setScalar(lerp(pose.scale.x, size, expand) * Math.max(.001, print));
        if (card) {
          model.updateMatrix();
          rack.indicate(model.matrix, accent);
        }
        this.label.sync(card, card ? this.cards.indexOf(card) : -1);
        pipe.color.copy(accent);
        pipe.emissive.copy(accent).multiplyScalar(.95);
        latch.color.copy(card?.pendingApprovalCount ? this.signal : this.teal);
        continue;
      }
      pose.updateMatrix();
      const color = card ? colors[((card.ordinal ?? this.cards.indexOf(card) + 1) - 1) % colors.length] : ivory;
      this.color.copy(color);
      if (highlight || card?.running || card?.pendingApprovalCount) this.color.copy(accent);
      if (card) rack.indicate(pose.matrix, accent);
      rack.mount(index, pose.matrix, this.color, card ? accent : standby, card ? this.cards.indexOf(card) : -1);
    }
    rack.commit();

    const shadow = this.shadow;
    const foot = zoomScale * 2.22;
    shadow.position.set(0, -lerp(3.36 + drift * .32, foot, detail), -.85);
    const width = .53 + .47 * Math.abs(Math.cos(yaw + .43));
    shadow.scale.set(lerp(16.4, zoomScale * 7.35 * width, detail), lerp(2.75, 1.37, detail), 1);
    shadow.material.uniforms.detail.value = detail;
    shadow.material.uniforms.side.value = Math.cos(yaw + .43);
    shadow.material.uniforms.accent.value.copy(this.light);
    shadow.visible = zoom < 1.1 && (mix > 0 || detail > 0);
    shadow.material.uniforms.strength.value = Math.max(mix, smooth(detail));
    this.parts.aimHeroLight(this.target.copy(model.position).multiplyScalar(detail), cx, cy, time, this.light, .15);
    scene.updateMatrixWorld();
    this.completedFrames++;
    return !this.settled;
  }

  projectViewportBounds(id: string) {
    const cardIndex = this.cards.findIndex(card => card.id === id);
    if (cardIndex < 0 || !this.completedFrames) return;
    const { bounds, camera, rack, model } = this.parts;
    if (model.visible && this.activeId === id) {
      this.matrix.copy(model.matrixWorld);
    } else {
      if (!rack.getPose(PROJECT_SLOTS[cardIndex], this.matrix)) return;
    }
    let left = 1, top = 1, right = 0, bottom = 0;
    for (const x of [bounds.min.x, bounds.max.x]) {
      for (const y of [bounds.min.y, bounds.max.y]) {
        for (const z of [bounds.min.z, bounds.max.z]) {
          this.point.set(x, y, z).applyMatrix4(this.matrix).project(camera);
          const sx = .5 + this.point.x * .5, sy = .5 - this.point.y * .5;
          left = Math.min(left, sx);
          top = Math.min(top, sy);
          right = Math.max(right, sx);
          bottom = Math.max(bottom, sy);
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

  pickDetailed(ray: THREE.Ray) {
    const { rack, model, bounds } = this.parts;
    if (this.detail > .25) return null;
    let nearest = Infinity;
    let chosen: ArchiveCell | undefined;
    if (model.visible) {
      this.matrix.copy(model.matrixWorld).invert();
      this.localRay.copy(ray).applyMatrix4(this.matrix);
      if (this.localRay.intersectBox(bounds, this.point)) {
        nearest = ray.origin.distanceToSquared(this.point.applyMatrix4(model.matrixWorld));
        const index = Math.max(this.cards.findIndex(card => card.id === this.activeId), 0);
        chosen = this.cells[PROJECT_SLOTS[index]];
      }
    }
    // Test in each plate's own coordinate system. A world AABB would fill
    // the gaps and let the rear strand steal clicks at the crossover.
    for (const cell of this.cells) {
      if (!rack.getPose(cell.index, this.matrix)) continue;
      this.localRay.copy(ray).applyMatrix4(this.matrix.invert());
      if (!this.localRay.intersectBox(bounds, this.point)) continue;
      const distance = ray.origin.distanceToSquared(this.point.applyMatrix4(this.matrix.invert()));
      if (distance < nearest) {
        nearest = distance;
        chosen = cell;
      }
    }
    if (!chosen) return null;
    return { id: this.slots.get(chosen.index)?.id ?? null, cell: chosen };
  }
}
