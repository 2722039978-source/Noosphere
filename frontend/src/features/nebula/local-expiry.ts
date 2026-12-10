/** Format an instant for a datetime-local input using the offset at that instant. */
export function localMinute(value: string) {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
    : '';
}

/** Keep an untouched instant (including seconds and fall-back ambiguity). */
export function expiryInstant(input: string, previous?: string): string | null {
  if (!input) return '';
  if (previous && localMinute(previous) === input) return previous;
  const date = new Date(input);
  if (!Number.isFinite(date.getTime())) return null;
  const iso = date.toISOString();
  return localMinute(iso) === input ? iso : null;
}
