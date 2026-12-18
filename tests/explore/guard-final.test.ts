import { test, expect } from "vitest";
import { newGuardState, guardRequest, noteResponse, checkTypedText, type GuardState } from "../../server/explore/guard";

/** Inputs the final review showed getting through the guard. Each must be blocked. */
const s = () => newGuardState("brevo.com", "me@mine.dev");
const H = "https://app.brevo.com";
const allow = (st: GuardState, method: string, path: string, body?: string, navigation?: boolean) =>
  guardRequest({ method, url: H + path, body, navigation }, st).allow;

/** The explorer created list mc-test-x, answered {"id":12}. */
function withOwnList(): GuardState {
  const st = s();
  const create = { method: "POST", url: H + "/api/contacts/lists", body: '{"name":"mc-test-x"}' };
  expect(guardRequest(create, st).allow).toBe(true);
  noteResponse(create, 201, '{"id":12}', st);
  return st;
}

test("C1: an mc-test- value does not make a real object own", () => {
  const st = s();
  expect(allow(st, "PUT", "/api/contacts/7", '{"attributes":{"FIRSTNAME":"mc-test-x","EMAIL":"real@cust.com"}}')).toBe(false);
  expect(allow(st, "PUT", "/api/contacts", "id=7&FIRSTNAME=mc-test-x")).toBe(false);
  expect(allow(st, "POST", "/api/contacts/7/update", '{"FIRSTNAME":"mc-test-x"}')).toBe(false);
  expect(allow(st, "DELETE", "/api/contacts/7?ref=mc-test-")).toBe(false);
  expect(allow(st, "POST", "/api/conversations/messages", '{"visitorId":"v1","text":"mc-test-hello"}')).toBe(false);
  expect(allow(st, "PUT", "/api/account/settings", '{"companyName":"mc-test-x"}')).toBe(false);
});

test("C1: a create with mc-test- data may not carry a real person's email", () => {
  expect(allow(s(), "POST", "/api/contacts", '{"email":"real@cust.com","attributes":{"FIRSTNAME":"mc-test-x"}}')).toBe(false);
  expect(allow(s(), "POST", "/api/contacts", '{"email":"mc-test-x@example.com"}')).toBe(true);
});

test("C2: an own id is tied to its resource, and every id in a request must be own", () => {
  const st = withOwnList();
  expect(allow(st, "DELETE", "/api/contacts/lists/12")).toBe(true);
  expect(allow(st, "DELETE", "/api/templates/12")).toBe(false);
  expect(allow(st, "DELETE", "/api/campaigns/99?limit=12")).toBe(false);
  expect(allow(st, "POST", "/api/contacts/lists/delete", '{"ids":[12,7,8,9]}')).toBe(false);
  expect(allow(st, "POST", "/api/contacts/lists/delete", '{"ids":[12]}')).toBe(true);
});

test("C2: an update's answer never makes a real object own", () => {
  const st = s();
  const upd = { method: "POST", url: H + "/api/contacts/7/update", body: '{"FIRSTNAME":"mc-test-x"}' };
  noteResponse(upd, 200, '{"id":7}', st);
  expect(st.createdIds.has("7")).toBe(false);
  expect(allow(st, "DELETE", "/api/contacts/7")).toBe(false);
});

test("C3: sends only from own campaigns, to exactly TEST_EMAIL, once, never by GET", () => {
  const st = s();
  expect(allow(st, "POST", "/api/campaigns/5/schedule", '{"listIds":[2],"sender":{"email":"me@mine.dev"}}')).toBe(false);
  expect(allow(st, "POST", "/api/campaigns/5/sendTest", '{"emailTo":["me@mine.dev"]}')).toBe(false); // not own
  expect(allow(st, "GET", "/api/campaigns/5/sendNow")).toBe(false);
  const create = { method: "POST", url: H + "/api/campaigns", body: '{"name":"mc-test-c"}' };
  noteResponse(create, 201, '{"id":77}', st);
  expect(allow(st, "POST", "/api/campaigns/77/sendTest", '{"emailTo":["me@mine.dev"],"listIds":[2]}')).toBe(false);
  expect(allow(st, "POST", "/api/campaigns/77/sendTest", '{"sender":{"email":"me@mine.dev"}}')).toBe(false); // no recipient named
  expect(allow(st, "POST", "/api/campaigns/77/sendTest", '{"emailTo":["me@mine.dev"],"sender":{"email":"x@co.io"}}')).toBe(true);
  expect(allow(st, "POST", "/api/campaigns/77/sendTest", '{"emailTo":["me@mine.dev"]}')).toBe(false); // one per run
});

