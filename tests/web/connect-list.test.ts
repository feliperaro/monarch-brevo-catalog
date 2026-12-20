import { test, expect } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Connection } from "../../web/src/api";

const conn = (product: string, current: boolean): Connection => ({
  product, productUrl: `https://www.${product}.com`, current, methods: [],
  status: { apiKey: true, apiKeyCheck: { ok: true, checkedAt: "t" }, session: { connected: false }, anthropic: true, viewerUrl: null },
  catalog: { public: 339, private: 26, both: 6 },
});

test("Connect lists each product as a connection with both doors, the current one marked", async () => {
  const { ConnectionList } = await import("../../web/src/pages/Connect");
  const html = renderToStaticMarkup(createElement(ConnectionList, { connections: [conn("brevo", true), conn("example", false)], onSelect: () => {} }));
  expect(html).toContain("Brevo");
  expect(html).toContain("www.brevo.com");
  expect(html).toContain("API key working");
  expect(html).toContain("Sign in to run");
  expect(html).toContain("Example");
  expect(html.match(/aria-current="true"/g)?.length).toBe(1);
  expect(html).toContain("371 actions");
});

test("the selected connection holds its ways to connect; the others stay closed", async () => {
  const { ConnectionList } = await import("../../web/src/pages/Connect");
  const html = renderToStaticMarkup(createElement(ConnectionList,
    { connections: [conn("example", false), conn("brevo", true)], onSelect: () => {} }, createElement("p", null, "CARDS")));
  expect(html.match(/CARDS/g)?.length).toBe(1);
  expect(html.indexOf("CARDS")).toBeGreaterThan(html.indexOf("www.brevo.com"));
  expect(html.indexOf("www.example.com")).toBeLessThan(html.indexOf("www.brevo.com"));
  expect(html).not.toMatch(/<button(?:(?!<\/button>)[\s\S])*CARDS/);
  expect(html.match(/aria-expanded="true"/g)?.length).toBe(1);
});
