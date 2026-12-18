import { test, expect, beforeAll, afterAll } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { ExplorerBrowser } from "../../server/explore/browser";
import { newGuardState, type GuardState } from "../../server/explore/guard";
import { registrableDomain } from "../../server/config";
import type { RawExchange } from "../../server/discovery/normalize";

let server: Server, base = "", serverSawDelete = false, wsSeen = false, b: ExplorerBrowser, guard: GuardState;
const hits: string[] = [];
const ex: RawExchange[] = [];
const page = (body: string) => `<!doctype html><html><head><meta charset="utf-8"></head><body>${body}</body></html>`;
const LISTS = page(`
  <h1>Listas</h1>
  <input placeholder="Pesquisar">
  <button id="new" onclick="document.getElementById('modal').style.display='block'">Nova lista</button>
  <div id="modal" style="display:none"><input aria-label="Nome da lista" id="name"><button onclick="fetch('/api/lists',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:document.getElementById('name').value})})">Salvar</button></div>
  <table><tr><td>Real list</td><td><button onclick="fetch('/api/lists/1',{method:'DELETE'})">Excluir</button></td></tr></table>
  <a href="/help" target="_blank">Ajuda</a>`);
const LINKS = page(`
  <a href="/r">Atalho</a> <a href="/r2">Atalho duplo</a> <a href="/go">Ir</a> <a href="/logout">Sair</a> <a href="http://elsewhere.test/x">Fora</a>
  <button onclick="window.ws=new WebSocket('ws://'+location.host+'/ws')">Chat</button>
  <button onclick="fetch('/api/auth/logout')">Sair api</button>`);
const rows = Array.from({ length: 200 }, (_, i) => `<button>Linha ${i + 1}</button>`).join("<br>");
const MANY = page(`${rows}<div role="dialog" aria-modal="true" style="position:fixed;inset:0;background:#fff"><p>Excluir?</p><button>Confirmar exclusão</button></div>`);

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = req.url ?? "/";
    if (url === "/api/lists" && req.method === "POST") { res.setHeader("content-type", "application/json"); return res.end('{"id":55}'); }
    if (url === "/api/lists/1" && req.method === "DELETE") { serverSawDelete = true; res.statusCode = 204; return res.end(); }
    if (url.startsWith("/api/contacts/unsubscribe") || url === "/logout" || url === "/api/auth/logout") { hits.push(url); return res.end("done"); }
    const redirect = (to: string) => { res.statusCode = 302; res.setHeader("location", to); return res.end(); };
    if (url === "/r") return redirect("/api/contacts/unsubscribe?id=7");
    if (url === "/r2") return redirect("/r3");
    if (url === "/r3") return redirect("/api/contacts/unsubscribe?id=8");
    if (url === "/go") { res.setHeader("set-cookie", "seen=1; Path=/"); return redirect("/help"); }
    res.setHeader("content-type", "text/html");
    if (url === "/lists") return res.end(LISTS);
    if (url === "/help") return res.end(page("<p>help page</p>"));
    if (url === "/links") return res.end(LINKS);
    if (url === "/many") return res.end(MANY);
    if (url === "/login") return res.end(page('<input type="password" aria-label="Senha">'));
    res.statusCode = 404; res.end("nf");
  });
  server.on("upgrade", (_req, socket) => { wsSeen = true; socket.destroy(); });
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

test("a redirect is checked like the request it leads to (I5)", async () => {
  await b.goto(base + "/links");
  expect(await b.click(await el("Atalho"))).toMatch(/blocked/);
  expect(await b.click(await el("Atalho duplo"))).toMatch(/blocked/);
  expect(hits).toEqual([]);
  expect(await b.click(await el("Ir"))).toBe(`now at ${base}/help`);
  expect((await b.close())!.cookies.map((c) => c.name)).toContain("seen"); // a redirect's cookies are kept
  b = await ExplorerBrowser.launch({ startUrl: base + "/links", storageState: { cookies: [], origins: [] }, headless: true, guard, loginHosts: [new URL(base).host + "/login"], onExchange: (e) => ex.push(e) });
});

test("clicks cannot sign out or leave the product (I7)", async () => {
  await b.goto(base + "/links");
  expect(await b.click(await el("Sair"))).toMatch(/blocked: sign-out/);
  expect(await b.click(await el("Fora"))).toMatch(/blocked/);
  await b.click(await el("Sair api"));
  await new Promise((r) => setTimeout(r, 300));
  expect(hits).toEqual([]);
  expect((await b.snapshot()).url).toBe(base + "/links");
});

test("WebSockets never reach the server (I5)", async () => {
  await b.goto(base + "/links");
  await b.click(await el("Chat"));
  await new Promise((r) => setTimeout(r, 500));
  expect(wsSeen).toBe(false);
});

test("an open modal's buttons are listed even after 150 others, and covered ones are not (I8)", async () => {
  await b.goto(base + "/many");
  const names = (await b.snapshot()).elements.map((e) => e.name);
  expect(names).toContain("Confirmar exclusão");
  expect(names).not.toContain("Linha 1");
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
