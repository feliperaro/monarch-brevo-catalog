import { test, expect } from "vitest";
import { explorerTools, runExplorer } from "../../server/explore/agent";
import type { LlmClient } from "../../server/llm";

function fakeBrowser(o: { expiredAfter?: number } = {}) {
  let calls = 0;
  return {
    calls: () => calls,
    snapshot: async () => { calls++; return { url: "https://app.x.com/lists", title: "Lists", elements: [{ n: 1, role: "button", name: "New list", tag: "button" }], text: "Lists", tabs: 1 }; },
    screenshot: async () => { calls++; return Buffer.from("jpg"); },
    click: async (n: number) => { calls++; return `now at https://app.x.com/${n}`; },
    fill: async (n: number) => { calls++; return `filled ${n}`; },
    goto: async (u: string) => { calls++; return `now at ${u}`; },
    sessionExpired: () => o.expiredAfter !== undefined && calls > o.expiredAfter,
    close: async () => ({ cookies: [], origins: [] }),
  };
}
const byName = (tools: any[]) => Object.fromEntries(tools.map((t) => [t.name, t]));

test("tools count steps and refuse after session expiry (Review Focus 2)", async () => {
  const st: any = { steps: 0 };
  const t = byName(explorerTools(fakeBrowser({ expiredAfter: 1 }), st, () => {}));
  expect(await t.click.run({ n: 3 })).toMatch(/now at/);
  expect(await t.click.run({ n: 4 })).toMatch(/^SESSION_EXPIRED/);
  expect(st.steps).toBe(2);
  expect(st.expired).toBe(true);
});

test("snapshot lists numbered elements; screenshot returns an image block; finish records the summary", async () => {
  const st: any = { steps: 0 };
  const t = byName(explorerTools(fakeBrowser(), st, () => {}));
  expect(await t.snapshot.run({})).toMatch(/1\. button "New list"/);
  expect((await t.screenshot.run({}))[0]).toMatchObject({ type: "image", source: { type: "base64", media_type: "image/jpeg" } });
  await t.finish.run({ summary: "covered lists" });
  expect(st.finished).toBe("covered lists");
});

const msg = (usage: object = {}) => ({ id: "m", type: "message", role: "assistant", model: "m", stop_reason: "end_turn", usage: { input_tokens: 0, output_tokens: 0, ...usage }, content: [{ type: "text", text: "ok" }] });
function fakeRunnerClient(messages: unknown[]) {
  const runnerCalls: any[] = [];
  const client = {
    beta: { messages: {
      create: async () => { throw new Error("unused"); },
      toolRunner: (p: any) => { runnerCalls.push(p); return { async *[Symbol.asyncIterator]() { for (const m of messages) yield m; }, pushMessages() {} }; },
    } },
    messages: { parse: async () => { throw new Error("unused"); } },
  } as unknown as LlmClient;
  return { client, runnerCalls };
}
const opts = { appOrigin: "https://app.x.com", storageState: { cookies: [], origins: [] }, productDomain: "x.com", loginHosts: ["login.x.com"], headless: true, signal: new AbortController().signal };
const fakeLaunch = (async () => fakeBrowser()) as any;

test("runExplorer stops at the token cap and reports it", async () => {
  const { client } = fakeRunnerClient([msg({ input_tokens: 900_000, output_tokens: 1000 }), msg({ input_tokens: 900_000, output_tokens: 1000 }), msg()]);
  const r = await runExplorer({ ...opts, budget: { maxSteps: 120, maxTokens: 1_500_000 } }, { client, launch: fakeLaunch, onStep: () => {} });
  expect(r.stopped).toBe("tokens");
  expect(r.usage).toEqual({ input: 1_800_000, output: 2000 });
});

test("runner request carries model, effort and fallbacks, no forced tool_choice", async () => {
  const { client, runnerCalls } = fakeRunnerClient([msg()]);
  const r = await runExplorer({ ...opts, budget: { maxSteps: 10, maxTokens: 1_000_000 } }, { client, launch: fakeLaunch, onStep: () => {} });
  expect(r.stopped).toBe("finished");
  expect(runnerCalls[0]).toMatchObject({ model: "claude-opus-5-5", output_config: { effort: "medium" }, fallbacks: "default", betas: ["server-side-fallback-2026-07-01"] });
  expect(runnerCalls[0].tool_choice).toBeUndefined();
  expect(runnerCalls[0].tools.map((t: any) => t.name).sort()).toEqual(["click", "fill", "finish", "goto", "screenshot", "snapshot"]);
});

test("after the budget, a screenshot is still a valid image, with the note as text beside it; the log stays short (review 2)", async () => {
  const st: any = { steps: 0, wrapUp: true };
  const logged: string[] = [];
  const t = byName(explorerTools(fakeBrowser(), st, (m) => logged.push(m)));
  const out = await t.screenshot.run({});
  expect(out[0]).toMatchObject({ type: "image", source: { data: Buffer.from("jpg").toString("base64") } });
  expect(out[1]).toMatchObject({ type: "text", text: expect.stringMatching(/BUDGET REACHED/) });
  expect(logged).toEqual(["screenshot"]);
});

test("a session that expires on the run's last tool call is reported as session_expired (review 2)", async () => {
  const runnerCalls: any[] = [];
  const client = {
    beta: { messages: {
      create: async () => { throw new Error("unused"); },
      toolRunner: (p: any) => { runnerCalls.push(p); return { async *[Symbol.asyncIterator]() { yield msg(); await p.tools.find((x: any) => x.name === "click").run({ n: 1 }); }, pushMessages() {} }; },
    } },
    messages: { parse: async () => { throw new Error("unused"); } },
  } as unknown as LlmClient;
  const launch = (async () => fakeBrowser({ expiredAfter: 0 })) as any;
  const r = await runExplorer({ ...opts, budget: { maxSteps: 10, maxTokens: 1_000_000 } }, { client, launch, onStep: () => {} });
  expect(r.stopped).toBe("session_expired");
});

test("blocked: and refused: lines in a tool answer reach the step log, not only the model", async () => {
  const st: any = { steps: 0 };
  const logged: string[] = [];
  const b = { ...fakeBrowser(), click: async () => "now at https://app.x.com/x\nblocked: send to a real address (POST https://api.x.com/send)\nrefused: delete of an object this run did not create" };
  const t = byName(explorerTools(b, st, (m) => logged.push(m)));
  await t.click.run({ n: 1 });
  expect(logged).toEqual([
    "click 1 → now at https://app.x.com/x",
    "blocked: send to a real address (POST https://api.x.com/send)",
    "refused: delete of an object this run did not create",
  ]);
});
