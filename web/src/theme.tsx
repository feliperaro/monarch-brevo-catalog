import { useEffect, useState } from "react";

export type Theme = "light" | "dark";
const KEY = "theme";

/** The person's pick when they made one, else the system's. index.html applies the same rule before the first paint. */
export function initialTheme(stored: string | null, prefersDark: boolean): Theme {
  return stored === "light" || stored === "dark" ? stored : prefersDark ? "dark" : "light";
}

/** The current theme, applied to <html data-theme>, and a toggle that remembers the pick in this browser. */
export function useTheme(): [Theme, () => void] {
  const [theme, setTheme] = useState<Theme>(() => {
    try { return initialTheme(localStorage.getItem(KEY), matchMedia("(prefers-color-scheme: dark)").matches); } catch { return "light"; }
  });
  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);
  const toggle = () => setTheme((t) => {
    const next = t === "dark" ? "light" : "dark";
    try { localStorage.setItem(KEY, next); } catch { /* private mode: the pick lasts this visit */ }
    return next;
  });
  return [theme, toggle];
}

export function ThemeToggle({ theme, onToggle }: { theme: Theme; onToggle: () => void }) {
  const to = theme === "dark" ? "light" : "dark";
  return <button className="theme-toggle" onClick={onToggle} title={`Switch to the ${to} theme`} aria-label={`Switch to the ${to} theme`}>{to === "dark" ? <Moon /> : <Sun />}</button>;
}

const icon = { width: 18, height: 18, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true } as const;

function Moon() {
  return <svg {...icon} data-icon="moon"><path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5Z" /></svg>;
}

function Sun() {
  return (
    <svg {...icon} data-icon="sun">
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </svg>
  );
}
