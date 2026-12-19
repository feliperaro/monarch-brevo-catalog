import { test, expect, beforeEach } from "vitest";
import { randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp, type AppDeps } from "../server/app";
import { Vault } from "../server/vault";
import { CatalogStore } from "../server/catalog/store";

let app: ReturnType<typeof createApp>, dir: string, deps: AppDeps;
const H = { "content-type": "application/json" };
const productOf = (url: string) => new URL(url).hostname.replace(/^www\./, "").split(".")[0];

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "conn-"));
  const vault = await Vault.open(join(dir, "v.enc"), randomBytes(32));
  const stores = new Map<string, CatalogStore>();
  deps = {
    vault, client: null, anthropicConfigured: () => false, workspaceFile: join(dir, "workspace.json"),
    storeFor: (p) => stores.get(p) ?? (stores.set(p, new CatalogStore(join(dir, "catalog"), p)), stores.get(p)!),
    fetch: (async () => Response.json({})) as typeof fetch,
    probe: async (url) => ({ product: productOf(url), methods: [{ kind: "apiKey", header: "api-key", guidance: "g" }], specUrls: [], specs: [] }),
  };
  app = createApp(deps);
});
const post = (path: string, body: unknown) => app.request(path, { method: "POST", headers: H, body: JSON.stringify(body) });
const list = async () => (await (await app.request("/api/connections")).json()) as { connections: any[] };

test("every product detected is a connection; the last one detected is the current one", async () => {
  await post("/api/probe", { url: "https://www.brevo.com" });
  await post("/api/probe", { url: "https://www.example.com" });
  const { connections } = await list();
  expect(connections.map((c) => [c.product, c.productUrl, c.current])).toEqual([
    ["brevo", "https://www.brevo.com", false],
    ["example", "https://www.example.com", true],
  ]);
  expect(connections[0].methods).toEqual([{ kind: "apiKey", header: "api-key", guidance: "g" }]);
  expect(connections[0].status).toMatchObject({ apiKey: false, session: { connected: false } });
  expect(connections[0].catalog).toEqual({ public: 0, private: 0, both: 0 });
});

test("selecting a connection makes it the workspace again, with its URL and methods", async () => {
  await post("/api/probe", { url: "https://www.brevo.com" });
  await post("/api/probe", { url: "https://www.example.com" });
  expect((await post("/api/connections/select", { product: "brevo" })).status).toBe(200);
  expect(await (await app.request("/api/workspace")).json()).toMatchObject({ product: "brevo", productUrl: "https://www.brevo.com", methods: [{ kind: "apiKey" }] });
  expect((await list()).connections.find((c) => c.current).product).toBe("brevo");
});

test("selecting a product that was never detected is a 404", async () => {
  expect((await post("/api/connections/select", { product: "nope" })).status).toBe(404);
});

test("a workspace file from before connections existed still lists its product", async () => {
  writeFileSync(join(dir, "workspace.json"), JSON.stringify({ product: "brevo", productUrl: "https://www.brevo.com" }));
  expect((await list()).connections.map((c) => [c.product, c.current])).toEqual([["brevo", true]]);
});
