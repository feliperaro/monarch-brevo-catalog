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
  expect(html).toMatch(/<label[^>]*>Tested\s*<select/);
  expect(html).toContain(">Not yet</option>");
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

test("while discovery runs, one line says the current step; it goes once the run ends", async () => {
  const { currentStep } = await import("../../web/src/pages/Catalog");
  const p = (message: string) => ({ type: "progress", phase: "public", done: 1, message }) as const;
  expect(currentStep([])).toBeNull();
  expect(currentStep([p("fetching specs"), p("15 OpenAPI spec(s) → 324 documented operations")])).toBe("15 OpenAPI spec(s) → 324 documented operations");
  expect(currentStep([p("x"), { type: "done", counts: { public: 1, private: 0, both: 0, captures: 0 } }])).toBeNull();
  expect(currentStep([p("x"), { type: "error", message: "cancelled" }])).toBeNull();
});

test("the log starts closed, live or stored, behind Show log", async () => {
  const { LogDetails } = await import("../../web/src/pages/Catalog");
  const live = renderToStaticMarkup(createElement(LogDetails, { entries: [{ type: "log", level: "info", message: "hello" }], stored: null }));
  expect(live).toMatch(/^<details>/);
  expect(live).toContain("<summary>Show log</summary>");
  expect(live).toContain("hello");
  const stored = renderToStaticMarkup(createElement(LogDetails, { entries: [], stored: { kind: "discovery", finished: true } }));
  expect(stored).toMatch(/^<details>/);
  expect(stored).toContain("Log of the last discovery");
});

test("the actions table has three columns: Action, Visibility, Tested", async () => {
  (globalThis as any).localStorage = { getItem: () => null, setItem: () => {} };
  const { CatalogPage } = await import("../../web/src/pages/Catalog");
  const html = renderToStaticMarkup(createElement(CatalogPage, { product: "brevo", productUrl: "https://www.brevo.com", status: null }));
  expect(html).toContain("<thead><tr><th>Action</th><th>Visibility</th><th>Tested</th></tr></thead>");
});

test("a row is the name with resource · verb under it, the visibility, and whether it was tested", async () => {
  const { ActionRow } = await import("../../web/src/pages/Catalog");
  const { action } = await import("../fixtures/actions");
  const a = { ...action({ id: "account.getCredits", name: "Get account plan credits and usage", verb: "read", resource: "account", visibility: "private" }), discoveredBy: "explorer" };
  const html = renderToStaticMarkup(createElement("table", null, createElement("tbody", null, createElement(ActionRow, { a: a as any, selected: false, onSelect: () => {} }))));
  expect(html.match(/<td/g)).toHaveLength(3);
  expect(html).toContain("Get account plan credits and usage");
  expect(html).toContain("account · read");
  expect(html).not.toContain("account.getCredits");
  expect(html).not.toMatch(/explorer/i);
});

test("Tested says Verified, Not yet or Failed; a both action says it per binding", async () => {
  const { testedLabel, RepStatus } = await import("../../web/src/pages/Catalog");
  expect(["verified", "untested", "failed"].map(testedLabel)).toEqual(["✓ Verified", "Not yet", "Failed"]);
  const both = renderToStaticMarkup(createElement(RepStatus, { a: { visibility: "both", replay: { status: "verified", byBinding: { public: "verified" } } } }));
  expect(both).toContain("Public: ✓ Verified");
  expect(both).toContain("Private: Not yet");
});
