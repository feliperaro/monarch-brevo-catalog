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

type Block = Record<string, unknown>;
const msg = (o: { usage?: object; content?: Block[]; stop?: string } = {}) => ({
  id: "m", type: "message", role: "assistant", model: "m", stop_reason: o.stop ?? (o.content?.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn"),
  usage: { input_tokens: 0, output_tokens: 0, ...o.usage }, content: o.content ?? [{ type: "text", text: "ok" }],
});
const use = (id: string, name: string, input: object = {}) => ({ type: "tool_use", id, name, input });
/** The model, scripted: each create() call returns the next message; every request is recorded (a copy of its messages). */
function fakeClient(script: unknown[]) {
  const calls: any[] = [];
  const client = {
    beta: { messages: { create: async (p: any) => { calls.push({ ...p, messages: structuredClone(p.messages) }); const m = script[calls.length - 1]; if (!m) throw new Error("script ended"); return m; } } },
    messages: { parse: async () => { throw new Error("unused"); } },
  } as unknown as LlmClient;
  return { client, calls };
}
const opts = { appOrigin: "https://app.x.com", storageState: { cookies: [], origins: [] }, productDomain: "x.com", loginHosts: ["login.x.com"], headless: true, signal: new AbortController().signal };
const fakeLaunch = (async () => fakeBrowser()) as any;
const budget = { maxSteps: 10, maxTokens: 1_000_000 };

test("our loop stops at the token cap and reports it", async () => {
  const { client } = fakeClient([
    msg({ usage: { input_tokens: 900_000, output_tokens: 1000 }, content: [use("t1", "snapshot")] }),
    msg({ usage: { input_tokens: 900_000, output_tokens: 1000 }, content: [use("t2", "snapshot")] }),
    msg(),
  ]);
  const r = await runExplorer({ ...opts, budget: { maxSteps: 120, maxTokens: 1_500_000 } }, { client, launch: fakeLaunch, onStep: () => {} });
  expect(r.stopped).toBe("tokens");
  expect(r.usage).toEqual({ input: 1_800_000, output: 2000 });
});

test("each request carries model, effort, fallbacks, caching and the six tool definitions, no forced tool_choice", async () => {
  const { client, calls } = fakeClient([msg()]);
  const r = await runExplorer({ ...opts, budget }, { client, launch: fakeLaunch, onStep: () => {} });
  expect(r.stopped).toBe("finished");
  expect(calls[0]).toMatchObject({ model: "claude-opus-5-5", max_tokens: 16000, output_config: { effort: "medium" }, cache_control: { type: "ephemeral" }, fallbacks: "default", betas: ["server-side-fallback-2026-07-01"] });
  expect(calls[0].system).toMatch(/exploring a signed-in web app/);
  expect(calls[0].tool_choice).toBeUndefined();
  expect(calls[0].tools.map((t: any) => t.name).sort()).toEqual(["click", "fill", "finish", "goto", "screenshot", "snapshot"]);
  const click = calls[0].tools.find((t: any) => t.name === "click");
  expect(click.input_schema).toMatchObject({ type: "object", properties: { n: { type: "integer" } }, required: ["n"] });
  expect(click.run).toBeUndefined();
  expect(click.input_schema.$schema).toBeUndefined();
});

test("our loop runs the tool the model asked for and sends its answer back under the same tool_use id", async () => {
  const { client, calls } = fakeClient([msg({ content: [{ type: "text", text: "looking" }, use("t1", "click", { n: 7 })] }), msg()]);
  const r = await runExplorer({ ...opts, budget }, { client, launch: fakeLaunch, onStep: () => {} });
  expect(r.steps).toBe(1);
  const sent = calls[1].messages;
  expect(sent[0]).toEqual({ role: "user", content: expect.stringMatching(/Explore the signed-in app at https:\/\/app\.x\.com/) });
  expect(sent[1]).toMatchObject({ role: "assistant", content: [{ type: "text" }, { type: "tool_use", id: "t1" }] });
  expect(sent[2]).toEqual({ role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "now at https://app.x.com/7" }] });
});

test("finish ends the run without another model call", async () => {
  const { client, calls } = fakeClient([msg({ content: [use("t1", "finish", { summary: "lists covered" })] })]);
  const steps: string[] = [];
  const r = await runExplorer({ ...opts, budget }, { client, launch: fakeLaunch, onStep: (m) => steps.push(m) });
  expect(r.stopped).toBe("finished");
  expect(calls).toHaveLength(1);
  expect(steps).toContain("finish: lists covered");
});

test("bad tool input goes back to the model as an error and costs no step", async () => {
  const { client, calls } = fakeClient([msg({ content: [use("t1", "click", { n: "seven" })] }), msg()]);
  const r = await runExplorer({ ...opts, budget }, { client, launch: fakeLaunch, onStep: () => {} });
  expect(r.steps).toBe(0);
  expect(calls[1].messages[2].content[0]).toMatchObject({ type: "tool_result", tool_use_id: "t1", is_error: true, content: expect.stringMatching(/invalid input for click/i) });
});

