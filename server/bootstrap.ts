import type { AppDeps } from "./app";
import { refs } from "./connect/session";
import { detectProduct, saveApiKey } from "./connect/setup";

type Env = { PRODUCT_URL?: string; PRODUCT_API_KEY?: string };
export type BootstrapResult = { product: null } | { product: string; apiKey?: "saved" | "unchanged" | "rejected" };

/**
 * On start: PRODUCT_URL runs Detect, and PRODUCT_API_KEY is checked and stored in the vault the way the Connect page's
 * Save does. Nothing here stops the server; problems are logged. The key is never logged.
 */
export async function bootstrapFromEnv(deps: Pick<AppDeps, "vault" | "storeFor" | "fetch" | "probe" | "workspaceFile">, env: Env, log: (m: string) => void = console.log): Promise<BootstrapResult> {
  const url = env.PRODUCT_URL?.trim();
  const key = env.PRODUCT_API_KEY?.trim();
  if (!url) {
    if (key) log("PRODUCT_API_KEY needs PRODUCT_URL in .env (the product's site, such as https://www.example.com): key ignored.");
    return { product: null };
  }
  let product: string;
  try {
    const d = await detectProduct(deps, url);
    product = d.product;
    log(`Detected ${url}: ${d.publicActions} public actions in the catalog.`);
  } catch (e) {
    log(`PRODUCT_URL: could not detect ${url}: ${(e as Error).message}. Use Detect on the Connect page.`);
    return { product: null };
  }
  if (!key) return { product };
  if (deps.vault.get(refs.apiKey(product)) === key) return { product, apiKey: "unchanged" };
  const r = await saveApiKey(deps, product, key);
  if (r.ok) { log(`PRODUCT_API_KEY saved for ${product}${r.validatedWith ? ` (checked with ${r.validatedWith})` : ""}.`); return { product, apiKey: "saved" }; }
  log(`PRODUCT_API_KEY was rejected: ${r.error}`);
  return { product, apiKey: "rejected" };
}
