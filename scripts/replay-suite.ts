/**
 * Fresh-agent replay suite: for each selected catalog action, start a NEW chat (fresh agent, catalog tools only),
 * ask it to run that action, and record whether it ran and was verified. Writes catalog/<product>/REPLAY_REPORT.md.
 *
 *   npm run replay:suite -- --product brevo [--visibility private|public|both] [--limit 40] [--writes] [--actions id1,id2] [--binding private]
 *
 * Reads only by default (enforced: any non-read call is refused before it reaches the product). --writes adds create/update
 * actions (test data prefixed "mc-test-"). Deletes, sends and "other" actions are always declined.
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { appSecret, loadEnv, paths } from "../server/config";
import { Vault } from "../server/vault";
import { CatalogStore } from "../server/catalog/store";
import { CatalogIndex } from "../server/catalog/search";
import { createClient } from "../server/llm";
import { executeAction } from "../server/exec/executor";
import { newChat, readsOnly, runAgentTurn } from "../server/agent/loop";
import { estimateCostUsd, type Usage } from "../server/agent/cost";
import { committedVerdict } from "../server/catalog/shape";
import { expandSecrets } from "../server/catalog/redact";
import type { Action, ReplayRun } from "../server/catalog/schema";

loadEnv();
const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : undefined; };
const product = arg("product") ?? "brevo";
const limit = Number(arg("limit") ?? 40);
const writes = process.argv.includes("--writes");
const visibility = arg("visibility") as Action["visibility"] | undefined;
const only = arg("actions")?.split(",");
const binding = arg("binding") as "public" | "private" | undefined;

const vault = await Vault.open(paths.vault, appSecret());
const store = new CatalogStore(paths.catalog(product), product);
const catalog = await store.load();
const index = new CatalogIndex(catalog.actions);
const client = createClient();

const allowed = new Set(writes ? ["read", "create", "update"] : ["read"]);
const rank = (a: Action) => (a.visibility === "public" ? 1 : 0) + (a.replay.status === "untested" ? 0 : 2);
const selected = catalog.actions
  .filter((a) => (only ? only.includes(a.id) : allowed.has(a.verb) && (!visibility || a.visibility === visibility)))
  .sort((a, b) => rank(a) - rank(b))
  .slice(0, only ? undefined : limit);

console.log(`Replaying ${selected.length} actions with fresh agents…`);
const rows: { a: Action; run?: ReplayRun; answer: string; usage: Usage; seconds: number }[] = [];
for (const [i, a] of selected.entries()) {
  const chat = newChat(product);
  let answer = "";
  const b = binding && a.bindings.some((x) => x.kind === binding) ? binding : a.visibility === "private" ? "private" : undefined;
  const prompt = `Using only the catalog, run the action "${a.name}" (action_id ${a.id}${b ? `, binding "${b}"` : ""}). ` +
    `If it needs ids or other inputs, look them up with read actions first, or pick sensible test values. ` +
    `For anything you create, use names prefixed "mc-test-" and emails at example.com. After a write, verify it with a read action. ` +
    `Finish with one line: "RESULT: ok" or "RESULT: failed - <reason>".`;
  const started = Date.now();
  await runAgentTurn(chat, prompt, {
    client, index, store,
    // Without --writes nothing but reads reaches Brevo, whatever the agent decides to call along the way.
    exec: writes ? (x, p, prefer) => executeAction(x, p, { vault, product, prefer }) : readsOnly((x, p, prefer) => executeAction(x, p, { vault, product, prefer })),
    secrets: () => vault.values(),
    approve: async () => false,
    emit: (e) => { if (e.type === "text") answer = e.text; if (e.type === "error") answer = `error: ${e.message}`; },
  });
  const runs = chat.runs.filter((r) => r.actionId === a.id);
  const run = runs.find((r) => r.verifiedBy) ?? runs.find((r) => r.ok) ?? runs.at(-1);
  // The report is committed: it keeps the agent's verdict only, never what it found in the account.
  rows.push({ a, run, answer: committedVerdict(answer, expandSecrets(vault.values())), usage: chat.usage, seconds: (Date.now() - started) / 1000 });
  console.log(`[${i + 1}/${selected.length}] ${a.id}: ${run ? (run.ok ? "ok" : "failed") : "not executed"}${run?.verifiedBy || (run?.ok && a.verb === "read") ? " ✓" : ""}`);
}

/** Success = the action ran and, for a write, a later read verified it. */
function totalsLine(rs: typeof rows): string {
  const ok = rs.filter(({ a, run }) => run?.ok && (a.verb === "read" || run.verifiedBy)).length;
  const u = rs.reduce((t, r) => ({ input: t.input + r.usage.input, output: t.output + r.usage.output, cacheRead: t.cacheRead + r.usage.cacheRead }), { input: 0, output: 0, cacheRead: 0 });
  const secs = rs.reduce((t, r) => t + r.seconds, 0);
  const pct = rs.length ? Math.round((100 * ok) / rs.length) : 0;
  const per = rs.length ? (secs / rs.length).toFixed(1) : "0";
  return `**Totals:** ${ok}/${rs.length} succeeded (${pct}%) · ${u.input + u.cacheRead} tokens in (${u.cacheRead} from cache) / ${u.output} out · est. $${estimateCostUsd(u).toFixed(2)} at the model's rates (Opus 5.5) · ${secs.toFixed(0)} s (${per} s per action)`;
}

