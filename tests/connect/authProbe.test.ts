import { test, expect } from "vitest";
import { readFileSync } from "node:fs";
import { parseLoginOptions, probeAuth } from "../../server/connect/authProbe";

const loginHtml = readFileSync("tests/fixtures/login.html", "utf8");
const mini = JSON.parse(readFileSync("tests/fixtures/openapi-mini.json", "utf8"));
const home = '<a href="https://login.brevo.com/" class="x">Log in</a><a href="/pricing">Pricing</a>';

const fakeFetch = (routes: Record<string, unknown>) => (async (u: string | URL) => {
  const url = String(u);
  if (!(url in routes)) return new Response("nf", { status: 404 });
  const v = routes[url];
  return typeof v === "string" ? new Response(v, { headers: { "content-type": "text/html" } }) : Response.json(v);
}) as typeof fetch;

test("parses login options", () => expect(parseLoginOptions(loginHtml)).toEqual(["password", "google", "apple", "sso"]));

test("probe returns apiKey + webSession for a product with a spec and a login page", async () => {
  const f = fakeFetch({ "https://www.brevo.com/": home, "https://developers.brevo.com/openapi.json": mini });
  let rendered = "";
  const r = await probeAuth("https://www.brevo.com", { fetch: f, renderLogin: async (u) => { rendered = u; return { html: loginHtml, finalUrl: "https://login.brevo.com/" }; } });
  expect(rendered).toBe("https://login.brevo.com/");
  expect(r.product).toBe("brevo");
  expect(r.methods.map((m) => m.kind)).toEqual(["apiKey", "webSession"]);
  expect(r.methods[0]).toMatchObject({ kind: "apiKey", header: "api-key" });
  expect(r.methods[1]).toMatchObject({ kind: "webSession", loginUrl: "https://login.brevo.com/", options: ["password", "google", "apple", "sso"] });
  expect(r.specUrls).toEqual(["https://developers.brevo.com/openapi.json"]);
});

test("oauth2 scheme in spec is listed", async () => {
  const withOauth = { ...mini, components: { ...mini.components, securitySchemes: { ...mini.components.securitySchemes, oauth2: { type: "http", scheme: "bearer", description: "OAuth 2.0 client_credentials" } } } };
  const f = fakeFetch({ "https://www.brevo.com/": home, "https://developers.brevo.com/openapi.json": withOauth });
  const r = await probeAuth("https://www.brevo.com", { fetch: f, renderLogin: async () => ({ html: loginHtml, finalUrl: "https://login.brevo.com/" }) });
  expect(r.methods.map((m) => m.kind)).toEqual(["apiKey", "oauth2", "webSession"]);
});

test("no spec → only webSession; falls back to app.<domain> when no login link; never throws", async () => {
  const f = fakeFetch({ "https://www.nospec.test/": "<p>hi</p>" });
  let rendered = "";
  const r = await probeAuth("https://www.nospec.test", { fetch: f, renderLogin: async (u) => { rendered = u; return { html: "<input type=password>", finalUrl: u }; } });
  expect(rendered).toBe("https://app.nospec.test/");
  expect(r.methods.map((m) => m.kind)).toEqual(["webSession"]);
});

test("render failure still returns a webSession method with no options", async () => {
  const r = await probeAuth("https://www.nospec.test", { fetch: fakeFetch({}), renderLogin: async () => { throw new Error("boom"); } });
  expect(r.methods).toEqual([expect.objectContaining({ kind: "webSession", options: [] })]);
});
