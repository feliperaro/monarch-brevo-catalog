import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { writeAtomic } from "./fsutil";

/** AES-256-GCM encrypted key/value store for secrets (API keys, session state). Lives under data/ (gitignored). */
/** Vault entries that are configuration, not secrets: kept out of redaction and the secret scan. */
const NOT_SECRET = /:appOrigin$/;

export class Vault {
  private writes: Promise<unknown> = Promise.resolve();
  private constructor(private file: string, private key: Buffer, private map: Record<string, string>) {}

  static async open(file: string, key: Buffer): Promise<Vault> {
    if (key.length !== 32) throw new Error("vault key must be 32 bytes");
    if (!existsSync(file)) return new Vault(file, key, {});
    try {
      const { iv, tag, data } = JSON.parse(await readFile(file, "utf8"));
      const d = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"));
      d.setAuthTag(Buffer.from(tag, "base64"));
      const plain = Buffer.concat([d.update(Buffer.from(data, "base64")), d.final()]).toString("utf8");
      return new Vault(file, key, JSON.parse(plain));
    } catch {
      throw new Error("could not decrypt vault (corrupt file, or APP_SECRET changed?): delete data/vault.enc and reconnect.");
    }
  }

  get(ref: string): string | undefined {
    return this.map[ref];
  }

  has(ref: string): boolean {
    return ref in this.map;
  }

  async set(ref: string, value: string): Promise<void> {
    const before = this.snapshot([ref]);
    this.map[ref] = value;
    await this.persistOrRestore(before, (r) => this.map[r] === value);
  }

  async delete(ref: string): Promise<void> {
    const before = this.snapshot([ref]);
    delete this.map[ref];
    await this.persistOrRestore(before, (r) => !(r in this.map));
  }

  /** Delete every entry whose ref matches; one write. */
  async deleteWhere(match: (ref: string) => boolean): Promise<number> {
    const refs = Object.keys(this.map).filter(match);
    if (!refs.length) return 0;
    const before = this.snapshot(refs);
    for (const r of refs) delete this.map[r];
    await this.persistOrRestore(before, (r) => !(r in this.map));
    return refs.length;
  }

  /** All secret values: used by redaction and the secret scan. */
  values(): string[] {
    return Object.entries(this.map).filter(([k]) => !NOT_SECRET.test(k)).map(([, v]) => v);
  }

  private snapshot(refs: string[]): Map<string, string | undefined> {
    return new Map(refs.map((r) => [r, this.map[r]]));
  }

  /** Persist; if the write fails, undo this change in memory (unless a later change touched the entry) so memory matches the file. */
  private async persistOrRestore(before: Map<string, string | undefined>, stillOurs: (ref: string) => boolean): Promise<void> {
    try {
      await this.queuePersist();
    } catch (e) {
      for (const [r, v] of before) if (stillOurs(r)) { if (v === undefined) delete this.map[r]; else this.map[r] = v; }
      throw e;
    }
  }

  /** One write at a time, each writing the latest map. */
  private queuePersist(): Promise<void> {
    const next = this.writes.then(() => this.persist(), () => this.persist());
    this.writes = next.catch(() => undefined);
    return next;
  }

  private async persist(): Promise<void> {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.key, iv);
    const data = Buffer.concat([c.update(JSON.stringify(this.map), "utf8"), c.final()]);
    const body = JSON.stringify({ iv: iv.toString("base64"), tag: c.getAuthTag().toString("base64"), data: data.toString("base64") });
    await mkdir(dirname(this.file), { recursive: true });
    // Temp file + rename, retried while Windows briefly holds the file (check:secrets or the replay suite reading it).
    await writeAtomic(this.file, body, { mode: 0o600 });
  }
}
