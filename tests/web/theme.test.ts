import { test, expect } from "vitest";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { initialTheme, ThemeToggle } from "../../web/src/theme";

test("the theme follows the system until the person picks one", () => {
  expect(initialTheme(null, false)).toBe("light");
  expect(initialTheme(null, true)).toBe("dark");
  expect(initialTheme("light", true)).toBe("light");
  expect(initialTheme("dark", false)).toBe("dark");
  expect(initialTheme("garbage", true)).toBe("dark");
});

test("the toggle is an icon only: a moon to go dark, a sun to go light, named for screen readers", () => {
  const light = renderToStaticMarkup(createElement(ThemeToggle, { theme: "light", onToggle: () => {} }));
  const dark = renderToStaticMarkup(createElement(ThemeToggle, { theme: "dark", onToggle: () => {} }));
  expect(light).toContain('aria-label="Switch to the dark theme"');
  expect(light).toContain('data-icon="moon"');
  expect(dark).toContain('aria-label="Switch to the light theme"');
  expect(dark).toContain('data-icon="sun"');
  for (const h of [light, dark]) expect(h.replace(/<[^>]+>/g, "")).toBe("");
});

test("every color the light theme defines has a dark value, and no rule keeps a fixed color", () => {
  const css = readFileSync("web/src/styles.css", "utf8");
  const block = (sel: RegExp) => (css.match(sel)?.[1] ?? "");
  const colorVars = (b: string) => [...b.matchAll(/(--[a-z0-9-]+):\s*#[0-9a-f]{3,8}/gi)].map((m) => m[1]).sort();
  const light = colorVars(block(/:root\s*\{([^}]*)\}/));
  const dark = colorVars(block(/:root\[data-theme="dark"\]\s*\{([^}]*)\}/));
  expect(light.length).toBeGreaterThan(20);
  expect(dark).toEqual(light);
  const rules = css.replace(/:root[^{]*\{[^}]*\}/g, "");
  expect(rules.match(/#[0-9a-f]{3,8}\b/gi) ?? []).toEqual([]);
});
