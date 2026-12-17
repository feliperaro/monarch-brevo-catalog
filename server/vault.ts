import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname } from "node:path";

/** AES-256-GCM encrypted key/value store for secrets (API keys, session state). Lives under data/ (gitignored). */
export class Vault {
  private constructor(private file: string, private key: Buffer, private map: Record<string, string>) {}

  static async open(file: string, key: Buffer): Promise<Vault> {
    if (key.length !== 32) throw new Error("vault key must be 32 bytes");
    if (!existsSync(file)) return new Vault(file, key, {});
    const { iv, tag, data } = JSON.parse(await readFile(file, "utf8"));
    try {
      const d = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"));
      d.setAuthTag(Buffer.from(tag, "base64"));
      const plain = Buffer.concat([d.update(Buffer.from(data, "base64")), d.final()]).toString("utf8");
      return new Vault(file, key, JSON.parse(plain));
    } catch {
      throw new Error("could not decrypt vault: APP_SECRET changed? Delete data/vault.enc and reconnect.");
    }
  }

  get(ref: string): string | undefined {
    return this.map[ref];
  }

  has(ref: string): boolean {
    return ref in this.map;
  }

  async set(ref: string, value: string): Promise<void> {
    this.map[ref] = value;
    await this.persist();
  }

  async delete(ref: string): Promise<void> {
    delete this.map[ref];
    await this.persist();
  }

  /** All secret values: used by redaction and the secret scan. */
  values(): string[] {
    return Object.values(this.map);
  }

  private async persist(): Promise<void> {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.key, iv);
    const data = Buffer.concat([c.update(JSON.stringify(this.map), "utf8"), c.final()]);
    const body = JSON.stringify({ iv: iv.toString("base64"), tag: c.getAuthTag().toString("base64"), data: data.toString("base64") });
    await mkdir(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, body, { mode: 0o600 });
    await rename(tmp, this.file);
  }
}