const fresh = await store.load();
const status = new Map(fresh.actions.map((a) => [a.id, a.replay.status]));
const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ").slice(0, 140);
const lines = [
  `# Fresh-agent replay report: ${product}`,
  "",
  `Generated ${new Date().toISOString()} by \`npm run replay:suite\`. Each row is a **new chat** whose agent saw only the catalog tools.`,
  "",
  `Catalog: ${fresh.actions.length} actions · verified ${fresh.actions.filter((a) => a.replay.status === "verified").length} · failed ${fresh.actions.filter((a) => a.replay.status === "failed").length}`,
  "",
  "| Action | Visibility | Verb | Binding used | Result | Verified by | Status per binding | Replay run | Captures | tokens in/out | est. $ | seconds | Agent's last line |",
  "|---|---|---|---|---|---|---|---|---|---|---|---|---|",
  ...rows.map(({ a, run, answer, usage, seconds }) => {
    const caps = a.bindings.flatMap((b) => (b.source.type === "capture" ? b.source.captureIds : []));
    return `| ${cell(a.name)} (\`${a.id}\`) | ${a.visibility} | ${a.verb} | ${run?.binding ?? "-"} | ${run ? (run.ok ? "ok" : `failed (${run.response.status})`) : "not executed"} | ${run?.verifiedBy ? `\`${run.verifiedBy.actionId}\`` : run?.ok && a.verb === "read" ? "(read)" : "-"} | ${Object.entries(fresh.actions.find((x) => x.id === a.id)?.replay.byBinding ?? {}).map(([k, v]) => `${k}: ${v}`).join(", ")} | ${run ? `[${run.runId.slice(0, 8)}](replays/${run.runId}.json)` : "-"} | ${caps.map((c) => `[${c.slice(-6)}](captures/${c}.json)`).join(" ") || "-"} | ${usage.input + usage.cacheRead}/${usage.output} | ${estimateCostUsd(usage).toFixed(3)} | ${seconds.toFixed(1)} | ${cell(answer)} |`;
  }),
  "",
  totalsLine(rows),
  "",
  `Status after this run: ${[...status.values()].filter((s) => s === "verified").length} actions verified in total.`,
];
await writeFile(join(paths.catalog(product), "REPLAY_REPORT.md"), lines.join("\n") + "\n");
console.log(`Wrote catalog/${product}/REPLAY_REPORT.md`);
