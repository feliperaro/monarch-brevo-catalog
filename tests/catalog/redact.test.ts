import { test, expect } from "vitest";
import { redactExchange, redactValue, scanForSecrets } from "../../server/catalog/redact";
import type { Capture } from "../../server/catalog/schema";

const cap = (req: Partial<Capture["request"]>, res: Partial<Capture["response"]> = {}): Capture => ({
  id: "c1", at: "2026-12-17T00:00:00Z", pageUrl: "https://app.x.com/page",
  request: { method: "POST", url: "https://app.x.com/api/a", headers: {}, ...req },
  response: { status: 200, contentType: "application/json", ...res },
});

test("drops sensitive request headers", () => {
  const r = redactExchange(cap({ headers: { cookie: "sid=abc", "x-csrf-token": "t0k", "set-cookie": "a=b", accept: "application/json", authorization: "Bearer z" } }), []);
  expect(r.request.headers).toEqual({ accept: "application/json", cookie: "[REDACTED]", "x-csrf-token": "[REDACTED]", "set-cookie": "[REDACTED]", authorization: "[REDACTED]" });
});

test("redacts query tokens and nested body keys", () => {
  const r = redactExchange(cap({ url: "https://app.x.com/api/a?token=zzz&page=2", body: { meta: { csrfToken: "q" }, name: "Spring" } }), []);
  expect(r.request.url).toBe("https://app.x.com/api/a?token=%5BREDACTED%5D&page=2");
  expect(r.request.body).toEqual({ meta: { csrfToken: "[REDACTED]" }, name: "Spring" });
});

test("redacts the response body sample and pageUrl query", () => {
  const r = redactExchange({ ...cap({}, { bodySample: { session_id: "s", items: [{ apiKey: "k", title: "ok" }] } }), pageUrl: "https://app.x.com/p?auth=1" }, []);
  expect(r.response.bodySample).toEqual({ session_id: "[REDACTED]", items: [{ apiKey: "[REDACTED]", title: "ok" }] });
  expect(r.pageUrl).toBe("https://app.x.com/p?auth=%5BREDACTED%5D");
});

test("replaces known vault values anywhere, including in headers and urls", () => {
  expect(JSON.stringify(redactValue({ deep: ["pre-SECRETVAL-post"] }, ["SECRETVAL"]))).not.toContain("SECRETVAL");
  const r = redactExchange(cap({ url: "https://app.x.com/api/SECRETVAL/x", headers: { "x-thing": "SECRETVAL" } }), ["SECRETVAL"]);
  expect(JSON.stringify(r)).not.toContain("SECRETVAL");
});

test("ignores very short known values so ordinary text is not shredded", () => {
  expect(redactValue({ a: "on" }, ["on"])).toEqual({ a: "on" });
});

test("masks real emails but keeps example.com, consistently", () => {
  expect(redactValue({ e: "jane@acme.io", f: "eduardo@example.com", g: ["jane@acme.io", "bob@acme.io"] }, []))
    .toEqual({ e: "user-1@example.com", f: "eduardo@example.com", g: ["user-1@example.com", "user-2@example.com"] });
});

test("scan flags brevo-style keys, JWTs, anthropic keys and known values", () => {
  expect(scanForSecrets('{"k":"xkeysib-0123456789abcdef0123456789abcdef"}', [])).not.toHaveLength(0);
  expect(scanForSecrets("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig_x", [])).not.toHaveLength(0);
  expect(scanForSecrets("sk-ant-api03-abcdefghijklmnopqrstuvwxyz", [])).not.toHaveLength(0);
  expect(scanForSecrets("hello my-session-value-123 world", ["my-session-value-123"])).not.toHaveLength(0);
  expect(scanForSecrets('{"name":"Newsletter","id":12}', [])).toHaveLength(0);
});
