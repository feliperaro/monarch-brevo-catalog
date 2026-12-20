import { test, expect } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

test("step 2: reviewers start discovery without signing in; no crawl, recording or model-explore controls", async () => {
  (globalThis as any).localStorage = { getItem: () => null, setItem: () => {} };
  const { CatalogPage } = await import("../../web/src/pages/Catalog");
  const html = renderToStaticMarkup(createElement(CatalogPage, { product: "brevo", productUrl: "https://www.brevo.com", status: null }));
  for (const gone of ["Let Claude explore", "Record a flow", "crawl up to"]) expect(html).not.toContain(gone);
  expect(html).toContain("Run discovery");
  expect(html).toContain("Refresh public API");
  expect(html).not.toContain("Discovery reads");
});

test("the header has only the three steps: no brand and no hint line under it", async () => {
  (globalThis as any).localStorage = { getItem: () => null, setItem: () => {} };
  const { App } = await import("../../web/src/App");
  const html = renderToStaticMarkup(createElement(App));
  expect(html).not.toContain("Agent Action");
  expect(html).not.toContain("step-hint");
  expect(html).not.toContain("Connect your Brevo account");
  expect(html).toContain("1 Connect");
});

test("the end of a discovery reports what it found, and names captures only when it made some", async () => {
  const { doneLine } = await import("../../web/src/discoveryText");
  expect(doneLine({ public: 339, private: 26, both: 6, captures: 0 })).toBe("Done: 339 public · 26 private · 6 both");
  expect(doneLine({ public: 339, private: 26, both: 6, captures: 12 })).toBe("Done: 339 public · 26 private · 6 both · 12 new requests captured");
  expect(doneLine({ public: 339, private: 26, both: 6, captures: 1 })).toBe("Done: 339 public · 26 private · 6 both · 1 new request captured");
});

test("the catalog filters say what they filter", async () => {
  (globalThis as any).localStorage = { getItem: () => null, setItem: () => {} };
  const { CatalogPage } = await import("../../web/src/pages/Catalog");
  const html = renderToStaticMarkup(createElement(CatalogPage, { product: "brevo", productUrl: "https://www.brevo.com", status: null }));
  expect(html).toMatch(/<label[^>]*>Visibility\s*<select/);
  expect(html).toMatch(/<label[^>]*>Replay\s*<select/);
});

test("a job's end reloads the catalog once and refreshes the steps", async () => {
  const { afterJobEvent } = await import("../../web/src/pages/Catalog");
  const calls: string[] = [];
  const h = { load: () => { calls.push("load"); }, stop: () => { calls.push("stop"); }, refresh: () => { calls.push("refresh"); } };
  afterJobEvent({ type: "progress", phase: "public", done: 1, message: "m" }, h);
  expect(calls).toEqual([]);
  afterJobEvent({ type: "action", id: "a", name: "A", visibility: "private" }, h);
  expect(calls).toEqual(["load"]);
  calls.length = 0;
  afterJobEvent({ type: "done", counts: { public: 1, private: 1, both: 0, captures: 0 } }, h);
  expect(calls).toEqual(["stop", "load", "refresh"]);
  calls.length = 0;
  afterJobEvent({ type: "error", message: "cancelled" }, h);
  expect(calls).toEqual(["stop", "load", "refresh"]);
});
