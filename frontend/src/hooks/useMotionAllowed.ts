import { useSyncExternalStore } from "react";
import { useExperienceStore } from "@/stores/experience-store";
const media = matchMedia("(prefers-reduced-motion: reduce)");
const subscribe = (fn: () => void) => {
  media.addEventListener("change", fn);
  return () => media.removeEventListener("change", fn);
};
export function useMotionAllowed() {
  const reduced = useSyncExternalStore(subscribe, () => media.matches);
  const full = useExperienceStore((s) => s.motion === "full");
  return full && !reduced;
}
