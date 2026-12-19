import { test, expect } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

test("step 2: reviewers start discovery without signing in; no crawl, recording or Claude-explore controls", async () => {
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
