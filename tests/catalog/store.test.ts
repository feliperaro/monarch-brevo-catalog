import { test, expect, beforeEach } from "vitest";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CatalogStore } from "../../server/catalog/store";
import { computeVisibility } from "../../server/catalog/schema";
import { action, pubBinding, privBinding } from "../fixtures/actions";

let store: CatalogStore;
beforeEach(() => { store = new CatalogStore(mkdtempSync(join(tmpdir(), "cat-")), "brevo"); });
const at = "2026-12-17T00:00:00.000Z";

test("computeVisibility", () => {
  expect(computeVisibility([pubBinding()])).toBe("public");
  expect(computeVisibility([privBinding()])).toBe("private");
  expect(computeVisibility([pubBinding(), privBinding()])).toBe("both");
});

test("upsert merges by id, keeps replay history, merges bindings by kind", async () => {
  const pubOnly = action({ id: "contacts.create", bindings: [pubBinding()] });
  const privOnly = action({ id: "contacts.create", visibility: "private", bindings: [privBinding()] });
  await store.upsertActions([pubOnly]);
  await store.recordReplay("contacts.create", { runId: "r1", at, ok: true, freshAgent: true, verified: true });
  await store.upsertActions([privOnly, pubOnly]);
  const c = await store.load();
  expect(c.actions.filter(a => a.id === "contacts.create")).toHaveLength(1);
  expect(c.actions[0].visibility).toBe("both");
  expect(c.actions[0].bindings.map(b => b.kind)).toEqual(["public", "private"]);
  expect(c.actions[0].replay).toMatchObject({ status: "verified", runs: [{ runId: "r1" }] });
});

test("replay status: verified beats ok; failed only if no ok run; ok-unverified stays untested", async () => {
  await store.upsertActions([action({ id: "a" }), action({ id: "b" }), action({ id: "c" })]);
  await store.recordReplay("a", { runId: "1", at, ok: false, freshAgent: true, verified: false });
  await store.recordReplay("a", { runId: "2", at, ok: true, freshAgent: true, verified: true });
  await store.recordReplay("b", { runId: "3", at, ok: false, freshAgent: true, verified: false });
  await store.recordReplay("c", { runId: "4", at, ok: true, freshAgent: true, verified: false });
  const byId = Object.fromEntries((await store.load()).actions.map(a => [a.id, a.replay.status]));
  expect(byId).toEqual({ a: "verified", b: "failed", c: "untested" });
});

test("recordReplay updates an existing runId instead of duplicating", async () => {
  await store.upsertActions([action({ id: "a" })]);
  await store.recordReplay("a", { runId: "1", at, ok: true, freshAgent: true, verified: false });
  await store.recordReplay("a", { runId: "1", at, ok: true, freshAgent: true, verified: true });
  const a = (await store.load()).actions[0];
  expect(a.replay.runs).toHaveLength(1);
  expect(a.replay.status).toBe("verified");
});

test("captures and replays round-trip", async () => {
  const cap = { id: "cap1", at, pageUrl: "https://app.brevo.com/", request: { method: "GET", url: "https://app.brevo.com/api/x", headers: {} }, response: { status: 200, contentType: "application/json" } };
  await store.saveCapture(cap);
  expect(await store.getCapture("cap1")).toEqual(cap);
  expect(await store.getCapture("nope")).toBeUndefined();
});

test("removeActions deletes the given ids and keeps the rest", async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { CatalogStore } = await import("../../server/catalog/store");
  const { action } = await import("../fixtures/actions");
  const s = new CatalogStore(mkdtempSync(join(tmpdir(), "rm-")), "brevo");
  await s.upsertActions([action({ id: "a" }), action({ id: "b" }), action({ id: "c" })]);
  await s.removeActions(["a", "c", "missing"]);
  expect((await s.load()).actions.map((x) => x.id)).toEqual(["b"]);
});

test("re-detecting a documented action that is also private leaves catalog.json byte-for-byte unchanged", async () => {
  // Detect re-upserts only the public binding; the stored action also has a private one and a finder.
  const both = action({ id: "contactLists.duplicate", visibility: "both", discoveredBy: "recording", bindings: [pubBinding(), privBinding()] });
  await store.upsertActions([both]);
  const file = join(store.dir, "catalog.json");
  const before = readFileSync(file, "utf8");
  await new Promise((r) => setTimeout(r, 5)); // a rewrite would carry a later generatedAt
  await store.upsertActions([action({ id: "contactLists.duplicate", bindings: [pubBinding()] })]);
  expect(readFileSync(file, "utf8")).toBe(before);
});

test("a real change is still written, with a new generatedAt", async () => {
  await store.upsertActions([action({ id: "a" })]);
  const first = (await store.load()).generatedAt;
  await new Promise((r) => setTimeout(r, 5));
  await store.upsertActions([action({ id: "b" })]);
  const c = await store.load();
  expect(c.actions.map((x) => x.id)).toEqual(["a", "b"]);
  expect(c.generatedAt > first).toBe(true);
});
