import type { ColorRepresentation } from 'three';

type Directional = { color: ColorRepresentation; intensity: number; position: readonly [number, number, number] };

const studio = {
  exposure: .97,
  environment: .74,
  hemisphere: { sky: '#fff9ef', ground: '#b09985', intensity: .42 },
  key: { position: [-6, 10, 6], color: '#fff8eb', intensity: 2.16 } as Directional,
  fill: { position: [8, 3, 5], color: '#e4ecff', intensity: .68 } as Directional,
  rim: { position: [3, 4, -5], color: '#ffeece', intensity: 1.95 } as Directional,
};

// Project identifiers and state indicators are independent. Only the signal
// light goes vermilion for an approval or lime for active work.
export const indexColors = ['#dd6321', '#ff6a0a', '#bbe22a', '#e44926', '#8651cc', '#309a92'];

export function readProjectLook(container: HTMLElement) {
  const css = getComputedStyle(container);
  const color = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  return {
    background: color('--paper', '#f8f4ec'),
    amber: color('--orange', '#ff610a'),
    teal: color('--accent-optics', '#B9E432'),
    signal: color('--accent-signal', '#FF7B68'),
    studio,
  };
}
export type ProjectLook = ReturnType<typeof readProjectLook>;
