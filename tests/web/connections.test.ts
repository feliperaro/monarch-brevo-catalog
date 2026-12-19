import { test, expect } from "vitest";
import { connectionSummary, displayName, methodSource } from "../../web/src/connections";
import type { Status } from "../../web/src/api";

const st = (o: Partial<Status> & { session?: Status["session"] }): Status => ({ apiKey: false, session: { connected: false }, anthropic: true, viewerUrl: null, ...o });

test("a connection row says, per door, whether it works", () => {
  expect(connectionSummary(st({ apiKey: true, apiKeyCheck: { ok: true, checkedAt: "t" }, session: { connected: true, alive: true } })))
    .toEqual({ public: { mark: "done", text: "API key working" }, private: { mark: "done", text: "Signed in" } });
  expect(connectionSummary(st({ apiKey: true, apiKeyCheck: { ok: false, ip: "1.2.3.4", checkedAt: "t" }, session: { connected: true, alive: false } })))
    .toEqual({ public: { mark: "attention", text: "API key refused from this IP" }, private: { mark: "attention", text: "Sign-in expired" } });
  expect(connectionSummary(st({})))
    .toEqual({ public: { mark: "todo", text: "Add an API key" }, private: { mark: "todo", text: "Sign in to run" } });
  expect(connectionSummary(null).public.mark).toBe("todo");
  expect(connectionSummary(st({ session: { connected: true } })).private).toEqual({ mark: "todo", text: "Signed in, not tested yet" });
});

test("names and where each method was found", () => {
  expect(displayName("brevo")).toBe("Brevo");
  expect(methodSource({ kind: "apiKey", header: "api-key", guidance: "" })).toMatch(/OpenAPI spec/);
  expect(methodSource({ kind: "webSession", loginUrl: "https://login.brevo.com/", options: [], guidance: "" })).toMatch(/login page/);
});
