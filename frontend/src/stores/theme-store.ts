import { create } from "zustand";

export type Theme = "system" | "light" | "dark";
const key = "noosphere-theme";
const media = matchMedia("(prefers-color-scheme: dark)");
const resolve = (mode: Theme) =>
  mode === "system" ? (media.matches ? "dark" : "light") : mode;
function read(): Theme {
  try {
    const saved = localStorage.getItem(key);
    if (saved === "dark" || saved === "light") return saved;
  } catch {
    /* private browsing */
  }
  return "system";
}
function apply(mode: Theme) {
  const theme = resolve(mode);
  document.documentElement.classList.toggle("dark", theme === "dark");
  document.documentElement.classList.toggle("light", theme === "light");
  return theme;
}
interface ThemeState {
  theme: Theme;
  resolved: "light" | "dark";
  toggle(): void;
  setTheme(t: Theme): void;
}
const initial = read();
export const useThemeStore = create<ThemeState>((set, get) => ({
  theme: initial,
  resolved: apply(initial),
  toggle: () => get().setTheme(get().resolved === "dark" ? "light" : "dark"),
  setTheme(theme) {
    try {
      localStorage.setItem(key, theme);
    } catch {
      /* session preference still works */
    }
    set({ theme, resolved: apply(theme) });
  },
}));
const sync = () => {
  if (useThemeStore.getState().theme === "system")
    useThemeStore.setState({ resolved: apply("system") });
};
media.addEventListener("change", sync);
if (import.meta.hot)
  import.meta.hot.dispose(() => media.removeEventListener("change", sync));
