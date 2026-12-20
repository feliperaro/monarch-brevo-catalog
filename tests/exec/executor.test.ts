import { test, expect, vi, beforeEach } from "vitest";
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRequest, executeAction, pickBinding } from "../../server/exec/executor";
import { Vault } from "../../server/vault";
import { action, pubBinding, privBinding } from "../fixtures/actions";
import { storageState } from "../fixtures/exchanges";

const addToListPublic = pubBinding({
  pathTemplate: "/contacts/lists/{listId}/contacts/add",
  inputSchema: { type: "object", properties: { listId: { type: "integer" }, emails: { type: "array", items: { type: "string" } } }, required: ["listId", "emails"] },
  params: [{ name: "listId", in: "path", pointer: "listId" }, { name: "emails", in: "body", pointer: "/emails" }],
});
const addToList = action({ id: "contacts.addContactToList", bindings: [addToListPublic] });
const segPrivate = privBinding({
  pathTemplate: "/api/segments",
  auth: { type: "session", ref: "brevo:storageState", headers: [
    { name: "x-csrf-token", source: { kind: "cookie", cookie: "XSRF-TOKEN" } },
    { name: "x-app-token", source: { kind: "vault", ref: "brevo:sessionHeader:x-app-token" } },
    { name: "accept", source: { kind: "static", value: "application/json" } },
  ] },
  inputSchema: { type: "object", properties: { name: { type: "string" }, folder: { type: "string" } }, required: ["name"] },
  params: [{ name: "name", in: "body", pointer: "/name" }, { name: "folder", in: "body", pointer: "/meta/folder" }],
  bodyTemplate: { name: "<name>", type: "dynamic", meta: { folder: "<folder>" } },
});
const segAction = action({ id: "segments.create", visibility: "private", bindings: [segPrivate] });
const both = action({ id: "x.both", visibility: "both", bindings: [pubBinding(), privBinding()] });

let vault: Vault;
let fetchMock: ReturnType<typeof vi.fn>;
let deps: Parameters<typeof executeAction>[2];
beforeEach(async () => {
  vault = await Vault.open(join(mkdtempSync(join(tmpdir(), "ex-")), "v.enc"), randomBytes(32));
  await vault.set("brevo:apiKey", "xkeysib-THEKEY0000000000000000000000");
  await vault.set("brevo:storageState", JSON.stringify(storageState));
  await vault.set("brevo:sessionHeader:x-app-token", "vaulted-token-value");
  fetchMock = vi.fn(async () => Response.json({ ok: true }, { status: 201 }));
  deps = { vault, product: "brevo", fetch: fetchMock as unknown as typeof fetch };
});

test("pickBinding prefers public unless asked", () => {
  expect(pickBinding(both).kind).toBe("public");
  expect(pickBinding(both, "private").kind).toBe("private");
  expect(pickBinding(segAction, "public").kind).toBe("private");
});

test("public: path/query/body params and api-key header", () => {
  const { url, init } = buildRequest(addToListPublic, { listId: 7, emails: ["eduardo@example.com"] }, { apiKey: "K", vault });
  expect(url).toBe("https://api.brevo.com/v3/contacts/lists/7/contacts/add");
  expect(init.method).toBe("POST");
  const h = new Headers(init.headers);
  expect(h.get("api-key")).toBe("K");
  expect(h.get("content-type")).toBe("application/json");
  expect(JSON.parse(init.body as string)).toEqual({ emails: ["eduardo@example.com"] });
});

test("query params go to the URL; whole-body param replaces the body", () => {
  const b = pubBinding({ method: "GET", pathTemplate: "/contacts/lists", params: [{ name: "limit", in: "query", pointer: "limit" }], inputSchema: { type: "object", properties: { limit: { type: "integer" } } } });
  expect(buildRequest(b, { limit: 5 }, { apiKey: "K", vault }).url).toBe("https://api.brevo.com/v3/contacts/lists?limit=5");
  const whole = pubBinding({ params: [{ name: "body", in: "body", pointer: "" }], inputSchema: { type: "object", properties: { body: { type: "object" } } } });
  expect(JSON.parse(buildRequest(whole, { body: { emails: ["a@example.com"] } }, { apiKey: "K", vault }).init.body as string)).toEqual({ emails: ["a@example.com"] });
});