test("C4: telemetry words in a first-party path exempt nothing", () => {
  expect(allow(s(), "DELETE", "/api/smtp/log/real@cust.com")).toBe(false);
  expect(allow(s(), "DELETE", "/api/events/123")).toBe(false);
  expect(allow(s(), "POST", "/api/events", '{"event_name":"x","identifiers":{"email_id":"real@cust.com"}}')).toBe(false);
  expect(guardRequest({ method: "POST", url: "https://rum.brevo.com/collect", body: "{}" }, s()).allow).toBe(true);
});

test("I6: a malformed % never throws, and the request is blocked", () => {
  expect(() => guardRequest({ method: "PUT", url: H + "/api/contacts/7%E0%A4%A", body: "{}" }, s())).not.toThrow();
  expect(allow(s(), "PUT", "/api/contacts/7%E0%A4%A", "{}")).toBe(false);
  expect(allow(s(), "DELETE", "/api/x?q=50%")).toBe(false);
});

test("I7: sign-out by any request, page navigations off the product or to billing, and writes to other sites", () => {
  expect(allow(s(), "GET", "/logout")).toBe(false);
  expect(allow(s(), "GET", "/api/auth/logout")).toBe(false);
  expect(allow(s(), "GET", "/billing/plans", undefined, true)).toBe(false);
  expect(guardRequest({ method: "GET", url: "https://www.sendinblue.com/", navigation: true }, s()).allow).toBe(false);
  expect(guardRequest({ method: "POST", url: "https://api.stripe.com/v1/payment_intents", body: "amount=1" }, s()).allow).toBe(false);
  expect(guardRequest({ method: "GET", url: "https://fonts.gstatic.com/x.woff2" }, s()).allow).toBe(true);
});

test("typed text: every email in it must be a test address", () => {
  expect(checkTypedText("mc-test- , alice@realcustomer.com", { role: "textbox", name: "Recipients" }, s()).allow).toBe(false);
  expect(checkTypedText("mc-test-a@example.com", { role: "textbox", type: "email" }, s()).allow).toBe(true);
});

test("review 2: a 'create' whose body names real objects is a change to them", () => {
  expect(allow(s(), "POST", "/contacts/bulk-update", '{"ids":[101,102,103],"attributes":{"FIRSTNAME":"mc-test-x"}}')).toBe(false);
  expect(allow(s(), "POST", "/lists/add-contacts", '{"listId":55,"emails":["mc-test-1@example.com"]}')).toBe(false);
  expect(allow(s(), "POST", "/api/graphql", '{"query":"mutation{x}","variables":{"name":"mc-test-x"}}')).toBe(false);
  expect(allow(s(), "POST", "/api/contacts/import", '{"name":"mc-test-x"}')).toBe(false);
  expect(allow(s(), "POST", "/api/contacts", '{"email":"mc-test-1@example.com","attributes":{"FIRSTNAME":"mc-test-x"}}')).toBe(true);
});

test("review 2: an id the request itself named never becomes own", () => {
  const st = s();
  noteResponse({ method: "POST", url: H + "/api/lists/copy-from", body: '{"sourceId":55,"name":"mc-test-x"}' }, 200, '{"id":55}', st);
  expect(st.createdIds.has("55")).toBe(false);
});

test("review 2: ids in the body count even when the path names an own object", () => {
  const st = s();
  noteResponse({ method: "POST", url: H + "/api/folders", body: '{"name":"mc-test-f"}' }, 201, '{"id":900}', st);
  expect(allow(st, "POST", "/api/folders/900/move", '{"campaignIds":[11,12]}')).toBe(false);
  expect(allow(st, "PUT", "/api/folders/900", '{"name":"mc-test-g"}')).toBe(true);
});

test("review 2: read words count only as whole path segments", () => {
  expect(allow(s(), "POST", "/account/search-settings", '{"defaultSort":"name"}')).toBe(false);
  expect(allow(s(), "POST", "/segments/filter-update", '{"segmentId":7}')).toBe(false);
  expect(allow(s(), "POST", "/contacts/search", '{"q":"x"}')).toBe(true);
});

test("review 2: an mc-test- email at a real domain is not a test email", () => {
  expect(allow(s(), "POST", "/api/contacts", '{"email":"mc-test-1@gmail.com","name":"mc-test-x"}')).toBe(false);
  expect(checkTypedText("mc-test-1@gmail.com", { role: "textbox", type: "email" }, s()).allow).toBe(false);
});
