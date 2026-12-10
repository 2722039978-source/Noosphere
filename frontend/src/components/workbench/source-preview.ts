import type { SourceLocation } from '@/lib/api';

const PREVIEW_LINES = 200;
const SURROUNDING_LINES = 3;

export function sourcePreviewWindow(location: SourceLocation): SourceLocation {
  const start = Math.max(1, location.start_line - SURROUNDING_LINES);
  const end = Math.min(location.end_line + SURROUNDING_LINES, start + PREVIEW_LINES - 1);
  if (end < Math.min(location.end_line, location.start_line + PREVIEW_LINES - 1)) {
    return { ...location, end_line: Math.min(location.end_line, location.start_line + PREVIEW_LINES - 1) };
  }
  return { ...location, start_line: start, end_line: end };
}

export function sourcePreviewLines(excerpt: string, start: number, end: number) {
  return excerpt.replace(/\r\n/g, '\n').replace(/\n\[truncated\]$/, '').split('\n').slice(0, end - start + 1)
    .map((text, index) => ({ line: start + index, text }));
}