test("private: bodyTemplate filled, unfilled optional placeholders dropped, cookies + recipes applied", () => {
  const { url, init } = buildRequest(segPrivate, { name: "VIP" }, { storageState, vault });
  expect(url).toBe("https://app.brevo.com/api/segments");
  const h = new Headers(init.headers);
  expect(h.get("cookie")).toContain("XSRF-TOKEN=abc123xsrfvalue");
  expect(h.get("cookie")).toContain("sid=s3ss10n");
  expect(h.get("x-csrf-token")).toBe("abc123xsrfvalue");
  expect(h.get("x-app-token")).toBe("vaulted-token-value");
  expect(JSON.parse(init.body as string)).toEqual({ name: "VIP", type: "dynamic", meta: {} });
});

test("VALIDATION: missing required param → no fetch, message names the field", async () => {
  const r = await executeAction(addToList, { emails: ["e@example.com"] }, deps);
  expect(r.ok).toBe(false);
  expect(r.error).toMatchObject({ code: "VALIDATION" });
  expect(r.error!.message).toMatch(/listId/);
  expect(fetchMock).not.toHaveBeenCalled();
});

test("VALIDATION: wrong type is reported; numeric strings are coerced", async () => {
  expect((await executeAction(addToList, { listId: "abc", emails: ["e@example.com"] }, deps)).error?.code).toBe("VALIDATION");
  const ok = await executeAction(addToList, { listId: "7", emails: ["e@example.com"] }, deps);
  expect(ok.ok).toBe(true);
  expect(String(fetchMock.mock.calls[0][0])).toContain("/lists/7/");
});

test("SESSION_EXPIRED: 200 text/html on a private binding", async () => {
  fetchMock.mockResolvedValue(new Response("<html>Log in</html>", { status: 200, headers: { "content-type": "text/html" } }));
  const r = await executeAction(segAction, { name: "x" }, { ...deps, prefer: "private" });
  expect(r.error?.code).toBe("SESSION_EXPIRED");
  expect(r.error!.message).toMatch(/Connect page/);
});

test("SESSION_EXPIRED: 401 or redirect to a login host on a private binding", async () => {
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: "https://login.brevo.com/?next=/" } }));
  expect((await executeAction(segAction, { name: "x" }, deps)).error?.code).toBe("SESSION_EXPIRED");
  fetchMock.mockResolvedValueOnce(Response.json({ error: "unauth" }, { status: 401 }));
  expect((await executeAction(segAction, { name: "x" }, deps)).error?.code).toBe("SESSION_EXPIRED");
});

test("AUTH: 401 on an api key surfaces the server message and guidance", async () => {
  fetchMock.mockResolvedValue(Response.json({ code: "unauthorized", message: "unrecognised IP address 1.2.3.4" }, { status: 401 }));
  const r = await executeAction(addToList, { listId: 2, emails: ["e@example.com"] }, deps);
  expect(r.error).toMatchObject({ code: "AUTH" });
  expect(r.error!.message).toMatch(/unrecognised IP address/);
  expect(r.error!.message).toMatch(/authori[sz]ed IPs/i);
  expect(r.error!.message).toMatch(/try again/);
});

test("HTTP: other 4xx/5xx keep the body and status", async () => {
  fetchMock.mockResolvedValue(Response.json({ code: "duplicate_parameter", message: "Contact already exist" }, { status: 400 }));
  const r = await executeAction(addToList, { listId: 2, emails: ["e@example.com"] }, deps);
  expect(r).toMatchObject({ ok: false, status: 400, error: { code: "HTTP" }, body: { code: "duplicate_parameter" } });
});

test("NOT_CONNECTED when the vault lacks the credential", async () => {
  await vault.delete("brevo:apiKey");
  expect((await executeAction(addToList, { listId: 2, emails: ["e@example.com"] }, deps)).error?.code).toBe("NOT_CONNECTED");
  await vault.delete("brevo:storageState");
  expect((await executeAction(segAction, { name: "x" }, deps)).error?.code).toBe("NOT_CONNECTED");
});

test("NETWORK errors are reported, not thrown", async () => {
  fetchMock.mockRejectedValue(new TypeError("fetch failed"));
  expect((await executeAction(addToList, { listId: 2, emails: ["e@example.com"] }, deps)).error?.code).toBe("NETWORK");
});

