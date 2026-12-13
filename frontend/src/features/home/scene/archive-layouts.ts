import * as THREE from 'three';
import { LAMINA_SCALE, LIFT_SCALE, PROJECT_SCALE, type ArchiveCell } from './archive-loop';
import { archiveWave, columnStrength, damp, idleWave, settlingWave, smooth, spring } from './motion';
import { type ArchiveLayout } from './project-archive';

const { lerp, clamp } = THREE.MathUtils;
const presentation = new THREE.Quaternion().setFromEuler(new THREE.Euler(.108, .605, .142, 'YXZ'));
const waveCamera = new THREE.Quaternion().setFromEuler(new THREE.Euler(.39, .84, 0, 'XYZ'));
const columnSpacing = 5.28;
const rowSpacing = .94;
const waveScale = 1.095;

/** Both rigs are expressed in the camera's frame. Their transforms can be
 * interpolated without a second renderer, camera cut or duplicated model. */
export class ArchiveLayouts {
  private row = spring(12);
  private lane = spring(2);
  private target: ArchiveLayout = 'wave';
  private ringPose = new THREE.Object3D();
  private tilt = new THREE.Quaternion();
  private x = new THREE.Vector3(1, 0, 0);
  private direction = new THREE.Vector3();
  private normal = new THREE.Vector3();
  progress = 0;

  setLayout(next: ArchiveLayout) { this.target = next; }

  update(focus: ArchiveCell, immediate: boolean, dt: number) {
    const goal = this.target === 'wave' ? 0 : 1;
    // Timed, reversible travel. Repeated clicks continue from the in-flight
    // position instead of starting extra animation callbacks.
    this.progress = immediate ? goal : clamp(this.progress + (goal ? 1 : -1) * dt / .78, 0, 1);
    let busy = this.progress !== goal;
    for (const key of ['row', 'lane'] as const) {
      const value = focus.field[key];
      const state = this[key];
      if (!immediate) damp(state, value, 12, dt);
      if (immediate || Math.abs(state.value - value) < .0005 && Math.abs(state.velocity) < .003) {
        state.value = value;
        state.velocity = 0;
      } else busy = true;
    }
    return busy;
  }

  field(pose: THREE.Object3D, cell: ArchiveCell, time: number, intro: number, lift: number,
    occupied: boolean, ripple: number, reduced: boolean) {
    const { row, lane } = cell.field;
    const along = row - this.row.value;
    const across = lane - this.lane.value;
    const column = columnStrength(lane, this.lane.value);
    const shoulder = .76 * settlingWave(along, 26.56) * column;
    const scan = 22 + (1 - intro) * 4.6;
    const rise = intro > 0 ? archiveWave(row, lane, scan) * .38 : 0;
    const drift = reduced ? 0 : idleWave(row, lane, time);
    const height = shoulder + rise + drift + ripple * .52 + (occupied ? .19 : 0) + lift * 2.50;
    const slope = settlingWave(along + .5, 26.56) - settlingWave(along - .5, 26.56);
    this.tilt.setFromAxisAngle(this.x, slope * column * .034 * (1 - lift));
    pose.position.set(across * columnSpacing, height - 3.57, along * rowSpacing)
      .multiplyScalar(waveScale).applyQuaternion(waveCamera);
    pose.quaternion.multiplyQuaternions(waveCamera, this.tilt);
    pose.scale.setScalar(waveScale);
  }

  ring(pose: THREE.Object3D, cell: ArchiveCell, time: number, intro: number, lift: number,
    occupied: boolean, ripple: number, reduced: boolean) {
    // Two opposed lift springs share the same travel envelope. Keeping
    // initial travel shallow lets the previous case clear the next slot.
    lift *= lift;
    const wave = Math.sin(cell.index * .15708 + time * .75) * (reduced ? 0 : .035);
    const progress = (1 - intro - .35 * (.5 + cell.position.x / 10.9)) / .65;
    const rise = intro > 0 ? Math.sin(Math.PI * smooth(progress)) * .165 : 0;
    pose.position.copy(cell.position);
    pose.quaternion.copy(cell.orientation);
    // Withdraw in the plane of the occupied slot. Turning the cartridge too
    // soon drives its outside corners through the two neighbouring spines.
    const reveal = smooth((lift - .55) / .45);
    if (lift > 0) {
      const normal = this.normal.set(0, 0, 1).applyQuaternion(cell.orientation);
      this.direction.set(0, 0, 1).addScaledVector(normal, -normal.z);
      const distance = Math.max(3.04, 3.96 - cell.position.z);
      const travel = lift * (1.25 - .25 * lift) * distance;
      pose.position.addScaledVector(this.direction, travel / this.direction.z);
      pose.position.x = lerp(pose.position.x, cell.position.x * .614, reveal);
      pose.position.y = lerp(pose.position.y, cell.position.y * .614, reveal);
      pose.quaternion.slerp(presentation, reveal);
    }
    pose.position.y += wave + ripple * .12 + rise;
    const resting = LAMINA_SCALE * (1 + lift * LIFT_SCALE + (occupied ? PROJECT_SCALE : 0) + ripple * .024);
    pose.scale.setScalar(lerp(resting, .555, reveal));
  }

  // The project in the reader stays in full view while the other cases
  // retract in row order, then fan open along the continuous outer curve.
  arrange(pose: THREE.Object3D, cell: ArchiveCell, time: number, intro: number, lift: number,
    occupied: boolean, selected: boolean, ripple: number, reduced: boolean, closed: number) {
    const p = this.progress;
    if (p < .5 || selected && p < 1) {
      this.field(pose, cell, time, intro, lift, occupied, ripple, reduced);
    }
    if ((p >= .5 && !selected) || p === 1) {
      this.ring(pose, cell, time, intro, lift, occupied, ripple, reduced);
    }
    if (selected) {
      if (p > 0 && p < 1) {
        const blend = smooth(p);
        const other = this.ringPose;
        this.ring(other, cell, time, 0, lift, occupied, ripple, reduced);
        pose.position.lerp(other.position, blend);
        pose.position.z += Math.sin(blend * Math.PI) * 1.12;
        pose.scale.lerp(other.scale, blend);
        pose.quaternion.slerp(other.quaternion, blend);
      }
      return true;
    }
    if (p < .5) {
      const phase = clamp(.5 + (cell.field.row - this.row.value) * .042 + (cell.field.lane - 2) * .1, 0, 1);
      const retract = Math.max(closed, smooth((p - phase * .13) / .37));
      if (retract > .999) return false;
      // The wave slips below the frame as a connected bank. Keep its
      // physical pitch instead of shrinking each case down to a point.
      this.direction.set(0, -14 * retract, -2 * retract).applyQuaternion(waveCamera);
      pose.position.add(this.direction);
    } else {
      // Keep the bend radius proportional to the case width while the
      // two arms unfold from behind the instrument at the crossing.
      const open = Math.min(1 - closed, smooth((p - .5) * 2));
      if (open < .001) return false;
      pose.position.multiplyScalar(open);
      pose.position.z -= (1 - open) * 2.1;
      pose.scale.multiplyScalar(open);
    }
    return true;
  }
}
