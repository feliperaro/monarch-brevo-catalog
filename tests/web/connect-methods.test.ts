import { test, expect } from "vitest";
import { shownMethods } from "../../web/src/connectMethods";
import type { AuthMethod } from "../../web/src/api";

test("Connect shows only the methods the user acts on: API key and web session, not OAuth", () => {
  const found: AuthMethod[] = [
    { kind: "apiKey", header: "api-key", guidance: "g" },
    { kind: "oauth2", guidance: "o" },
    { kind: "webSession", loginUrl: "https://login.brevo.com/", options: [], guidance: "s" } as AuthMethod,
  ];
  expect(shownMethods(found).map((m) => m.kind)).toEqual(["apiKey", "webSession"]);
  expect(shownMethods(null)).toEqual([]);
});
