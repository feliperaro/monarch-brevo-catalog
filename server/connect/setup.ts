import type { AppDeps } from "../app";
import { probeAuth } from "./authProbe";
import { refs } from "./session";
import { openApiToActions } from "../discovery/openapi";
import { executeAction } from "../exec/executor";
import { setWorkspace } from "../workspace";

type SetupDeps = Pick<AppDeps, "vault" | "storeFor" | "fetch" | "probe" | "workspaceFile">;

/** Detect: find the product's public API specs and login page, and add the public actions to its catalog. */
export async function detectProduct(deps: SetupDeps, url: string) {
  const r = await (deps.probe ?? probeAuth)(url, deps.fetch ? { fetch: deps.fetch } : {});
  const actions = r.specs.flatMap((s) => openApiToActions(s, { product: r.product }));
  if (actions.length) await deps.storeFor(r.product).upsertActions(actions);
  if (deps.workspaceFile) await setWorkspace(deps.workspaceFile, { product: r.product, productUrl: url, methods: r.methods });
  return { product: r.product, methods: r.methods, specUrls: r.specUrls, publicActions: actions.length };
}

export type SaveKeyResult = { ok: true; validatedWith: string | null; note?: string } | { ok: false; error: string; ip?: string };

/**
 * Store an API key after checking it with the simplest documented reads: no required params, no path variables. A 403
 * can mean the plan lacks that feature (a valid key), so the next read is tried; a 401, or a 403 on every read tried,
 * rejects the key, and the previous one (if any) is put back.
 */
export async function saveApiKey(deps: SetupDeps, product: string, apiKey: string): Promise<SaveKeyResult> {
  const ref = refs.apiKey(product);
  const previous = deps.vault.get(ref);
  await deps.vault.set(ref, apiKey.trim());
  const catalog = await deps.storeFor(product).load();
  const probes = catalog.actions
    .filter((a) => a.verb === "read")
    .map((a) => ({ a, b: a.bindings.find((b) => b.kind === "public") }))
    .filter((x) => x.b && !x.b.pathTemplate.includes("{") && !(x.b.inputSchema.required ?? []).length)
    .sort((x, y) => x.b!.pathTemplate.length - y.b!.pathTemplate.length)
    .slice(0, 5);
  if (!probes.length) return { ok: true, validatedWith: null, note: "Saved. No parameter-free read action to validate with yet." };
  let last: Awaited<ReturnType<typeof executeAction>> | undefined;
  for (const probe of probes) {
    const r = await executeAction(probe.a, {}, { vault: deps.vault, product, prefer: "public", fetch: deps.fetch });
    last = r;
    if (r.error?.code === "AUTH" && r.status === 403) continue;
    if (r.error?.code === "AUTH") break;
    return { ok: true, validatedWith: probe.a.id, ...(r.ok ? {} : { note: `Saved, but the check call returned ${r.error?.code}: ${r.error?.message}` }) };
  }
  if (previous) await deps.vault.set(ref, previous); else await deps.vault.delete(ref);
  // An IP block names the address to approve: on a first save no key is kept, so Connect's "Approve this IP" panel can't show it.
  const ip = (last!.error!.details as { ip?: string } | undefined)?.ip;
  return ip ? { ok: false, error: `${last!.error!.message} This machine's IP: ${ip}.`, ip } : { ok: false, error: last!.error!.message };
}
