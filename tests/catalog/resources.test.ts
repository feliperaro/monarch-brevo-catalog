import { test, expect } from "vitest";
import catalog from "../../catalog/brevo/catalog.json";
import type { Action } from "../../server/catalog/schema";
import { verificationEvidence } from "../../server/agent/verify";
import { CatalogIndex } from "../../server/catalog/search";

// On the committed catalog: a write can only be verified by a read of the same resource (server/agent/verify.ts).
const actions = catalog.actions as unknown as Action[];

test("every private-binding write has a read action of the same resource", () => {
  const reads = new Set(actions.filter((a) => a.verb === "read").map((a) => a.resource.toLowerCase()));
  const orphans = actions
    .filter((a) => a.verb !== "read" && a.bindings.some((b) => b.kind === "private"))
    .filter((a) => !reads.has(a.resource.toLowerCase())).map((a) => a.id);
  expect(orphans).toEqual([]);
});

test("a duplicated list is verified by a later read of the lists (brief 03)", () => {
  const dup = actions.find((a) => a.id === "contactLists.duplicate")!;
  for (const readId of ["contacts.getLists", "contactLists.listListsAndSegments", "contactLists.list"]) {
    const read = actions.find((a) => a.id === readId)!;
    expect(verificationEvidence(
      { resource: dup.resource, verb: "create", params: { sourceListId: 3, listName: "mc-test-private-proof", folderId: 1 }, responseBody: { id: 9 } },
      { resource: read.resource, body: { lists: [{ id: 9, name: "mc-test-private-proof" }] }, params: { limit: 50 }, status: 200 },
    ), readId).toBe("mc-test-private-proof");
  }
});

test('searching "duplicate a list" still finds contactLists.duplicate first', () => {
  expect(new CatalogIndex(actions).search("duplicate a list", {})[0].id).toBe("contactLists.duplicate");
});
