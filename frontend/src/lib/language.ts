export type Language = 'zh-CN' | 'en';
const key = 'noosphere-language';
let current: Language = 'zh-CN';
let english: Record<string, string> | undefined;
let revision = 0;
const subscribers = new Set<() => void>();

export function language() { return current; }
export function subscribeLanguage(listener: () => void) {
  subscribers.add(listener);
  return () => { subscribers.delete(listener); };
}

export async function setLanguage(next: Language, persist = true) {
  const request = ++revision;
  if (next === 'en' && !english) english = (await import('./en.json')).default;
  if (request !== revision) return;
  if (persist) localStorage.setItem(key, next);
  document.documentElement.lang = next;
  if (current === next) return;
  current = next;
  subscribers.forEach(listener => listener());
}

export function restoreLanguage() {
  try {
    if (localStorage.getItem(key) === 'en') return setLanguage('en', false);
  } catch { /* Storage may be disabled. Keep the built-in Chinese interface. */ }
}

// Translate application-owned literals only. Substitutions are opaque values:
// filenames, retrieved evidence and model output must never become lookup keys.
export function tr(source: string, ...values: unknown[]): string {
  const text = current === 'en' && english && Object.prototype.hasOwnProperty.call(english, source) ? english[source] : source;
  return values.length ? text.replace(/\{(\d+)\}/g, (_, i) => String(values[Number(i)])) : text;
}

// Static navigation and status tables are created once, before the preferred
// language has loaded. Resolve their labels on read without changing IDs,
// routes, icons, or the identity of the tables between renders.
export function localizeLabels<T extends object>(table: T): T {
  for (const [name, value] of Object.entries(table)) {
    if (typeof value === 'string' && /\p{Script=Han}/u.test(value)) {
      Object.defineProperty(table, name, { enumerable: true, get: () => tr(value) });
    } else if (value && typeof value === 'object' && !('$$typeof' in value) &&
        (Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype)) {
      localizeLabels(value);
    }
  }
  return table;
}
