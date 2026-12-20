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
  expect(down.message).toBe("The app's server didn't answer (HTTP 502). Check the terminal running npm run dev, then try again.");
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

const st = (o: object = {}) => ({ apiKey: false, session: { connected: false }, anthropic: true, viewerUrl: null, ...o });
const key = { kind: "apiKey", header: "api-key", guidance: "SPEC GUIDANCE TEXT" } as const;
const web = { kind: "webSession", loginUrl: "https://login.brevo.com/", options: ["password", "google", "apple", "sso"], guidance: "SERVER GUIDANCE TEXT" } as const;
const render = async (name: "ApiKeyCard" | "SessionCard", props: object) =>
  renderToStaticMarkup(createElement((await import("../../web/src/pages/Connect"))[name] as any, { refresh: async () => {}, ...props }));

test("the API key card says which key, where it goes and that it is encrypted, and nothing else", async () => {
  const html = await render("ApiKeyCard", { m: key, product: "brevo", status: st() });
  expect(html).toContain("Brevo: Settings → SMTP &amp; API → API Keys → Generate a new API key.");
  expect(html).toContain("Stored encrypted on this machine, never shown again.");
  expect(html).not.toContain("SPEC GUIDANCE TEXT");
  expect(html).not.toContain("Sent as the");
  const other = await render("ApiKeyCard", { m: key, product: "example", status: st() });
  expect(other).toContain("Create one in the product");
  expect(other).not.toContain("SMTP");
});

test("the sign-in card names the login host and the options Detect found, and nothing else", async () => {
  const html = await render("SessionCard", { m: web, product: "brevo", status: st() });
  expect(html).toContain("Opens login.brevo.com (password, google, apple, sso) in its own window. You sign in; the session is stored encrypted.");
  expect(html).not.toContain("SERVER GUIDANCE TEXT");
  expect(html).not.toContain("internal API");
  const docker = await render("SessionCard", { m: web, product: "brevo", status: st({ viewerUrl: "http://127.0.0.1:6080/vnc.html" }) });
  expect(docker).toContain("in the browser below");
  expect(docker).not.toContain("in its own window");
  expect(await render("SessionCard", { m: { ...web, options: [] }, product: "brevo", status: st() })).toContain("Opens login.brevo.com in its own window.");
});

test("while a retry runs the panel says so and cannot be clicked again; a repeat refusal says it is still blocked", async () => {
  const { IpApprovalPanel } = await import("../../web/src/pages/Connect");
  const panel = (o: object) => renderToStaticMarkup(createElement(IpApprovalPanel, { ip: "2001:db8::1", retryLabel: "I approved it, save again", onRetry: () => {}, ...o }));
  const busy = panel({ busy: true });
  expect(busy).toMatch(/<button[^>]*disabled=""[^>]*>Checking…<\/button>/);
  expect(panel({ disabled: true })).toMatch(/<button[^>]*disabled=""[^>]*>I approved it, save again<\/button>/);
  expect(panel({})).not.toContain("disabled");
  expect(panel({ again: true })).toContain("Still blocked. Brevo can take a minute to apply an approval; try again shortly.");
  expect(panel({})).not.toContain("Still blocked");
});

test("detect names documented operations, not catalog actions", async () => {
  const { detectedLine } = await import("../../web/src/pages/Connect");
  expect(detectedLine({ specUrls: Array(15).fill("u"), publicActions: 324 })).toBe("Found 15 OpenAPI specs with 324 documented operations.");
  expect(detectedLine({ specUrls: ["u"], publicActions: 3 })).toBe("Found 1 OpenAPI spec with 3 documented operations.");
  expect(detectedLine({ specUrls: [], publicActions: 0 })).toBe("No public API spec found.");
});

test("the intro names the three steps", async () => {
  const { Intro } = await import("../../web/src/pages/Connect");
  expect(renderToStaticMarkup(createElement(Intro))).toContain("Connect a product, explore what it can do, then ask the agent to do it.");
});

test("a connected API key card shows only its state and Forget", async () => {
  const html = await render("ApiKeyCard", { m: key, product: "brevo", status: st({ apiKey: true, apiKeyCheck: { ok: true, checkedAt: "t", via: "account.getAccount" } }) });
  expect(html).toContain("✓ API key working");
  expect(html).toContain("Forget");
  expect(html).not.toContain("Generate a new API key");
  expect(html).not.toContain("Stored encrypted");
  expect(html).not.toContain("saved (encrypted)");
  expect(await render("ApiKeyCard", { m: key, product: "brevo", status: st({ apiKey: true }) })).toContain("✓ API key saved");
});

test("a signed-in card shows only its state and Forget", async () => {
  const html = await render("SessionCard", { m: web, product: "brevo", status: st({ session: { connected: true, alive: true, appOrigin: "https://app.brevo.com" } }) });
  expect(html).toContain("✓ Signed in");
  expect(html).toContain("Forget");
  expect(html).not.toContain("Opens login.brevo.com");
  expect(html).not.toContain("app.brevo.com");
  const expired = await render("SessionCard", { m: web, product: "brevo", status: st({ session: { connected: true, alive: false, appOrigin: "https://app.brevo.com" } }) });
  expect(expired).toContain("Session expired");
});

test("a server that is down or restarting says so, in every request", async () => {
  const { api } = await import("../../web/src/api");
  for (const status of [500, 502, 503, 504]) {
    vi.stubGlobal("fetch", async () => new Response("", { status }));
    expect((await api.dashboard().catch((x) => x)).message).toBe(`The app's server didn't answer (HTTP ${status}). Check the terminal running npm run dev, then try again.`);
  }
  vi.stubGlobal("fetch", async () => { throw new TypeError("Failed to fetch"); });
  expect((await api.dashboard().catch((x) => x)).message).toBe("The app's server didn't answer. Check the terminal running npm run dev, then try again.");
  vi.stubGlobal("fetch", async () => Response.json({ error: "discovery failed: spec not found" }, { status: 502 }));
  expect((await api.dashboard().catch((x) => x)).message).toBe("discovery failed: spec not found");
  vi.stubGlobal("fetch", async () => new Response("", { status: 404 }));
  expect((await api.dashboard().catch((x) => x)).message).toBe("HTTP 404");
});
