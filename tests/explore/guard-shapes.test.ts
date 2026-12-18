import { test, expect } from "vitest";
import { newGuardState, guardRequest, noteResponse, leftovers, type GuardState } from "../../server/explore/guard";

/**
 * Request shapes read from Brevo's web-app bundles (contacts app, 2026-12-17): lists live in folders, a rename is
 * PUT /lists/update with the id in the body, a delete is DELETE /lists/{id}. Every loosening keeps the real-object case
 * blocked beside it.
 */
const H = "https://contacts-api-v2.brevo.com";
const s = () => newGuardState("brevo.com", "me@mine.dev");
const req = (method: string, path: string, body?: object) => ({ method, url: H + path, body: body && JSON.stringify(body) });
const allow = (st: GuardState, method: string, path: string, body?: object) => guardRequest(req(method, path, body), st).allow;

/** The explorer creates mc-test-list-1 in the real folder 1; Brevo answers with `answer`. */
function created(answer: object, createBody: object = { name: "mc-test-list-1", folder_id: 1 }): GuardState {
  const st = s();
  const r = req("POST", "/lists/create", createBody);
  expect(guardRequest(r, st).allow).toBe(true);
  noteResponse(r, 201, JSON.stringify(answer), st);
  return st;
}

test("a create may place its new object in a real folder", () => {
  expect(allow(s(), "POST", "/lists/create", { name: "mc-test-list-1", folder_id: 1 })).toBe(true);
  expect(allow(s(), "POST", "/lists/create", { name: "mc-test-list-1", folderId: 1 })).toBe(true);
  expect(allow(s(), "POST", "/folders", { name: "mc-test-sub", parentId: 4 })).toBe(true);
  // A real list is still not a place: adding to it changes it.
  expect(allow(s(), "POST", "/contacts/add-contact", { email: "mc-test-a@example.com", listIds: [55] })).toBe(false);
  expect(allow(s(), "POST", "/lists/create", { name: "mc-test-list-1", folder_id: 1, list_id: 55 })).toBe(false);
});

test("the folder 1 the create named is not recorded as the explorer's own", () => {
  const st = created({ id: 123, folder_id: 1 });
  expect(st.owned.map((o) => o.id)).toEqual(["123"]);
  expect(allow(st, "DELETE", "/lists/1")).toBe(false);
  expect(allow(st, "DELETE", "/lists/folder/1")).toBe(false);
});

test("a rename of its own list may carry the folder it sits in", () => {
  const st = created({ id: 123 });
  expect(allow(st, "PUT", "/lists/update", { id: 123, name: "mc-test-list-1b", folder_id: 1 })).toBe(true);
  expect(allow(st, "PUT", "/lists/update", { id: 77, name: "mc-test-list-1b", folder_id: 1 })).toBe(false);
});

test("a folder id alone never makes a change own", () => {
  const st = created({ id: 123 });
  expect(allow(st, "PUT", "/lists/folder-update", { folder_id: 1, name: "mc-test-x" })).toBe(false);
  expect(allow(st, "PUT", "/lists/folder-update", { folderId: 1, name: "mc-test-x" })).toBe(false);
  expect(allow(st, "PUT", "/lists/update?folder_id=1", { name: "mc-test-x" })).toBe(false);
  expect(allow(st, "DELETE", "/lists/folder/1", { folder_id: 1 })).toBe(false);
});

test("a create's id is learnt from a key named after the collection", () => {
  for (const answer of [{ list_id: 123 }, { listId: 123 }, { data: { id: 123 } }, { result: { list_id: 123, folder_id: 1 } }]) {
    const st = created(answer);
    expect(st.owned.map((o) => o.id), JSON.stringify(answer)).toEqual(["123"]);
    expect(allow(st, "DELETE", "/lists/123")).toBe(true);
    expect(allow(st, "DELETE", "/lists/1")).toBe(false);
  }
});

test("another key's id in a create's answer is not learnt", () => {
  const st = created({ folder_id: 1, contact_id: 9, data: { folderId: 1 } });
  expect(st.owned).toEqual([]);
  expect(allow(st, "DELETE", "/lists/1")).toBe(false);
  expect(allow(st, "DELETE", "/contacts/9")).toBe(false);
});

test("a create whose answer holds no id is reported as a leftover", () => {
  const st = created({ success: true });
  expect(st.owned).toEqual([]);
  expect(leftovers(st)).toEqual(["an object created by POST contacts-api-v2.brevo.com/lists/create (no id in the answer: check by hand)"]);
  const empty = s();
  const r = req("POST", "/lists/create", { name: "mc-test-list-2" });
  noteResponse(r, 204, undefined, empty);
  expect(leftovers(empty)).toHaveLength(1);
});

test("a create that is deleted again leaves nothing", () => {
  const st = created({ id: 123 });
  const del = req("DELETE", "/lists/123");
  expect(guardRequest(del, st).allow).toBe(true);
  noteResponse(del, 204, undefined, st);
  expect(leftovers(st)).toEqual([]);
});
