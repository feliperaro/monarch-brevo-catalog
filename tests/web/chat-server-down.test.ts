import { test, expect, vi, afterEach } from "vitest";
import type { AgentEvent } from "../../web/src/api";

afterEach(() => vi.unstubAllGlobals());

const send = async () => {
  const { sendChat } = await import("../../web/src/api");
  const events: AgentEvent[] = [];
  await sendChat("c1", "hi", (e) => events.push(e));
  return events;
};
const DOWN = "The app's server didn't answer. Check the terminal running npm run dev, then try again.";

test("a chat message sent while the server is down says so, for a 5xx and for a failed fetch", async () => {
  vi.stubGlobal("fetch", async () => new Response("", { status: 502 }));
  expect(await send()).toEqual([{ type: "error", message: "The app's server didn't answer (HTTP 502). Check the terminal running npm run dev, then try again." }]);
  vi.stubGlobal("fetch", async () => { throw new TypeError("Failed to fetch"); });
  expect(await send()).toEqual([{ type: "error", message: DOWN }]);
});

test("a chat stream cut by a restart says so instead of going silent", async () => {
  let n = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      if (n++ === 0) c.enqueue(new TextEncoder().encode('data: {"type":"text","text":"working"}\n\n'));
      else c.error(new TypeError("network error"));
    },
  });
  vi.stubGlobal("fetch", async () => new Response(body, { status: 200 }));
  const events = await send();
  expect(events[0]).toEqual({ type: "text", text: "working" });
  expect(events.at(-1)).toEqual({ type: "error", message: DOWN });
});

test("a chat error the server explains keeps the server's text", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ error: "chat not found" }, { status: 404 }));
  expect(await send()).toEqual([{ type: "error", message: "chat not found" }]);
});

const streamOf = (text: string) => new Response(new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new TextEncoder().encode(text)); c.close(); } }), { status: 200 });

test("a chat stream that ends without done or error says the server stopped answering", async () => {
  vi.stubGlobal("fetch", async () => streamOf('data: {"type":"text","text":"working"}\n\n'));
  const events = await send();
  expect(events.at(-1)).toEqual({ type: "error", message: DOWN });
});

test("a chat stream that ends with done adds no error, and a garbled line does not throw", async () => {
  vi.stubGlobal("fetch", async () => streamOf('data: {"type":"done"}\n\n'));
  expect(await send()).toEqual([{ type: "done" }]);
  vi.stubGlobal("fetch", async () => streamOf('data: {not json\n\n'));
  expect(await send()).toEqual([{ type: "error", message: DOWN }]);
});
