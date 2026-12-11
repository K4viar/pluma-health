import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

const storageKey = "pluma-performance-mode";
const PerformanceModeContext = createContext<{
  enabled: boolean;
  setEnabled: (enabled: boolean) => void;
} | null>(null);

export function PerformanceModeProvider({ children }: { children: ReactNode }) {
  const [enabled, setEnabled] = useState(() => {
    try {
      return localStorage.getItem(storageKey) === "true";
    } catch {
      return false;
    }
  });

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("performance-mode", enabled);
    return () => root.classList.remove("performance-mode");
  }, [enabled]);

  const value = useMemo(
    () => ({
      enabled,
      setEnabled(next: boolean) {
        setEnabled(next);
        try {
          localStorage.setItem(storageKey, String(next));
        } catch {
          return;
        }
      },
    }),
    [enabled],
  );

  return (
    <PerformanceModeContext.Provider value={value}>{children}</PerformanceModeContext.Provider>
  );
}

export function usePerformanceMode() {
  const value = useContext(PerformanceModeContext);
  if (!value) throw new Error("usePerformanceMode requer PerformanceModeProvider");
  return value;
}
