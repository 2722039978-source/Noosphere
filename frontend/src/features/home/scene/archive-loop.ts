import * as THREE from 'three';
import { ARCHIVE_CASSETTES, cellKey, createWaveCells, LOOP_MOUNTS, mountAddress, PROJECT_CELLS } from './project-archive';
export { ARCHIVE_CASSETTES, cellKey, poolCell } from './project-archive';

export const PROJECT_SLOTS = PROJECT_CELLS.map(cellKey);
export const LOOP_ADDRESSES = Array.from({ length: LOOP_MOUNTS }, (_, i) => mountAddress(i));
export const LAMINA_SCALE = .336;
export const LIFT_DISTANCE = .115;
export const PROJECT_SCALE = .012;
export const LIFT_SCALE = .06;
const DEPTH = .657;

export interface ArchiveCell {
  index: number;
  field: { lane: number; row: number };
  position: THREE.Vector3;
  orientation: THREE.Quaternion;
  thickness: number;
}

/** A three-dimensional lemniscate. The two strands cross at different depths. */
class Ribbon extends THREE.Curve<THREE.Vector3> {
  constructor() { super(); }

  getPoint(t: number, target = new THREE.Vector3()) {
    const a = 2 * Math.PI * t;
    const c = Math.cos(a);
    const d = 1 + .55 * c * c;
    return target.set(5.45 * Math.sin(a) / d, 2.53 * Math.sin(2 * a) / d, 1.36 * c * (.28 + .72 * c * c));
  }
}

export function createArchiveLoop(): ArchiveCell[] {
  const curve = new Ribbon();
  const grid = createWaveCells();
  curve.arcLengthDivisions = ARCHIVE_CASSETTES * 24;
  const matrix = new THREE.Matrix4();
  const tangent = new THREE.Vector3();
  const x = new THREE.Vector3(), y = new THREE.Vector3(), twist = new THREE.Quaternion();
  const z = new THREE.Vector3(0, 0, 1);
  const cells = Array.from({ length: ARCHIVE_CASSETTES }, (_, index) => {
    // Interpolate unused addresses between evenly spaced physical mounts.
    // Rounding the phase itself produces a very visible 3 / 3 / 4 cadence.
    const k = Math.floor((index + .5) * LOOP_MOUNTS / ARCHIVE_CASSETTES);
    const a = mountAddress(k), b = mountAddress(k + 1);
    const u = (k + (index - a) / (b - a)) / LOOP_MOUNTS;
    const phase = 2 * Math.PI * u;
    const arc = u - .0155 * Math.sin(2 * phase);
    const position = curve.getPointAt(arc);
    curve.getTangentAt(arc, tangent);
    // Tip the leaves like a fanned deck so both the leading edge and the
    // broad face stay visible at the two crossings.
    tangent.z = .46 + tangent.z * .29 + .03 * Math.cos(phase * 2);
    tangent.normalize();
    // A binormal from the optical axis stays continuous through the inflections;
    // a Frenet frame would flip the card by 180 degrees at the crossing.
    y.crossVectors(z, tangent).normalize();
    x.crossVectors(y, tangent).normalize();
    const orientation = new THREE.Quaternion().setFromRotationMatrix(matrix.makeBasis(x, y, tangent));
    orientation.multiply(twist.setFromAxisAngle(z, phase + 1.53 + .17 * Math.sin(phase * 2)));
    return { index, field: grid[index], position, orientation, thickness: 1.18 };
  });

  // Fit the two facing surfaces around their common separating plane.
  // The inner edges of a bend have less room, especially during selection.
  const plane = new THREE.Vector3(), direction = new THREE.Vector3();
  const support = (cell: ArchiveCell) => {
    const slot = PROJECT_SLOTS.includes(cell.index);
    const scale = LAMINA_SCALE * (slot ? 1 + PROJECT_SCALE + LIFT_SCALE : 1);
    const dx = Math.abs(x.set(1, 0, 0).applyQuaternion(cell.orientation).dot(plane));
    const dy = Math.abs(y.set(0, 1, 0).applyQuaternion(cell.orientation).dot(plane));
    return scale * (2.5 * dx + 1.85 * dy) + (slot ? LIFT_DISTANCE * dx : 0);
  };
  for (const a of cells) {
    const b = cells[(a.index + 1) % cells.length];
    plane.copy(z).applyQuaternion(a.orientation).add(direction.copy(z).applyQuaternion(b.orientation)).normalize();
    const space = direction.subVectors(b.position, a.position).dot(plane) - support(a) - support(b);
    const thickness = Math.max(.01, (space - .007) / (DEPTH * LAMINA_SCALE));
    a.thickness = Math.min(thickness, a.thickness);
    b.thickness = Math.min(thickness, b.thickness);
  }
  return cells;
}
