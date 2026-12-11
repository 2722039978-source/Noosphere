export interface ProjectArchiveCard {
  id: string;
  name: string;
  path: string;
  threadCount?: number;
  taskCount?: number;
  memoryCount?: number;
  lastOpenedAt?: string;
  pendingApprovalCount?: number;
  running?: boolean;
}

export interface ProjectArchiveTransition {
  kind: 'idle' | 'opening' | 'returning' | 'printing';
  id?: string;
  /** Seconds on the same clock as ArchiveScene.update. */
  startedAt?: number;
}

// Place the first projects around the inspection position in the visible stage.
export const PROJECT_CELLS = [
  { lane: 2, row: 12 }, { lane: 2, row: 14 }, { lane: 2, row: 16 },
  { lane: 1, row: 12 }, { lane: 1, row: 14 }, { lane: 3, row: 14 },
  { lane: 2, row: 10 }, { lane: 1, row: 10 }, { lane: 3, row: 10 },
  { lane: 3, row: 12 }, { lane: 1, row: 16 }, { lane: 3, row: 16 },
] as const;

export const ARCHIVE_VISIBLE_PROJECTS = PROJECT_CELLS.length;
export const ARCHIVE_MOTION = { hoverMs: 120, selectMs: 200, openMs: 360, transferMs: 420, returnMs: 560, printMs: 300 } as const;

export function clampProgress(value: number) {
  return Math.max(0, Math.min(1, value));
}

// Solve the application motion curve cubic-bezier(.2,0,0,1).
export function projectEase(progress: number) {
  const x = clampProgress(progress);
  if (x === 0 || x === 1) return x;
  let lo = 0, hi = 1;
  for (let i = 0; i < 10; i++) {
    const t = (lo + hi) / 2;
    if (0.6 * t * (1 - t) ** 2 + t ** 3 < x) lo = t;
    else hi = t;
  }
  const t = (lo + hi) / 2;
  return t * t * (3 - 2 * t);
}

export function middleElide(value: string, width: number, measure: (text: string) => number) {
  if (measure(value) <= width) return value;
  const characters = Array.from(value);
  let low = 0, high = characters.length;
  const truncate = (keep: number) => {
    const end = Math.ceil(keep * .56);
    const start = keep - end;
    return characters.slice(0, start).join('') + '…' + (end ? characters.slice(-end).join('') : '');
  };
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (measure(truncate(mid)) <= width) low = mid;
    else high = mid - 1;
  }
  return truncate(low);
}
