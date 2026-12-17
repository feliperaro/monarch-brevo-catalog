import { mkdir, open, readFile, readdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import {
  type Action, type Binding, type Capture, type Catalog, type ReplayRef, type ReplayRun,
  CatalogSchema, computeVisibility, replaySummary,
} from "./schema";

const safeId = (id: string) => id.replace(/[^a-zA-Z0-9._-]/g, "_");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Windows refuses a rename or open for a moment while another handle is on the file. */
const TRANSIENT = new Set(["EPERM", "EBUSY", "EACCES"]);

async function retrying<T>(fn: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try { return await fn(); } catch (e) {
      if (i >= 25 || !TRANSIENT.has((e as NodeJS.ErrnoException).code ?? "")) throw e;
      await sleep(5 + i * 4);
    }
  }
}

/** Write to a temp file, then rename over the target: a reader sees the old file or the new one, never half of one. */
async function writeAtomic(file: string, text: string): Promise<void> {
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(tmp, text);
  try { await retrying(() => rename(tmp, file)); } catch (e) { await unlink(tmp).catch(() => undefined); throw e; }
}

const STALE_LOCK_MS = 30_000;
/** Cross-process lock (the server and `npm run replay:suite` both write catalog.json): an exclusive lock file. */
async function withFileLock<T>(lock: string, fn: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try { await (await open(lock, "wx")).close(); break; } catch (e) {
      const code = (e as NodeJS.ErrnoException).code ?? "";
      if (code !== "EEXIST" && !TRANSIENT.has(code)) throw e;
      const age = await stat(lock).then((s) => Date.now() - s.mtimeMs, () => 0);
      if (age > STALE_LOCK_MS) { await unlink(lock).catch(() => undefined); continue; }
      if (i > 1000) throw new Error(`catalog is locked by another process (${lock}). If none is running, delete that file.`);
      await sleep(5 + Math.random() * 15);
    }
  }
  try { return await fn(); } finally { await retrying(() => unlink(lock)).catch(() => undefined); }
}

/** File-backed catalog: catalog.json + captures/<id>.json + replays/<runId>.json. Writes are atomic and serialised, also across processes. */
export class CatalogStore {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(readonly dir: string, readonly product: string) {}

  private get file() { return join(this.dir, "catalog.json"); }

  async load(): Promise<Catalog> {
    if (!existsSync(this.file)) return { product: this.product, generatedAt: new Date(0).toISOString(), actions: [] };
    return CatalogSchema.parse(JSON.parse(await retrying(() => readFile(this.file, "utf8"))));
  }

  /** Read-modify-write under the in-process queue and the cross-process lock file. */
  private locked<T>(fn: () => Promise<T>): Promise<T> {
    const run = async () => { await mkdir(this.dir, { recursive: true }); return withFileLock(this.file + ".lock", fn); };
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async save(c: Catalog): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    c.actions.sort((a, b) => a.id.localeCompare(b.id));
    c.generatedAt = new Date().toISOString();
    await writeAtomic(this.file, JSON.stringify(c, null, 2) + "\n");
  }

  /** Merge by action id. Bindings merge by kind (incoming replaces same kind). Replay history is preserved. */
  upsertActions(incoming: Action[]): Promise<void> {
    return this.locked(async () => {
      const c = await this.load();
      const byId = new Map(c.actions.map((a) => [a.id, a]));
      for (const inc of incoming) {
        const cur = byId.get(inc.id);
        if (!cur) {
          byId.set(inc.id, { ...inc, visibility: computeVisibility(inc.bindings), replay: replaySummary(inc.bindings, inc.replay.runs) });
          continue;
        }
        const bindings: Binding[] = [...cur.bindings];
        for (const b of inc.bindings) {
          const i = bindings.findIndex((x) => x.kind === b.kind);
          if (i >= 0) bindings[i] = b; else bindings.push(b);
        }
        bindings.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "public" ? -1 : 1));
        // Keep the public name/description when the public binding exists (documented wording).
        const keepCur = cur.bindings.some((b) => b.kind === "public") && !inc.bindings.some((b) => b.kind === "public");
        const meta = keepCur ? cur : inc;
        const runs = cur.replay.runs;
        byId.set(inc.id, {
          ...meta, tags: [...new Set([...cur.tags, ...inc.tags])], bindings,
          visibility: computeVisibility(bindings), replay: replaySummary(bindings, runs),
        });
      }
      c.actions = [...byId.values()];
      await this.save(c);
    });
  }

  recordReplay(actionId: string, ref: ReplayRef): Promise<void> {
    return this.locked(async () => {
      const c = await this.load();
      const a = c.actions.find((x) => x.id === actionId);
      if (!a) return;
      const i = a.replay.runs.findIndex((r) => r.runId === ref.runId);
      if (i >= 0) a.replay.runs[i] = ref; else a.replay.runs.push(ref);
      a.replay = replaySummary(a.bindings, a.replay.runs);
      await this.save(c);
    });
  }

  async saveCapture(cap: Capture): Promise<void> {
    await mkdir(join(this.dir, "captures"), { recursive: true });
    await writeAtomic(join(this.dir, "captures", `${safeId(cap.id)}.json`), JSON.stringify(cap, null, 2) + "\n");
  }

  async getCapture(id: string): Promise<Capture | undefined> {
    const f = join(this.dir, "captures", `${safeId(id)}.json`);
    return existsSync(f) ? JSON.parse(await readFile(f, "utf8")) : undefined;
  }

  async saveReplay(run: ReplayRun): Promise<void> {
    await mkdir(join(this.dir, "replays"), { recursive: true });
    await writeAtomic(join(this.dir, "replays", `${safeId(run.runId)}.json`), JSON.stringify(run, null, 2) + "\n");
  }

  async getReplay(runId: string): Promise<ReplayRun | undefined> {
    const f = join(this.dir, "replays", `${safeId(runId)}.json`);
    return existsSync(f) ? JSON.parse(await readFile(f, "utf8")) : undefined;
  }

  async listReplays(): Promise<ReplayRun[]> {
    const d = join(this.dir, "replays");
    if (!existsSync(d)) return [];
    const files = (await readdir(d)).filter((f) => f.endsWith(".json"));
    return Promise.all(files.map(async (f) => JSON.parse(await readFile(join(d, f), "utf8"))));
  }
}
