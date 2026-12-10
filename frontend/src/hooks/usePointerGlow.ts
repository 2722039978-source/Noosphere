import { useEffect } from "react";
import { useExperienceStore } from "@/stores/experience-store";
const selector =
  ".ns-welcome-card,.ns-chat-input-frame,.ns-file-callout,.ns-hub-feature-main";
export function usePointerGlow() {
  const enabled = useExperienceStore(
    (s) => s.motion === "full" && s.glass !== "solid",
  );
  useEffect(() => {
    if (!enabled) return;
    const media = matchMedia(
      "(hover:hover) and (pointer:fine) and (prefers-reduced-motion:no-preference)",
    );
    let target: HTMLElement | null = null,
      frame = 0,
      x = 0,
      y = 0;
    function clear() {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      if (target) delete target.dataset.glowing;
      target = null;
    }
    function move(e: PointerEvent) {
      if (!media.matches || document.hidden || e.pointerType === "touch")
        return clear();
      const next =
        e.target instanceof Element
          ? e.target.closest<HTMLElement>(selector)
          : null;
      if (next !== target) {
        clear();
        target = next;
      }
      if (!target) return;
      x = e.clientX;
      y = e.clientY;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (!target) return;
        const r = target.getBoundingClientRect();
        target.style.setProperty("--glow-x", x - r.left + "px");
        target.style.setProperty("--glow-y", y - r.top + "px");
        target.dataset.glowing = "true";
      });
    }
    document.addEventListener("pointermove", move, { passive: true });
    document.addEventListener("pointerleave", clear);
    document.addEventListener("visibilitychange", clear);
    media.addEventListener("change", clear);
    return () => {
      clear();
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerleave", clear);
      document.removeEventListener("visibilitychange", clear);
      media.removeEventListener("change", clear);
    };
  }, [enabled]);
}
