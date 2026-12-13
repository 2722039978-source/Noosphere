export interface ProjectArchiveCard {
  id: string;
  /** One-based position in the full recent-project index. */
  ordinal?: number;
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

export type ArchiveLayout = 'wave' | 'mobius';

export function archiveLayout(value: unknown): ArchiveLayout {
  return value === 'mobius' ? 'mobius' : 'wave';
}

// Keep stable deck addresses independent of the curve used to display them.
// The original front slot (lane 2, row 12) sits at the crossing of the loop.
const ROWS = 32;
const FRONT = 2 * ROWS + 12;
export const ARCHIVE_CASSETTES = 5 * ROWS;

export function poolCell(index: number) {
  const address = (index + FRONT) % ARCHIVE_CASSETTES;
  return { lane: Math.floor(address / ROWS), row: address % ROWS };
}

export function cellKey(cell: ReturnType<typeof poolCell>) {
  return (cell.lane * ROWS + cell.row - FRONT + ARCHIVE_CASSETTES) % ARCHIVE_CASSETTES;
}

// Begin on the near strand, then the four shoulders, avoiding the rear crossing.
export const LOOP_MOUNTS = 48;
export const mountAddress = (i: number) => Math.round(i * ARCHIVE_CASSETTES / LOOP_MOUNTS);
export const PROJECT_CELLS = [0, 31, 42, 6, 18, 36, 12, 3, 45, 33, 15, 39].map(i => poolCell(mountAddress(i)));
export const ARCHIVE_VISIBLE_PROJECTS = PROJECT_CELLS.length;

// The five tracks use the original registration points. Transfer the whole
// address when moving a case so a project never changes its slot identity.
const fieldSlots = [
  { lane: 2, row: 12 }, { lane: 2, row: 14 }, { lane: 2, row: 16 },
  { lane: 1, row: 12 }, { lane: 1, row: 14 }, { lane: 3, row: 14 },
  { lane: 2, row: 10 }, { lane: 1, row: 10 }, { lane: 3, row: 10 },
  { lane: 3, row: 12 }, { lane: 1, row: 16 }, { lane: 3, row: 16 },
];

export function createWaveCells() {
  const grid = Array.from({ length: ARCHIVE_CASSETTES }, (_, i) => poolCell(i));
  PROJECT_CELLS.forEach((address, i) => {
    const origin = grid.findIndex(cell => cellKey(cell) === cellKey(fieldSlots[i]));
    const slot = cellKey(address);
    [grid[slot], grid[origin]] = [grid[origin], grid[slot]];
  });
  return grid;
}
export const ARCHIVE_ZOOM = [1, 1.2, 1.5, 1.9, 2.4] as const;
export const ARCHIVE_MOTION = { hoverMs: 120, selectMs: 200, openMs: 320, transferMs: 420, returnMs: 560, printMs: 300 } as const;

export function clampProgress(value: number) {
  return Math.max(0, Math.min(1, value));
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
