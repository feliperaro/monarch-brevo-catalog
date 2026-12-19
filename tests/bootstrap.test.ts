import { test, expect, beforeEach } from "vitest";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AppDeps } from "../server/app";
import { bootstrapFromEnv } from "../server/bootstrap";
import { Vault } from "../server/vault";
import { CatalogStore } from "../server/catalog/store";

const mini = JSON.parse(readFileSync("tests/fixtures/openapi-mini.json", "utf8"));
const KEY = "xkeysib-0123456789abcdef0123456789abcdef-XYZ";

let deps: AppDeps, vault: Vault, store: CatalogStore, status: number, logs: string[];
beforeEach(async () => {
  const dir = mkdtempSync(join(tmpdir(), "boot-"));
  vault = await Vault.open(join(dir, "v.enc"), randomBytes(32));
  store = new CatalogStore(join(dir, "catalog"), "brevo");
  status = 200; logs = [];
  deps = {
    vault, storeFor: () => store, client: null, anthropicConfigured: () => false,
    fetch: (async () => Response.json({ lists: [] }, { status })) as typeof fetch,
    probe: async () => ({ product: "brevo", methods: [{ kind: "apiKey", header: "api-key", guidance: "g" }], specUrls: ["u"], specs: [mini] }),
  };
});
const log = (m: string) => logs.push(m);

test("PRODUCT_URL detects the product and PRODUCT_API_KEY is validated and stored", async () => {
  const r = await bootstrapFromEnv(deps, { PRODUCT_URL: "https://www.brevo.com", PRODUCT_API_KEY: KEY }, log);
  expect(r).toEqual({ product: "brevo", apiKey: "saved" });
  expect((await store.load()).actions.length).toBe(5);
  expect(vault.get("brevo:apiKey")).toBe(KEY);
  expect(logs.join("\n")).not.toContain(KEY);
});

test("the same key already in the vault is not checked again", async () => {
  await vault.set("brevo:apiKey", KEY);
  status = 401;
  expect(await bootstrapFromEnv(deps, { PRODUCT_URL: "https://www.brevo.com", PRODUCT_API_KEY: KEY }, log)).toEqual({ product: "brevo", apiKey: "unchanged" });
});

test("a rejected key is not stored and the start goes on with a warning", async () => {
  status = 401;
  const r = await bootstrapFromEnv(deps, { PRODUCT_URL: "https://www.brevo.com", PRODUCT_API_KEY: KEY }, log);
  expect(r).toEqual({ product: "brevo", apiKey: "rejected" });
  expect(vault.get("brevo:apiKey")).toBeUndefined();
  expect(logs.join("\n")).toMatch(/PRODUCT_API_KEY was rejected/);
  expect(logs.join("\n")).not.toContain(KEY);
});

test("nothing set: nothing happens; a key without a URL is ignored with a warning", async () => {
  expect(await bootstrapFromEnv(deps, {}, log)).toEqual({ product: null });
  expect(await bootstrapFromEnv(deps, { PRODUCT_API_KEY: KEY }, log)).toEqual({ product: null });
  expect(logs.join("\n")).toMatch(/PRODUCT_API_KEY needs PRODUCT_URL/);
});

test("a detection failure does not stop the server", async () => {
  deps.probe = async () => { throw new Error("offline"); };
  const r = await bootstrapFromEnv(deps, { PRODUCT_URL: "https://www.brevo.com", PRODUCT_API_KEY: KEY }, log);
  expect(r).toEqual({ product: null });
  expect(logs.join("\n")).toMatch(/could not detect https:\/\/www.brevo.com: offline/);
});
