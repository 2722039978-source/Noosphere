import { create } from 'zustand';
import { normalizeExperiencePreferences, type ExperiencePreferences as Preferences } from './experience-preferences';
export type { GraphicsMode } from './experience-preferences';
function read(): Preferences {
  try {
    const value = JSON.parse(localStorage.getItem('noosphere-experience-v1') || '{}');
    return normalizeExperiencePreferences(value);
  } catch { return normalizeExperiencePreferences(null); }
}
export const useExperienceStore = create<Preferences & { update: (value: Partial<Preferences>) => void }>((set, get) => ({
  ...read(),
  update(value) {
    const current = get();
    const next = normalizeExperiencePreferences({ ...current, ...value });
    try { localStorage.setItem('noosphere-experience-v1', JSON.stringify(next)); } catch { /* Session preferences still work. */ }
    set(next);
  },
}));

function reflect(prefs: Preferences) {
  document.documentElement.dataset.glass = prefs.glass;
  document.documentElement.dataset.motion = prefs.motion;
  document.documentElement.dataset.surfaceQuality = prefs.graphics === 'off' ? 'low' : prefs.graphics;
}
reflect(useExperienceStore.getState());
const unsubscribe = useExperienceStore.subscribe(reflect);
if (import.meta.hot) import.meta.hot.dispose(unsubscribe);
