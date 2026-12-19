import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { writeAtomic } from "./fsutil";

export type Workspace = { product: string; productUrl: string };

/** The team's product, saved when Detect succeeds. Null until then (or when the file is unreadable). */
export function getWorkspace(file: string): Workspace | null {
  try {
    const w = JSON.parse(readFileSync(file, "utf8")) as Partial<Workspace>;
    return typeof w.product === "string" && typeof w.productUrl === "string" ? { product: w.product, productUrl: w.productUrl } : null;
  } catch { return null; }
}

export async function setWorkspace(file: string, w: Workspace): Promise<void> {
  mkdirSync(dirname(file), { recursive: true });
  await writeAtomic(file, JSON.stringify({ product: w.product, productUrl: w.productUrl }, null, 2) + "\n");
}
