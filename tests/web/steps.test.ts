import { test, expect } from "vitest";
import { firstOpenStep, shownHint, stepState } from "../../web/src/steps";
import type { Status } from "../../web/src/api";

const st = (o: { apiKey?: boolean; connected?: boolean; alive?: boolean | null } = {}): Status =>
  ({ apiKey: o.apiKey ?? false, session: { connected: o.connected ?? false, ...(o.alive !== undefined ? { alive: o.alive } : {}) }, anthropic: true, viewerUrl: null });
const cat = (pub: number, priv: number, both: number) => ({ public: pub, private: priv, both });

test("nothing loaded yet: every step is to do, and connect comes first", () => {
  const s = stepState(null, null, null);
  expect([s.connect.state, s.discover.state, s.run.state]).toEqual(["todo", "todo", "todo"]);
  expect(s.connect.hint).toMatch(/connect/i);
  expect(firstOpenStep(s)).toBe("connect");
});

test("connect: done only with the API key and a session the app accepts", () => {
  expect(stepState(st({ apiKey: true, connected: true, alive: true }), null, null).connect.state).toBe("done");
  const expired = stepState(st({ apiKey: true, connected: true, alive: false }), null, null).connect;
  expect(expired.state).toBe("attention");
  expect(expired.hint).toMatch(/expired/i);
  const untested = stepState(st({ apiKey: true, connected: true, alive: null }), null, null).connect;
  expect(untested.state).toBe("attention");
  expect(untested.hint).toMatch(/not tested|sign in/i);
  expect(stepState(st({ apiKey: true, connected: true }), null, null).connect.state).toBe("attention");
  expect(stepState(st(), null, null).connect.state).toBe("todo");
});

test("discover: done once the catalog has private or both actions", () => {
  const pubOnly = stepState(null, cat(339, 0, 0), null).discover;
  expect(pubOnly.state).toBe("todo");
  expect(pubOnly.hint).toMatch(/private/i);
  expect(stepState(null, cat(339, 26, 0), null).discover.state).toBe("done");
  expect(stepState(null, cat(339, 0, 6), null).discover.state).toBe("done");
});

test("run: done after one verified action", () => {
  expect(stepState(null, null, { verified: 0 }).run.state).toBe("todo");
  expect(stepState(null, null, { verified: 1 }).run.state).toBe("done");
});

test("the app opens on the first step that is not done", () => {
  const all = stepState(st({ apiKey: true, connected: true, alive: true }), cat(1, 1, 0), { verified: 1 });
  expect(firstOpenStep(all)).toBe("run");
  expect(firstOpenStep(stepState(st({ apiKey: true, connected: true, alive: true }), cat(1, 0, 0), null))).toBe("discover");
});

test("connect needs attention when Brevo refuses the key from this machine's IP, and the hint names the IP", () => {
  const s = { ...st({ apiKey: true, connected: true, alive: true }), apiKeyCheck: { ok: false, ip: "2804:7f0::1", checkedAt: "t" } } as Status;
  const c = stepState(s, null, null).connect;
  expect(c.state).toBe("attention");
  expect(c.hint).toContain("2804:7f0::1");
  const rejected = { ...st({ apiKey: true, connected: true, alive: true }), apiKeyCheck: { ok: false, checkedAt: "t" } } as Status;
  expect(stepState(rejected, null, null).connect.hint).toMatch(/API key was rejected/i);
});

test("the hint line shows only while a step needs something: a done step repeats nothing", () => {
  const s = stepState(st({ apiKey: true, connected: true, alive: false }), cat(339, 26, 6), null);
  expect(shownHint(s.discover)).toBeNull();
  expect(shownHint(s.connect)).toMatch(/expired/i);
  expect(shownHint(stepState(null, null, null).run)).not.toBeNull();
});
