// Dynamic archive wave, selection ripple, spring physics and inspection kinematics
// restored from the original Rhine Lab 3D reference motion library.

export const smooth = (t: number) => {
  t = Math.max(0, Math.min(1, t));
  return t * t * t * (10 + t * (-15 + 6 * t));
};

const bell = (x: number, width: number) => Math.exp(-0.5 * (x / width) ** 2);

/** Sweeping sculptural wave that travels forward and back across all archive rows on entrance. */
export function archiveWave(row: number, lane: number, time: number) {
  const t = time - 22;
  if (t < 0 || t > 4.6) return 0;
  const phase = row + (lane - 2) * 0.65;
  const enter = smooth(t / 0.32);
  const first = 3 + t * 19;
  const returning = 32 - (t - 2.3) * 24;
  const packet = (distance: number) =>
    2.5 * bell(distance, 3.8) - 0.58 * bell(distance - 6, 3.5);
  return (
    enter *
    (packet(phase - first) * (1 - smooth((t - 2.15) / 0.65)) +
      packet(phase - returning) *
        smooth((t - 2.17) / 0.32) *
        (1 - smooth((t - 3.5) / 0.85)))
  );
}

/** Curved twin shoulders around the focused row that settle with subtle damped ringing. */
export function settlingWave(distance: number, time: number) {
  const age = time - 25.05 - Math.abs(distance) * 0.065;
  const envelope = Math.max(
    -0.42,
    2.15 - 0.17 * (Math.sqrt(distance * distance + 1) - 1),
  );
  const rise = smooth(age / 0.62);
  const ring = age > 0 ? Math.sin(age * 5.1) * Math.exp(-age * 1.3) : 0;
  return envelope * (rise + 0.18 * ring * smooth(age / 0.16));
}

/** Signed radial ripple wave emitted whenever a cassette is selected or clicked. */
export function baselineSelectionWave(distance: number, age: number) {
  if (age < 0 || age > 3.2) return 0;
  return (
    0.85 *
    smooth(age / 0.18) *
    Math.exp(-age * 1.15) *
    Math.cos((distance - age * 8.2) * 0.58) *
    bell(distance - age * 8.2, 3.4)
  );
}

export function columnStrength(lane: number, focus: number, progress = 1) {
  const selected = 0.25 + 0.75 * bell(lane - focus, 0.55);
  return 1 + (selected - 1) * smooth(progress);
}

/** Living continuous phase-shifted ocean drift across the cassette array. */
export function idleWave(row: number, lane: number, time: number) {
  return (
    0.115 * Math.sin((time * Math.PI * 2) / 7.2 + row * 0.32 - lane * 0.48) +
    0.042 * Math.sin((time * Math.PI * 2) / 11.5 - row * 0.18 + lane * 0.34)
  );
}

/** Backward-compatible static height profile helper. */
export function archiveHeight(row: number, lane: number) {
  return 0.76 * settlingWave(row - 12, 26.56) * columnStrength(lane, 2);
}

export const INSPECTION_LIFT = 3.55;
export const ALIGNMENT_EPSILON = 0.001;

export function returnStep(angle: number, dt: number, reduced = false) {
  const next = angle * Math.exp(-dt * (reduced ? 35 : 7.5));
  return Math.abs(next) <= ALIGNMENT_EPSILON ? 0 : next;
}

export interface Spring {
  value: number;
  velocity: number;
}

export function spring(value: number): Spring {
  return { value, velocity: 0 };
}

export function damp(s: Spring, target: number, rate: number, dt: number) {
  const delta = s.value - target;
  const impulse = s.velocity + rate * delta;
  const decay = Math.exp(-rate * dt);
  s.value = target + (delta + impulse * dt) * decay;
  s.velocity = (s.velocity - rate * impulse * dt) * decay;
}
