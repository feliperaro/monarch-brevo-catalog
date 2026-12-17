/** Scans every file under catalog/ for secrets: generic patterns plus the actual values in the local vault (if it can be opened). Exit 1 on any finding. */
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { scanForSecrets } from "../server/catalog/redact";
import { Vault } from "../server/vault";
import { appSecret, loadEnv, paths } from "../server/config";

loadEnv();
const roots = process.argv.slice(2).length ? process.argv.slice(2) : [resolve("catalog")];

let known: string[] = [];
try {
  if (existsSync(paths.vault)) known = (await Vault.open(paths.vault, appSecret())).values();
} catch (e) {
  console.warn(`(vault not readable: ${(e as Error).message}; scanning with generic patterns only)`);
}
// storageState is JSON: also check the individual cookie values inside it.
const expanded = known.flatMap((v) => {
  try {
    const j = JSON.parse(v);
    return [v, ...(j.cookies ?? []).map((c: { value: string }) => c.value), ...(j.origins ?? []).flatMap((o: any) => (o.localStorage ?? []).map((x: any) => x.value))];
  } catch { return [v]; }
}).filter((v) => typeof v === "string" && v.length >= 8);

const files: string[] = [];
const walk = (p: string) => {
  if (!existsSync(p)) return;
  if (statSync(p).isDirectory()) for (const f of readdirSync(p)) walk(join(p, f));
  else files.push(p);
};
roots.forEach(walk);

let bad = 0;
for (const f of files) {
  const hits = scanForSecrets(readFileSync(f, "utf8"), expanded);
  if (hits.length) { bad++; console.error(`SECRET? ${f}: ${hits.join(", ")}`); }
}
console.log(`check:secrets scanned ${files.length} files with ${expanded.length} known values: ${bad ? `${bad} FAILED` : "clean"}`);
process.exit(bad ? 1 : 0);
