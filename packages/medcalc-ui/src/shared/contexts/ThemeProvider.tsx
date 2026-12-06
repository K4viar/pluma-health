import { type ReactNode, useCallback, useLayoutEffect, useMemo, useState } from "react";
import { ThemeContext, type Theme } from "./themeContextCore";

const THEME_COLOR_LIGHT = "#f5f3ee";
const THEME_COLOR_DARK = "#0b0c0c";

function applyThemeAppearance(isDark: boolean) {
  const root = document.documentElement;
  const changed = root.classList.contains("dark") !== isDark;
  if (changed) root.classList.add("theme-switching");
  root.classList.toggle("dark", isDark);
  if (changed) {
    root.getBoundingClientRect();
    root.classList.remove("theme-switching");
  }
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", isDark ? THEME_COLOR_DARK : THEME_COLOR_LIGHT);
}

interface ThemeProviderProps {
  children: ReactNode;
}

export const ThemeProvider = ({ children }: ThemeProviderProps) => {
  const [theme, setThemeState] = useState<Theme>(readSavedTheme);

  const resolvedTheme = useMemo<"light" | "dark">(() => {
    if (theme === "system") {
      if (typeof window !== "undefined") {
        return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
      }
      return "light";
    }
    return theme === "dark" ? "dark" : "light";
  }, [theme]);

  useLayoutEffect(() => {
    applyThemeAppearance(resolvedTheme === "dark");

    let mediaQuery: MediaQueryList;
    const handler = (e: MediaQueryListEvent) => {
      if (theme === "system") {
        applyThemeAppearance(e.matches);
      }
    };

    if (theme === "system") {
      mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
      mediaQuery.addEventListener("change", handler);
    }

    return () => {
      if (theme === "system" && mediaQuery) {
        mediaQuery.removeEventListener("change", handler);
      }
    };
  }, [theme, resolvedTheme]);

  const setTheme = useCallback((newTheme: Theme) => {
    setThemeState(newTheme);
    try {
      localStorage.setItem("theme", newTheme);
    } catch {
      return;
    }
  }, []);

  const value = useMemo(() => ({ theme, setTheme }), [theme, setTheme]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
};

function readSavedTheme(): Theme {
  if (typeof window === "undefined") return "light";
  try {
    const saved = localStorage.getItem("theme");
    return saved === "light" || saved === "dark" || saved === "system" ? saved : "light";
  } catch {
    return "light";
  }
}
