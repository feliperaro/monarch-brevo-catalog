import { test, expect } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const render = async (entries: unknown[]) => {
  const { LogDetails } = await import("../../web/src/pages/Catalog");
  return renderToStaticMarkup(createElement(LogDetails, { entries: entries as never, stored: null }));
};

test("discovery warnings stay on screen above the closed log, and the summary counts them", async () => {
  const html = await render([
    { type: "log", level: "info", message: "fetching specs" },
    { type: "log", level: "warn", message: "Web session not connected: skipping private discovery." },
    { type: "progress", phase: "explore", message: "blocked: DELETE /lists/3" },
  ]);
  const beforeLog = html.slice(0, html.indexOf("<details"));
  expect(beforeLog).toContain("Web session not connected: skipping private discovery.");
  expect(beforeLog).toContain("blocked: DELETE /lists/3");
  expect(beforeLog).not.toContain("fetching specs");
  expect(html).toMatch(/<summary>Show log \(2 warnings\)<\/summary>/);
});

test("a run with no warnings shows only the closed log", async () => {
  const html = await render([{ type: "log", level: "info", message: "fetching specs" }]);
  expect(html.indexOf("<details")).toBe(0);
  expect(html).toMatch(/<summary>Show log<\/summary>/);
});
