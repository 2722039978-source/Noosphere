export type ArchiveCell = { lane: number; row: number };

const ROWS = 32;
export const ARCHIVE_CASSETTES = 5 * ROWS;
export const COLUMN_SPACING = 5.2;
export const ROW_SPACING = 0.62;

export function poolCell(index: number): ArchiveCell {
  return { lane: Math.floor(index / ROWS), row: index % ROWS };
}

export function cellKey(cell: ArchiveCell) {
  return `${cell.lane}:${cell.row}`;
}
