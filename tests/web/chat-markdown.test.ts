import { test, expect } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ChatText } from "../../web/src/chatText";

const html = (text: string) => renderToStaticMarkup(createElement(ChatText, { text }));

test("bold, code, bullet lists and paragraphs render as elements, with no raw markers", () => {
  const h = html("I created Eduardo's contact.\n\n- **Contact:** `eduardo@example.com` is contact ID 3.\n- **List:** Newsletter (ID 3).");
  expect(h).toBe("<p>I created Eduardo&#x27;s contact.</p><ul><li><strong>Contact:</strong> <code>eduardo@example.com</code> is contact ID 3.</li><li><strong>List:</strong> Newsletter (ID 3).</li></ul>");
});

test("numbered lists, headings and single line breaks", () => {
  expect(html("## Done\n1. one\n2. two")).toBe("<p><strong>Done</strong></p><ol><li>one</li><li>two</li></ol>");
  expect(html("line one\nline two")).toBe("<p>line one<br/>line two</p>");
});

test("markup in the text stays text, never HTML", () => {
  expect(html("<img src=x onerror=alert(1)> **ok**")).toBe("<p>&lt;img src=x onerror=alert(1)&gt; <strong>ok</strong></p>");
});

test("an unclosed marker is left as typed", () => {
  expect(html("2 ** 3 and `x")).toBe("<p>2 ** 3 and `x</p>");
});
