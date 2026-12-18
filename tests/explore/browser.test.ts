import { test, expect, beforeAll, afterAll } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { ExplorerBrowser } from "../../server/explore/browser";
import { newGuardState, type GuardState } from "../../server/explore/guard";
import { registrableDomain } from "../../server/config";
import type { RawExchange } from "../../server/discovery/normalize";

let server: Server, base = "", serverSawDelete = false, b: ExplorerBrowser, guard: GuardState;
const ex: RawExchange[] = [];
const page = (body: string) => `<!doctype html><html><body>${body}</body></html>`;
const LISTS = page(`
  <h1>Listas</h1>
  <input placeholder="Pesquisar">
  <button id="new" onclick="document.getElementById('modal').style.display='block'">Nova lista</button>
  <div id="modal" style="display:none"><input aria-label="Nome da lista" id="name"><button onclick="fetch('/api/lists',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:document.getElementById('name').value})})">Salvar</button></div>
  <table><tr><td>Real list</td><td><button onclick="fetch('/api/lists/1',{method:'DELETE'})">Excluir</button></td></tr></table>
  <a href="/help" target="_blank">Ajuda</a>`);

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = req.url ?? "/";
    if (url === "/api/lists" && req.method === "POST") { res.setHeader("content-type", "application/json"); return res.end('{"id":55}'); }
    if (url === "/api/lists/1" && req.method === "DELETE") { serverSawDelete = true; res.statusCode = 204; return res.end(); }
    res.setHeader("content-type", "text/html");
    if (url === "/lists") return res.end(LISTS);
    if (url === "/help") return res.end(page("<p>help page</p>"));
    if (url === "/login") return res.end(page('<input type="password" aria-label="Senha">'));
    res.statusCode = 404; res.end("nf");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  guard = newGuardState(registrableDomain(base));
  b = await ExplorerBrowser.launch({ startUrl: base + "/lists", storageState: { cookies: [], origins: [] }, headless: true, guard, loginHosts: [new URL(base).host + "/login"], onExchange: (e) => ex.push(e) });
}, 60_000);
afterAll(async () => { await b?.close(); await new Promise<void>((r) => server.close(() => r())); });

const el = async (name: string) => (await b.snapshot()).elements.find((e) => e.name === name)!.n;

test("snapshot numbers interactive elements", async () => {
  const s = await b.snapshot();
  expect(s.url).toBe(base + "/lists");
  expect(s.elements.map((e) => e.name)).toEqual(expect.arrayContaining(["Nova lista", "Excluir", "Ajuda"]));
  expect(s.elements.find((e) => e.name === "Nome da lista")).toBeUndefined(); // hidden modal
});

test("fill refuses a non-test value and does not type it", async () => {
  await b.click(await el("Nova lista"));
  const n = await el("Nome da lista");
  expect(await b.fill(n, "Spring")).toMatch(/mc-test-/);
  expect(await b.inputValue(n)).toBe("");
  expect(await b.fill(await el("Pesquisar"), "newsletter")).toMatch(/filled/);
});

test("create with mc-test- is recorded and its id becomes deletable", async () => {
  await b.fill(await el("Nome da lista"), "mc-test-a");
  await b.click(await el("Salvar"));
  await new Promise((r) => setTimeout(r, 300));
  expect(ex.some((e) => e.method === "POST" && e.url.endsWith("/api/lists"))).toBe(true);
  expect(guard.createdIds.has("55")).toBe(true);
});

test("delete of a real row is aborted and reported", async () => {
  expect(await b.click(await el("Excluir"))).toMatch(/blocked: destructive/);
  expect(serverSawDelete).toBe(false);
});

test("new tab becomes the snapshot page (Review Focus 3)", async () => {
  await b.click(await el("Ajuda"));
  expect((await b.snapshot()).url).toBe(base + "/help");
});

test("goto refuses other domains and logout", async () => {
  expect(await b.goto("https://elsewhere.test/")).toMatch(/refused/);
  expect(await b.goto(base + "/logout")).toMatch(/refused/);
});

test("sessionExpired on a login host", async () => {
  expect(b.sessionExpired()).toBe(false);
  await b.goto(base + "/login");
  expect(b.sessionExpired()).toBe(true);
});
