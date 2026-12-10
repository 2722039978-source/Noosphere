export type GraphicsMode = 'auto' | 'high' | 'low' | 'off';
export type MotionMode = 'full' | 'simple' | 'off';
export type GlassMode = 'rich' | 'subtle' | 'solid';
export type ExperiencePreferences = { graphics: GraphicsMode; boot: boolean; glass: GlassMode; motion: MotionMode };

export function normalizeExperiencePreferences(value: unknown): ExperiencePreferences {
  const saved = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  return {
    glass: saved.glass === 'subtle' || saved.glass === 'solid' ? saved.glass : 'rich',
    motion: saved.motion === 'off' || saved.motion === 'simple' ? saved.motion : 'full',
    graphics: ['auto', 'high', 'low', 'off'].includes(saved.graphics as string) ? saved.graphics as GraphicsMode : 'auto',
    boot: typeof saved.boot === 'boolean' ? saved.boot : true,
  };
}
