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
  // A parent is never placement: it can be a live automation (review R3).
  expect(allow(s(), "POST", "/folders", { name: "mc-test-sub", parentId: 4 })).toBe(false);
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

// Review of the change above: each request was reproduced getting through, or the explorer's own flow blocked.
const form = (st: GuardState, method: string, path: string, body: string) => guardRequest({ method, url: H + path, body }, st).allow;

test("R1: a POST that updates, moves, renames or merges a real folder is a change", () => {
  expect(allow(s(), "POST", "/lists/folder/update", { folder_id: 1, name: "mc-test-x" })).toBe(false);
  expect(form(s(), "POST", "/folders/update", "folderId=1&name=mc-test-x")).toBe(false);
  expect(allow(s(), "POST", "/folders/move", { folderId: 1, parentId: 2, name: "mc-test-x" })).toBe(false);
  expect(allow(s(), "POST", "/folders/rename", { parent_id: 1, name: "mc-test-x" })).toBe(false);
  expect(allow(s(), "POST", "/folders/merge", { folderId: 1, parentId: 2, name: "mc-test-x" })).toBe(false);
});

test("R2: a test value beside a real folder id does not make the change own", () => {
  expect(allow(s(), "PUT", "/lists/folder-update", { folder_id: 1, name: "Renamed", note: "mc-test-a@example.com" })).toBe(false);
  expect(form(s(), "PUT", "/folders/update", "folderId=1&name=mc-test-a%40example.com")).toBe(false);
  expect(allow(s(), "DELETE", "/lists/folder?folder_id=1&by=mc-test-a@example.com")).toBe(false);
  expect(allow(s(), "DELETE", "/folders/mc-test-x?folderId=1")).toBe(false);
  expect(allow(s(), "PUT", "/folders/update", { folderId: 1, uuid: "mc-test-x", name: "Renamed" })).toBe(false);
});

test("R2: a test email in the body never makes a change to a real object own", () => {
  expect(allow(s(), "PUT", "/account/settings", { companyName: "Hacked", notify: "mc-test-a@example.com" })).toBe(false);
  expect(allow(s(), "PUT", "/lists/update", { name: "Renamed", owner: "mc-test-a@example.com" })).toBe(false);
  // A test contact named by its email in the path is the explorer's own.
  expect(allow(s(), "PUT", "/contacts/mc-test-a@example.com", { attributes: { FIRSTNAME: "mc-test-x" } })).toBe(true);
});

test("R3: a parent is not a place: a create may not attach to a real parent", () => {
  expect(allow(s(), "POST", "/automation/workflows/steps", { parentId: 321, type: "send_email", name: "mc-test-step" })).toBe(false);
  expect(allow(s(), "POST", "/campaigns/duplicate", { parent_id: 77, name: "mc-test-c" })).toBe(false);
});

test("R4: the explorer may rename and delete its own folder by its folder id", () => {
  for (const answer of [{ id: 900 }, { folder_id: 900 }]) {
    const st = s();
    const r = req("POST", "/lists/folder/create", { name: "mc-test-f" });
    expect(guardRequest(r, st).allow).toBe(true);
    noteResponse(r, 201, JSON.stringify(answer), st);
    expect(allow(st, "PUT", "/lists/folder/update", { folder_id: 900, name: "mc-test-f2" }), JSON.stringify(answer)).toBe(true);
    expect(allow(st, "DELETE", "/lists/folder/delete", { folder_id: 900 })).toBe(true);
    expect(allow(st, "DELETE", "/lists/folder/delete", { folder_id: 1 })).toBe(false);
  }
});

test("R5: a wrapper teaches an id only when it is the whole answer, one level deep", () => {
  const st = created({ data: { id: 2, name: "Your first folder" }, list: { id: 123, name: "mc-test-l" } });
  expect(allow(st, "DELETE", "/lists/2")).toBe(false);
  expect(created({ data: { result: { response: { id: 5 } } } }).owned).toEqual([]);
});

test("R6: a create answered by a redirect is reported as a leftover", () => {
  const st = s();
  const r = req("POST", "/lists/create", { name: "mc-test-list-3" });
  noteResponse(r, 302, undefined, st);
  expect(leftovers(st)).toHaveLength(1);
});

test("R7: deleting one own object does not hide another with the same id", () => {
  const st = created({ id: 123 });
  const c = { method: "POST", url: H + "/campaigns", body: JSON.stringify({ name: "mc-test-c" }) };
  expect(guardRequest(c, st).allow).toBe(true);
  noteResponse(c, 201, '{"id":123}', st);
  const del = req("DELETE", "/lists/123");
  noteResponse(del, 204, undefined, st);
  expect(leftovers(st)).toEqual(["123"]);
});

test("R7: removing contacts from its own list does not count as deleting the list", () => {
  const st = created({ id: 124 });
  const r = req("POST", "/lists/124/contacts/remove", { emails: ["mc-test-a@example.com"] });
  expect(guardRequest(r, st).allow).toBe(true);
  noteResponse(r, 200, "{}", st);
  expect(leftovers(st)).toEqual(["124"]);
});
