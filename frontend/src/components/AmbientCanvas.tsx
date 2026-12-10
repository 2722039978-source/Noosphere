import { useLayoutEffect } from "react";
import { usePointerGlow } from "@/hooks/usePointerGlow";
import { useLocation } from "react-router-dom";
export function AmbientCanvas() {
  usePointerGlow();
  const { pathname } = useLocation();
  const route = pathname.split("/")[1];
  const module =
    (
      {
        "model-hub": "gateway",
        "release-center": "model-lab",
        "evaluation-reports": "model-lab",
        "model-check": "model-lab",
      } as Record<string, string>
    )[route] ||
    route ||
    "chat";
  useLayoutEffect(() => {
    document.documentElement.dataset.module = module;
  }, [module]);
  useLayoutEffect(() => {
    const sync = () => {
      document.documentElement.dataset.hidden = String(document.hidden);
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => document.removeEventListener("visibilitychange", sync);
  }, []);
  return (
    <div className="ns-ambient" aria-hidden="true">
      <div className="orb orb-a" />
      <div className="orb orb-b" />
      <div className="orb orb-c" />
      <div className="grain" />
    </div>
  );
}
