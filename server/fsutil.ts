import { rename, unlink, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Windows refuses a rename or open for a moment while another handle is on the file. */
export const TRANSIENT = new Set(["EPERM", "EBUSY", "EACCES"]);

export async function retrying<T>(fn: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try { return await fn(); } catch (e) {
      if (i >= 25 || !TRANSIENT.has((e as NodeJS.ErrnoException).code ?? "")) throw e;
      await sleep(5 + i * 4);
    }
  }
}

/** Write to a temp file, then rename over the target: a reader sees the old file or the new one, never half of one. */
export async function writeAtomic(file: string, text: string, opts: { mode?: number } = {}): Promise<void> {
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(tmp, text, opts.mode !== undefined ? { mode: opts.mode } : {});
  try { await retrying(() => rename(tmp, file)); } catch (e) { await unlink(tmp).catch(() => undefined); throw e; }
}
