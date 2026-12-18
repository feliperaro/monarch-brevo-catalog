import { test, expect, beforeAll, afterAll } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { crawl } from "../../server/discovery/crawler";
import type { RawExchange } from "../../server/discovery/normalize";

let server: Server;
let base = "";
let logoutHit = false;
const page = (body: string) => `<!doctype html><html><body>${body}</body></html>`;

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = req.url ?? "/";
    if (url === "/api/lists") { res.setHeader("content-type", "application/json"); return res.end('{"lists":[{"id":1,"name":"Newsletter"}]}'); }
    if (url === "/api/save" && req.method === "POST") { res.setHeader("content-type", "application/json"); return res.end('{"ok":true}'); }
    res.setHeader("content-type", "text/html");
    if (url === "/") return res.end(page('<a href="/lists">Lists</a> <a href="/logout">Log out</a> <a href="https://elsewhere.test/">ext</a>'));
    if (url === "/lists") return res.end(page('<a href="/lists/1">One</a><script>fetch("/api/lists").then(r=>r.json())</script>'));
    if (url === "/lists/1") return res.end(page("<p>detail</p>"));
    if (url === "/logout") { logoutHit = true; return res.end(page("bye")); }
    res.statusCode = 404; res.end("nf");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

test("crawler visits same-origin links, skips logout and external, records xhr with bodies", async () => {
  const pages: string[] = [];
  const ex: RawExchange[] = [];
  await crawl({ startUrl: base + "/", storageState: { cookies: [], origins: [] }, maxPages: 10, headless: true, onPage: (u) => pages.push(u), onExchange: (e) => ex.push(e) });
  expect(pages).toEqual([base + "/", base + "/lists", base + "/lists/1"]);
  expect(logoutHit).toBe(false);
  const api = ex.find((e) => e.url === base + "/api/lists")!;
  expect(api).toMatchObject({ method: "GET", status: 200, resourceType: "fetch", pageUrl: base + "/lists" });
  expect(api.responseBody).toContain("Newsletter");
  expect(api.responseHeaders["content-type"]).toBe("application/json");
}, 90_000);

test("crawler respects maxPages and abort", async () => {
  const pages: string[] = [];
  await crawl({ startUrl: base + "/", storageState: { cookies: [], origins: [] }, maxPages: 1, headless: true, onPage: (u) => pages.push(u), onExchange: () => {} });
  expect(pages).toHaveLength(1);
  const ac = new AbortController(); ac.abort();
  const none: string[] = [];
  await crawl({ startUrl: base + "/", storageState: { cookies: [], origins: [] }, maxPages: 5, headless: true, onPage: (u) => none.push(u), onExchange: () => {}, signal: ac.signal });
  expect(none).toHaveLength(0);
}, 90_000);
