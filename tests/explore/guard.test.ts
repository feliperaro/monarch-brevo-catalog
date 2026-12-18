import { test, expect } from "vitest";
import { newGuardState, guardRequest, noteResponse, checkTypedText, leftovers } from "../../server/explore/guard";

const s = () => newGuardState("brevo.com", "me@mine.dev");

test("third-party and telemetry pass", () => {
  expect(guardRequest({ method: "POST", url: "https://api.amplitude.com/2/httpapi", body: "{}" }, s())).toEqual({ allow: true });
  expect(guardRequest({ method: "POST", url: "https://metrics.brevo.com/collect", body: "{}" }, s())).toEqual({ allow: true });
});

test("destructive GET on a real object is blocked (Review Focus 1)", () => {
  const st = s();
  expect(guardRequest({ method: "GET", url: "https://contacts-api.brevo.com/contact/unsubscribe?id=7" }, st).allow).toBe(false);
  expect(st.blocked).toHaveLength(1);
});

test("plain reads pass", () => {
  expect(guardRequest({ method: "GET", url: "https://contacts-api.brevo.com/contact/backend/settings" }, s()).allow).toBe(true);
});

test("create needs mc-test-, then its id may be renamed and deleted", () => {
  const st = s();
  expect(guardRequest({ method: "POST", url: "https://contacts-api.brevo.com/lists", body: '{"name":"Spring"}' }, st).allow).toBe(false);
  const create = { method: "POST", url: "https://contacts-api.brevo.com/lists", body: '{"name":"mc-test-a"}' };
  expect(guardRequest(create, st).allow).toBe(true);
  noteResponse(create, 201, '{"id":991}', st);
  expect(guardRequest({ method: "PUT", url: "https://contacts-api.brevo.com/lists/991", body: '{"name":"x"}' }, st).allow).toBe(true);
  expect(guardRequest({ method: "PUT", url: "https://contacts-api.brevo.com/lists/12", body: '{"name":"x"}' }, st).allow).toBe(false);
  expect(leftovers(st)).toEqual(["991"]);
  const del = { method: "DELETE", url: "https://contacts-api.brevo.com/lists/991" };
  expect(guardRequest(del, st).allow).toBe(true);
  noteResponse(del, 204, undefined, st);
  expect(leftovers(st)).toEqual([]);
});

test("a delete of a real object is blocked even with a body", () => {
  expect(guardRequest({ method: "POST", url: "https://contacts-api.brevo.com/lists/delete", body: '{"ids":[12]}' }, s()).allow).toBe(false);
});

test("send only to TEST_EMAIL, alone, from an own campaign", () => {
  const st = s();
  noteResponse({ method: "POST", url: "https://campaign-api.brevo.com/campaign", body: '{"name":"mc-test-c"}' }, 201, '{"id":5}', st);
  expect(guardRequest({ method: "POST", url: "https://campaign-api.brevo.com/campaign/5/sendTest", body: '{"emails":["me@mine.dev","x@acme.io"]}' }, st).allow).toBe(false);
  expect(guardRequest({ method: "POST", url: "https://campaign-api.brevo.com/campaign/5/sendTest", body: '{"emails":["me@mine.dev"]}' }, st).allow).toBe(true);
  const none = newGuardState("brevo.com");
  const d = guardRequest({ method: "POST", url: "https://campaign-api.brevo.com/campaign/5/send", body: "{}" }, none);
  expect(d).toEqual({ allow: false, reason: expect.stringMatching(/TEST_EMAIL/) });
});

test("read-like POST passes", () => {
  expect(guardRequest({ method: "POST", url: "https://segments-api.brevo.com/segment/query", body: "{}" }, s()).allow).toBe(true);
});

test("typed text rule", () => {
  expect(checkTypedText("Spring sale", { role: "textbox", name: "Nome da lista" }, s()).allow).toBe(false);
  expect(checkTypedText("mc-test-spring", { role: "textbox" }, s()).allow).toBe(true);
  expect(checkTypedText("newsletter", { role: "textbox", placeholder: "Pesquisar" }, s()).allow).toBe(true);
  expect(checkTypedText("newsletter", { role: "searchbox" }, s()).allow).toBe(true);
  expect(checkTypedText("me@mine.dev", { role: "textbox", type: "email" }, s()).allow).toBe(true);
});

test("creating a list is not a read-like POST", () => {
  expect(guardRequest({ method: "POST", url: "https://contacts-api.brevo.com/contacts/lists", body: '{"name":"Spring"}' }, s()).allow).toBe(false);
});

test("ids a create points to (folderId, the copied source) never become deletable", () => {
  const st = s();
  const dup = { method: "POST", url: "https://campaign-api.brevo.com/campaigns/55/duplicate", body: '{"name":"mc-test-copy"}' };
  noteResponse(dup, 201, '{"id":77,"folderId":3,"source":{"id":55}}', st);
  expect([...st.createdIds]).toEqual(["77"]);
  expect(guardRequest({ method: "DELETE", url: "https://campaign-api.brevo.com/campaigns/55" }, st).allow).toBe(false);
});
