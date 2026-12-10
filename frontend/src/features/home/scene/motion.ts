export const INSPECTION_LIFT = 4.05;

const smooth = (time: number) => {
  const t = Math.max(0, Math.min(1, time));
  return t * t * t * (10 + t * (-15 + 6 * t));
};

/** Preserve the shape of the settled archive as a static height profile. */
export function archiveHeight(row: number, lane: number) {
  const distance = row - 12;
  const age = 26.56 - 25.05 - Math.abs(distance) * .065;
  const shoulder = Math.max(-.42, 2.15 - .17 * (Math.sqrt(distance * distance + 1) - 1));
  const ring = age > 0 ? Math.sin(age * 5.1) * Math.exp(-age * 1.3) : 0;
  const center = .25 + .75 * Math.exp(-.5 * ((lane - 2) / .55) ** 2);
  return .76 * shoulder * (smooth(age / .62) + .18 * ring * smooth(age / .16)) * center;
}
