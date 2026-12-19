import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { writeAtomic } from "./fsutil";
import type { AuthMethod } from "./connect/authProbe";

/** methods: what Detect found (API key header, login URL, OAuth): no secrets, so Connect can rebuild its cards after a reload. */
export type Workspace = { product: string; productUrl: string; methods?: AuthMethod[] };
/** Every product Detect has seen (one connection each); `product` is the one the steps work on now. */
type WorkspaceFile = Workspace & { connections?: Record<string, { productUrl: string; methods?: AuthMethod[] }> };

const pick = (product: string, c: { productUrl: string; methods?: AuthMethod[] }): Workspace =>
  ({ product, productUrl: c.productUrl, ...(Array.isArray(c.methods) ? { methods: c.methods } : {}) });

function read(file: string): WorkspaceFile | null {
  try {
    const w = JSON.parse(readFileSync(file, "utf8")) as Partial<WorkspaceFile>;
    return typeof w.product === "string" && typeof w.productUrl === "string" ? (w as WorkspaceFile) : null;
  } catch { return null; }
}

async function write(file: string, w: WorkspaceFile): Promise<void> {
  mkdirSync(dirname(file), { recursive: true });
  await writeAtomic(file, JSON.stringify(w, null, 2) + "\n");
}

/** The product the steps work on, saved when Detect succeeds. Null until then (or when the file is unreadable). */
export function getWorkspace(file: string): Workspace | null {
  const w = read(file);
  return w ? pick(w.product, w) : null;
}

/** Every connection, oldest first; a file from before connections existed lists its one product. */
export function listConnections(file: string): (Workspace & { current: boolean })[] {
  const w = read(file);
  if (!w) return [];
  const all = { ...(w.connections ?? {}), [w.product]: { productUrl: w.productUrl, methods: w.methods } };
  return Object.entries(all).map(([p, c]) => ({ ...pick(p, c), current: p === w.product }));
}

/** Detect saves a product: it becomes the current one, and the others stay listed. */
export async function setWorkspace(file: string, w: Workspace): Promise<void> {
  const old = read(file);
  const connections = { ...(old?.connections ?? {}), ...(old ? { [old.product]: { productUrl: old.productUrl, methods: old.methods } } : {}) };
  connections[w.product] = { productUrl: w.productUrl, ...(w.methods ? { methods: w.methods } : {}) };
  await write(file, { ...pick(w.product, connections[w.product]), connections });
}

/** Make an already-detected product current again. False when it was never detected. */
export async function selectConnection(file: string, product: string): Promise<boolean> {
  const c = listConnections(file).find((x) => x.product === product);
  if (!c) return false;
  await setWorkspace(file, c);
  return true;
}
