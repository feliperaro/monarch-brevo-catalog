import { test, expect, vi, afterEach } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

afterEach(() => vi.unstubAllGlobals());

test("a refused request keeps the server's fields: a blocked key save carries the address", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ ok: false, error: "Blocked: unrecognised IP address. Approve it…", ip: "203.0.113.7" }, { status: 400 }));
  const { api, ApiError, blockedIpOf } = await import("../../web/src/api");
  const e = await api.saveApiKey("brevo", "k").catch((x) => x);
  expect(e).toBeInstanceOf(ApiError);
  expect(e.status).toBe(400);
  expect(e.message).toMatch(/^Blocked: unrecognised IP address\./);
  expect(blockedIpOf(e)).toBe("203.0.113.7");
});

test("no JSON, or no address in it, means no blocked IP", async () => {
  const { api, blockedIpOf } = await import("../../web/src/api");
  vi.stubGlobal("fetch", async () => new Response("Bad Gateway", { status: 502 }));
  const down = await api.saveApiKey("brevo", "k").catch((x) => x);
  expect(down.message).toBe("HTTP 502");
  expect(blockedIpOf(down)).toBeUndefined();
  vi.stubGlobal("fetch", async () => Response.json({ error: "API key rejected" }, { status: 400 }));
  expect(blockedIpOf(await api.saveApiKey("brevo", "k").catch((x) => x))).toBeUndefined();
  expect(blockedIpOf(new Error("x"))).toBeUndefined();
});

test("the approval panel names the address, links to Authorised IPs and offers the given retry", async () => {
  const { IpApprovalPanel } = await import("../../web/src/pages/Connect");
  const html = renderToStaticMarkup(createElement(IpApprovalPanel, { ip: "2001:db8::1", retryLabel: "I approved it, save again", onRetry: () => {} }));
  expect(html).toContain("2001:db8::1");
  expect(html).toContain('href="https://app.brevo.com/security/authorised_ips"');
  expect(html).toContain("Open Authorised IPs ↗");
  expect(html).toContain("I approved it, save again");
});
