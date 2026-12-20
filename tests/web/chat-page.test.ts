import { test, expect } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Status } from "../../web/src/api";

const status = (anthropic: boolean) => ({ apiKey: true, session: { connected: true }, anthropic, viewerUrl: null }) as unknown as Status;
const chat = async (s: Status | null) => {
  const { Chat } = await import("../../web/src/pages/Chat");
  return renderToStaticMarkup(createElement(Chat, { product: "brevo", status: s }));
};

test("with no model configured, the sample prompts and the composer are disabled and Chat adds no second warning", async () => {
  const html = await chat(status(false));
  const samples = html.match(/<button[^>]*class="sample"[^>]*>/g) ?? [];
  expect(samples).toHaveLength(4);
  for (const b of samples) expect(b).toContain("disabled");
  expect(html).toMatch(/<textarea[^>]*disabled/);
  expect(html).toMatch(/<button[^>]*class="primary"[^>]*disabled[^>]*>Send<\/button>/);
  expect(html).not.toContain("is not configured");
});

test("with the model configured, the sample prompts and the text box stay usable", async () => {
  const html = await chat(status(true));
  for (const b of html.match(/<button[^>]*class="sample"[^>]*>/g) ?? []) expect(b).not.toContain("disabled");
  expect(html).not.toMatch(/<textarea[^>]*disabled/);
});

test("the app banner is the one warning, in the model's words, and only when the server says no model", async () => {
  const { ModelBanner } = await import("../../web/src/App");
  expect(renderToStaticMarkup(createElement(ModelBanner, { status: status(false) }))).toBe(
    '<p class="banner warn">The model is not configured on the server: set <code>ANTHROPIC_API_KEY</code> in <code>.env</code> (or run <code>ant auth login</code>), then restart.</p>');
  expect(renderToStaticMarkup(createElement(ModelBanner, { status: status(true) }))).toBe("");
  expect(renderToStaticMarkup(createElement(ModelBanner, { status: null }))).toBe("");
});

test("changing step opens it and scrolls the window to the top", async () => {
  const { goToStep } = await import("../../web/src/App");
  const calls: string[] = [];
  goToStep("run", (t) => calls.push(`tab ${t}`), () => calls.push("top"));
  expect(calls).toEqual(["tab run", "top"]);
});

test("the chat header is the title and one New chat button, with no explainer under it", async () => {
  const html = await chat(status(true));
  expect(html).toMatch(/>New chat<\/button>/);
  expect(html).not.toContain("fresh agent)");
  expect(html).not.toContain("Each chat is a fresh agent");
});
