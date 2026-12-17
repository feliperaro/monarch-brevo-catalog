/**
 * Add the operations a product's Postman collection documents but its OpenAPI specs leave out.
 *   npm run import:postman -- --product brevo --file "<path to the collection .json>" [--base https://api.brevo.com/v3]
 * OpenAPI stays the source of truth: anything the catalog already has from the specs is skipped. Re-running replaces
 * earlier Postman imports. Writes catalog/<product>/POSTMAN_IMPORT.md with what was added and what was skipped, and why.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CatalogStore } from "../server/catalog/store";
import { importPlan, type PostmanCollection } from "../server/discovery/postman";

const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : undefined; };
const product = arg("product") ?? "brevo";
const file = arg("file");
if (!file) { console.error('Usage: npm run import:postman -- --product brevo --file "<collection.json>" [--base <api base url>]'); process.exit(1); }

const collection = JSON.parse(readFileSync(file, "utf8")) as PostmanCollection;
const dir = join("catalog", product);
const store = new CatalogStore(dir, product);
let plan: ReturnType<typeof importPlan>;
try { plan = importPlan((await store.load()).actions, collection, { product, base: arg("base") }); } catch (e) { console.error((e as Error).message); process.exit(1); }
const { actions, skipped, remove, baseUrl } = plan;
await store.removeActions(remove);
await store.upsertActions(actions);

const name = collection.info?.name ?? "Postman collection";
const byReason = new Map<string, typeof skipped>();
for (const s of skipped) byReason.set(s.reason, [...(byReason.get(s.reason) ?? []), s]);
const cell = (s: string) => s.replace(/\|/g, "\\|");
const lines = [
  `# Postman import: ${product}`,
  "",
  `Generated ${new Date().toISOString()} by \`npm run import:postman\` from the collection "${cell(name)}" (base URL ${baseUrl}).`,
  `The collection's requests were compared with the catalog by method and path; only operations the OpenAPI specs do not have were added.`,
  "",
  `- requests read: ${actions.length + skipped.length}`,
  `- added to the catalog: **${actions.length}** (tagged \`postman\`, source type \`postman\`)`,
  ...[...byReason].map(([reason, xs]) => `- skipped, ${reason}: ${xs.length}`),
  "",
  "## Added",
  "",
  "| Action | Request | Verb | Folder |",
  "|---|---|---|---|",
  ...actions.map((a) => `| \`${a.id}\` | ${a.bindings[0].method} ${cell(a.bindings[0].pathTemplate)} | ${a.verb} | ${cell(a.tags[1] ?? "")} |`),
  "",
  "## Skipped as inconsistent",
  "",
  "| Request | Name | Reason |",
  "|---|---|---|",
  ...skipped.filter((s) => !/already in the catalog/.test(s.reason)).map((s) => `| ${cell(s.key)} | ${cell(s.name)} | ${cell(s.reason)} |`),
  "",
];
writeFileSync(join(dir, "POSTMAN_IMPORT.md"), lines.join("\n"));
const total = (await store.load()).actions.length;
console.log(`${name}: added or updated ${actions.length}, removed ${remove.length} earlier, skipped ${skipped.length} (${[...byReason].map(([r, xs]) => `${xs.length} ${r}`).join("; ")}). Catalog now has ${total} actions.`);