test("a tool that throws goes back to the model as an error; the run goes on", async () => {
  const launch = (async () => ({ ...fakeBrowser(), click: async () => { throw new Error("element 9 is gone"); } })) as any;
  const { client, calls } = fakeClient([msg({ content: [use("t1", "click", { n: 9 })] }), msg()]);
  const r = await runExplorer({ ...opts, budget }, { client, launch, onStep: () => {} });
  expect(r.stopped).toBe("finished");
  expect(calls[1].messages[2].content[0]).toMatchObject({ tool_use_id: "t1", is_error: true, content: expect.stringMatching(/element 9 is gone/) });
});

test("an unknown tool name goes back to the model as an error", async () => {
  const { client, calls } = fakeClient([msg({ content: [use("t1", "type_text", {})] }), msg()]);
  await runExplorer({ ...opts, budget }, { client, launch: fakeLaunch, onStep: () => {} });
  expect(calls[1].messages[2].content[0]).toMatchObject({ is_error: true, content: expect.stringMatching(/unknown tool type_text/i) });
});

test("a refusal stops the run as refused", async () => {
  const { client } = fakeClient([msg({ stop: "refusal", content: [] })]);
  const r = await runExplorer({ ...opts, budget }, { client, launch: fakeLaunch, onStep: () => {} });
  expect(r.stopped).toBe("refused");
});

test("cancel stops before the next model call", async () => {
  const ac = new AbortController();
  const launch = (async () => ({ ...fakeBrowser(), click: async () => { ac.abort(); return "now at x"; } })) as any;
  const { client, calls } = fakeClient([msg({ content: [use("t1", "click", { n: 1 })] }), msg()]);
  const r = await runExplorer({ ...opts, signal: ac.signal, budget }, { client, launch, onStep: () => {} });
  expect(r.stopped).toBe("cancelled");
  expect(calls).toHaveLength(1);
});

test("pause_turn sends the paused reply back as is and keeps going", async () => {
  const { client, calls } = fakeClient([msg({ stop: "pause_turn", content: [{ type: "text", text: "thinking" }] }), msg()]);
  const r = await runExplorer({ ...opts, budget }, { client, launch: fakeLaunch, onStep: () => {} });
  expect(r.stopped).toBe("finished");
  expect(calls).toHaveLength(2);
  expect(calls[1].messages.at(-1)).toMatchObject({ role: "assistant", content: [{ type: "text", text: "thinking" }] });
});

test("the step budget turns on wrap-up, and the cleanup steps above it are the hard stop", async () => {
  const many = Array.from({ length: 60 }, (_, i) => msg({ content: [use(`t${i}`, "snapshot")] }));
  const { client, calls } = fakeClient(many);
  const r = await runExplorer({ ...opts, budget: { maxSteps: 2, maxTokens: 1_000_000 } }, { client, launch: fakeLaunch, onStep: () => {} });
  expect(r.stopped).toBe("steps");
  expect(calls).toHaveLength(2 + 30);
  expect(JSON.stringify(calls[3].messages.at(-1))).toMatch(/BUDGET REACHED/);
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

test("a session that expires on a tool call ends the run as session_expired, with no more model calls (review 2)", async () => {
  const launch = (async () => fakeBrowser({ expiredAfter: 0 })) as any;
  const { client, calls } = fakeClient([msg({ content: [use("t1", "click", { n: 1 })] }), msg()]);
  const r = await runExplorer({ ...opts, budget }, { client, launch, onStep: () => {} });
  expect(r.stopped).toBe("session_expired");
  expect(calls).toHaveLength(1);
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

test("cache reads and cache writes count toward the token budget", async () => {
  const { client } = fakeClient([
    msg({ usage: { input_tokens: 10, cache_read_input_tokens: 800_000, cache_creation_input_tokens: 100_000, output_tokens: 1000 }, content: [use("t1", "snapshot")] }),
    msg({ usage: { input_tokens: 10, cache_read_input_tokens: 800_000, cache_creation_input_tokens: 0, output_tokens: 1000 }, content: [use("t2", "snapshot")] }),
    msg(),
  ]);
  const r = await runExplorer({ ...opts, budget: { maxSteps: 120, maxTokens: 1_500_000 } }, { client, launch: fakeLaunch, onStep: () => {} });
  expect(r.stopped).toBe("tokens");
  expect(r.usage).toEqual({ input: 1_700_020, output: 2000 });
});

test("cancel during the model call runs none of that reply's tools", async () => {
  const ac = new AbortController();
  let clicks = 0;
  const launch = (async () => ({ ...fakeBrowser(), click: async () => { clicks++; return "now at x"; } })) as any;
  const client = { beta: { messages: { create: async () => { ac.abort(); return msg({ content: [use("t1", "click", { n: 1 }), use("t2", "click", { n: 2 })] }); } } }, messages: { parse: async () => { throw new Error("unused"); } } } as unknown as LlmClient;
  const r = await runExplorer({ ...opts, signal: ac.signal, budget }, { client, launch, onStep: () => {} });
  expect(r.stopped).toBe("cancelled");
  expect(clicks).toBe(0);
});

test("a reply cut off at the token limit ends the run and says so in the step log", async () => {
  const { client } = fakeClient([msg({ stop: "max_tokens", content: [{ type: "text", text: "partial" }] })]);
  const steps: string[] = [];
  const r = await runExplorer({ ...opts, budget }, { client, launch: fakeLaunch, onStep: (m) => steps.push(m) });
  expect(r.stopped).toBe("finished");
  expect(steps).toContain("The model's reply hit the token limit; exploration ended.");
});
