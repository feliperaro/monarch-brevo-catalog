import { test, expect } from "vitest";
import { isApiExchange, templatizePath, clusterExchanges, inferSchema } from "../../server/discovery/normalize";
import { exchanges, appOrigin } from "../fixtures/exchanges";

test("keeps only first-party xhr/fetch JSON-ish exchanges", () => {
  const kept = exchanges.filter((e) => isApiExchange(e, appOrigin));
  const urls = kept.map((e) => e.url);
  expect(urls.some((u) => u.includes("google-analytics"))).toBe(false);
  expect(urls.some((u) => u.endsWith(".js"))).toBe(false);
  expect(urls).not.toContain("https://app.brevo.com/contact/list");
  expect(urls).not.toContain("https://app.brevo.com/api/whoami"); // html response
  expect(urls).not.toContain("https://app.brevo.com/api/thing");   // status 0 (aborted)
  expect(urls).toContain("https://api.brevo.com/v3/account");      // same registrable domain is first-party
  expect(kept).toHaveLength(8);
});

test("templatizePath", () => {
  expect(templatizePath("/api/lists/123/contacts")).toBe("/api/lists/{id}/contacts");
  expect(templatizePath("/v2/c/6f1c2a9e-0b5c-4f43-9c2b-1d2e3f4a5b6c")).toBe("/v2/c/{id}");
  expect(templatizePath("/api/a1b2c3d4e5f6a7b8c9d0")).toBe("/api/{id}");
  expect(templatizePath("/api/campaigns/email")).toBe("/api/campaigns/email");
  expect(templatizePath("/v3/contacts")).toBe("/v3/contacts");
  expect(templatizePath("/api/lists/123/")).toBe("/api/lists/{id}");
});

test("clusters by method+origin+template, records query keys, merges schemas", () => {
  const cs = clusterExchanges(exchanges, appOrigin);
  const seg = cs.find((c) => c.key === "POST https://app.brevo.com/api/segments")!;
  expect(seg.samples).toHaveLength(2);
  expect(seg.bodySchema).toMatchObject({ type: "object", properties: { name: { type: "string" }, type: { type: "string" } }, required: ["name", "type"] });
  const lists = cs.find((c) => c.pathTemplate === "/api/lists/{id}")!;
  expect(lists.samples).toHaveLength(4);
  expect(lists.queryKeys).toEqual(["fields"]);
  expect(lists.responseSchema).toMatchObject({ type: "object", properties: { id: { type: "integer" } } });
  expect(cs.find((c) => c.pathTemplate === "/v2/campaigns/{id}/duplicate")).toBeDefined();
  expect(cs).toHaveLength(4);
});

test("inferSchema merges optional fields and arrays", () => {
  expect(inferSchema([{ a: 1, b: ["x"] }, { a: 2 }])).toEqual({
    type: "object", properties: { a: { type: "integer" }, b: { type: "array", items: { type: "string" } } }, required: ["a"],
  });
  expect(inferSchema([1, 1.5])).toEqual({ type: "number" });
  expect(inferSchema(["a", null])).toEqual({ type: ["string", "null"] });
  expect(inferSchema([])).toEqual({});
});
