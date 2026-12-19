import { test, expect } from "vitest";
import { pickProbeAction, sessionProbe } from "../../server/connect/liveness";
import type { ExecResult } from "../../server/exec/executor";
import { action, privBinding, pubBinding } from "../fixtures/actions";

const read = (over = {}) => privBinding({ method: "GET", pathTemplate: "/lists", inputSchema: { type: "object", properties: {} }, params: [], bodyTemplate: undefined, ...over });
const res = (over: Partial<ExecResult>): ExecResult => ({ ok: true, status: 200, binding: "private", request: { method: "GET", url: "u", headers: {} }, body: {}, truncated: false, ...over });

test("pickProbeAction takes a private GET with no required inputs and no path parameters", () => {
  const picked = pickProbeAction([
    action({ id: "pub.read", verb: "read", bindings: [pubBinding({ method: "GET" })] }),
    action({ id: "priv.write", visibility: "private", bindings: [privBinding()] }),
    action({ id: "priv.needsId", visibility: "private", bindings: [read({ pathTemplate: "/lists/{id}" })] }),
    action({ id: "priv.required", visibility: "private", bindings: [read({ inputSchema: { type: "object", properties: { q: { type: "string" } }, required: ["q"] } })] }),
    action({ id: "priv.ok", visibility: "private", bindings: [read()] }),
  ]);
  expect(picked?.id).toBe("priv.ok");
  expect(pickProbeAction([action({ id: "pub.only" })])).toBeUndefined();
});

test("a SESSION_EXPIRED answer means the session is dead; 200 means alive; a network error is unknown", async () => {
  const actions = [action({ id: "priv.ok", visibility: "private", bindings: [read()] })];
  const answers: ExecResult[] = [
    res({ ok: false, status: 403, error: { code: "SESSION_EXPIRED", message: "x" } }),
    res({}),
    res({ ok: false, status: 0, error: { code: "NETWORK", message: "down" } }),
  ];
  let t = 0;
  const probe = sessionProbe({ exec: async () => answers.shift()!, ttlMs: 60_000, now: () => t });
  expect((await probe.check("brevo", "s1", actions)).alive).toBe(false);
  expect((await probe.check("brevo", "s2", actions)).alive).toBe(true);
  expect((await probe.check("brevo", "s3", actions)).alive).toBeNull();
});

test("the answer is cached for the TTL per session, and a new session is probed at once", async () => {
  const actions = [action({ id: "priv.ok", visibility: "private", bindings: [read()] })];
  let calls = 0, t = 0;
  const probe = sessionProbe({ exec: async () => { calls++; return res({}); }, ttlMs: 60_000, now: () => t });
  await probe.check("brevo", "s1", actions);
  t = 59_000; await probe.check("brevo", "s1", actions);
  expect(calls).toBe(1);
  await probe.check("brevo", "s2", actions);
  expect(calls).toBe(2);
  t = 200_000; await probe.check("brevo", "s2", actions);
  expect(calls).toBe(3);
});

test("with no private read in the catalog the state is unknown and nothing is called", async () => {
  let calls = 0;
  const probe = sessionProbe({ exec: async () => { calls++; return res({}); } });
  expect((await probe.check("brevo", "s1", [action({ id: "pub.only" })])).alive).toBeNull();
  expect(calls).toBe(0);
});

test("two checks at the same time share one call to the product (the status and dashboard routes load together)", async () => {
  const actions = [action({ id: "priv.ok", visibility: "private", bindings: [read()] })];
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const probe = sessionProbe({ exec: async () => { calls++; await gate; return res({}); } });
  const a = probe.check("brevo", "s1", actions), b = probe.check("brevo", "s1", actions);
  release();
  expect((await a).alive).toBe(true);
  expect((await b).alive).toBe(true);
  expect(calls).toBe(1);
});

import { apiKeyProbe, blockedIp } from "../../server/connect/liveness";

test("blockedIp reads the address out of Brevo's unrecognised-IP answer, IPv6 or IPv4", () => {
  expect(blockedIp("The API key was rejected (401): We have detected you are using an unrecognised IP address 2804:7f0:8446:5db2:7c5:2334:e9b7:f8a0. If you performed this action")).toBe("2804:7f0:8446:5db2:7c5:2334:e9b7:f8a0");
  expect(blockedIp("unrecognised IP address 203.0.113.7.")).toBe("203.0.113.7");
  expect(blockedIp("Key not found")).toBeUndefined();
});

test("the API key check reports ok, an unrecognised IP with the address, or a rejected key", async () => {
  const pubRead = action({ id: "account.getAccount", verb: "read", bindings: [pubBinding({ method: "GET", pathTemplate: "/account", inputSchema: { type: "object", properties: {} }, params: [] })] });
  const answers: ExecResult[] = [
    res({ binding: "public" }),
    res({ ok: false, status: 401, binding: "public", error: { code: "AUTH", message: "The API key was rejected (401): unrecognised IP address 2804:7f0::1. Approve it" } }),
    res({ ok: false, status: 401, binding: "public", error: { code: "AUTH", message: "The API key was rejected (401): Key not found" } }),
  ];
  let t = 0;
  const probe = apiKeyProbe({ exec: async () => answers.shift()!, ttlMs: 60_000, now: () => t });
  expect(await probe.check("brevo", "k1", [pubRead])).toMatchObject({ ok: true });
  expect(await probe.check("brevo", "k2", [pubRead])).toMatchObject({ ok: false, ip: "2804:7f0::1" });
  const bad = await probe.check("brevo", "k3", [pubRead]);
  expect(bad).toMatchObject({ ok: false });
  expect(bad.ip).toBeUndefined();
});
