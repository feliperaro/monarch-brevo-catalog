import { test, expect } from "vitest";
import { plainBlocks } from "../../web/src/text";

test("markdown description becomes plain paragraphs and list items", () => {
  expect(plainBlocks("Retrieves details. **Use this to:** - Get account info - Check plan")).toEqual([
    { kind: "p", text: "Retrieves details. Use this to:" }, { kind: "li", text: "Get account info" }, { kind: "li", text: "Check plan" },
  ]);
});

test("line items, code and blank lines", () => {
  expect(plainBlocks("Gets a `list`.\n\n* first\n* __second__\n\nMore text.")).toEqual([
    { kind: "p", text: "Gets a list." }, { kind: "li", text: "first" }, { kind: "li", text: "second" }, { kind: "p", text: "More text." },
  ]);
});

test("hyphenated words and ranges are not list items", () => {
  expect(plainBlocks("Double opt-in for e-mail, 1 - 10 items")).toEqual([{ kind: "p", text: "Double opt-in for e-mail, 1 - 10 items" }]);
  expect(plainBlocks("")).toEqual([]);
});
