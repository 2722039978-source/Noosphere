import { create } from "zustand";

export type Theme = "dark";

function applyDark(): "dark" {
  if (typeof document !== "undefined") {
    document.documentElement.classList.add("dark");
    document.documentElement.classList.remove("light");
    document.documentElement.dataset.theme = "dark";
  }
  return "dark";
}

interface ThemeState {
  theme: Theme;
  resolved: "dark";
  toggle(): void;
  setTheme(t: Theme | "light" | "system"): void;
}

const initial = applyDark();

export const useThemeStore = create<ThemeState>(() => ({
  theme: initial,
  resolved: initial,
  toggle: () => {
    applyDark();
  },
  setTheme: () => {
    applyDark();
  },
}));