test("large bodies are truncated to 20000 chars with truncated:true", async () => {
  fetchMock.mockResolvedValue(Response.json({ items: "x".repeat(50_000) }));
  const r = await executeAction(addToList, { listId: 2, emails: ["e@example.com"] }, deps);
  expect(r.truncated).toBe(true);
  expect(JSON.stringify(r.body).length).toBeLessThanOrEqual(20_100);
});

test("the request in the result is redacted (no api-key, no cookie values)", async () => {
  const pub = await executeAction(addToList, { listId: 2, emails: ["e@example.com"] }, deps);
  expect(JSON.stringify(pub.request)).not.toContain("THEKEY");
  const priv = await executeAction(segAction, { name: "VIP" }, deps);
  const s = JSON.stringify(priv.request);
  for (const secret of ["s3ss10n", "abc123xsrfvalue", "vaulted-token-value"]) expect(s).not.toContain(secret);
  expect(priv.request).toMatchObject({ method: "POST", url: "https://app.brevo.com/api/segments", body: { name: "VIP" } });
});

import { authError, blockedIp } from "../../server/exec/executor";

test("an unrecognised-IP refusal reads as one plain instruction; the IP travels apart for Connect", () => {
  const e = authError(401, "We have detected you are using an unrecognised IP address 2804:7f0:8446:5db2:d172:9912:b605:e027. If you performed this action make sure to add the new IP address in this link: https://app.brevo.com/security/authorised_ips");
  expect(e).toEqual({ code: "AUTH", message: "Blocked: unrecognised IP address. This machine's IP isn't on the account's authorised list yet. Approve it at https://app.brevo.com/security/authorised_ips (or turn IP blocking off there), then try again.", details: { ip: "2804:7f0:8446:5db2:d172:9912:b605:e027" } });
});

test("any other refusal says the key was rejected and where to replace it", () => {
  expect(authError(401, "Key not found")).toEqual({ code: "AUTH", message: "The API key was rejected (401): Key not found. Paste a new key on the Connect page." });
});

test("a private call sends the browser identity saved at sign-in, so Brevo does not revoke the session", () => {
  const withId = { ...storageState, identity: { userAgent: "Mozilla/5.0 test", platform: "Linux" } };
  const h = new Headers(buildRequest(segPrivate, { name: "VIP" }, { storageState: withId as any, vault }).init.headers);
  expect(h.get("user-agent")).toBe("Mozilla/5.0 test");
  expect(h.get("sec-ch-ua-platform")).toBe('"Linux"');
  expect(h.get("sec-fetch-site")).toBe("same-site");
  expect(h.get("sec-fetch-mode")).toBe("cors");
  expect(h.get("sec-fetch-dest")).toBe("empty");
  // a session saved before identities were recorded keeps today's headers
  expect(new Headers(buildRequest(segPrivate, { name: "VIP" }, { storageState, vault }).init.headers).get("user-agent")).toBeNull();
});

// Final review M3 (re-graded Important): the agent repeats this text, so it must name steps the UI has.
test("an expired private session tells the user to sign in again on the Connect page, nothing the UI no longer has", async () => {
  fetchMock.mockResolvedValue(Response.json({ error: "auth_required" }, { status: 403 }));
  const r = await executeAction(segAction, { name: "x" }, { ...deps, prefer: "private" });
  expect(r.error?.code).toBe("SESSION_EXPIRED");
  expect(r.error!.message).toBe("The signed-in session is no longer valid (the app answered with a login page or 401/403). On the Connect page, click Forget, then Sign in again, then retry.");
});

// Final review M6: an IP-block answer never shows a word as the address.
test("words after 'unrecognised IP' are never read as an address", () => {
  expect(blockedIp("unrecognised IP address. Add it at https://app.brevo.com/security/authorised_ips.")).toBeUndefined();
  expect(blockedIp("unrecognized IP detected")).toBeUndefined();
  const e = authError(401, "unrecognised IP address. Add it at https://app.brevo.com/security/authorised_ips.");
  expect(e.details).toBeUndefined();
  expect(e.message).toMatch(/^Blocked: unrecognised IP address\./);
  expect(e.message).toContain("at https://app.brevo.com/security/authorised_ips (or turn IP blocking off there)");
});

test("an unrecognised-IP refusal with no address after it is still the plain instruction", () => {
  expect(authError(401, "Access refused: unrecognised IP.").message).toMatch(/^Blocked: unrecognised IP address\./);
});
