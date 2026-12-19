import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { existsSync } from "node:fs";
import { Hono } from "hono";
import { appSecret, bindHost, loadEnv, paths } from "./config";
import { Vault } from "./vault";
import { CatalogStore } from "./catalog/store";
import { createClient } from "./llm";
import { UserStore } from "./auth/users";
import { createApp, anthropicConfigured } from "./app";
import { ActivityLog } from "./activity";
import { bootstrapFromEnv } from "./bootstrap";

loadEnv();
const vault = await Vault.open(paths.vault, appSecret());
const users = await UserStore.open(paths.users);
const activity = await ActivityLog.open(paths.activity);
const stores = new Map<string, CatalogStore>();
const storeFor = (p: string) => { if (!stores.has(p)) stores.set(p, new CatalogStore(paths.catalog(p), p)); return stores.get(p)!; };
const api = createApp({ vault, storeFor, client: anthropicConfigured() ? createClient() : null, anthropicConfigured, users, activity, workspaceFile: paths.workspace, jobLogFile: paths.jobLog });
// PRODUCT_URL / PRODUCT_API_KEY in .env: Detect and store the key on start, without blocking it.
void bootstrapFromEnv({ vault, storeFor, workspaceFile: paths.workspace }, process.env).catch((e) => console.error(`start-up setup failed: ${(e as Error).message}`));

const root = new Hono();
root.route("/", api);
if (existsSync("web/dist")) {
  root.use("/*", serveStatic({ root: "web/dist" }));
  root.get("*", serveStatic({ path: "web/dist/index.html" }));
}
const port = Number(process.env.PORT ?? 5174);
const HOST = bindHost();
serve({ fetch: root.fetch, port, hostname: HOST }, () => console.log(`API on http://${HOST}:${port}${existsSync("web/dist") ? " (serving web/dist)" : ""}`));
