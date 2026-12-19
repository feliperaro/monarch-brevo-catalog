import { test, expect } from "vitest";
import { actionAllowed } from "../../server/auth/permissions";
import { action } from "../fixtures/actions";

const verbs = ["read", "create", "update", "delete", "send", "other"] as const;
const act = (verb: (typeof verbs)[number]) => action({ id: `x.${verb}`, verb });
const REFUSAL = (role: string) => `Blocked by this app (not by the product): your role here is ${role}, and deletes and sends need an admin of this app. Nothing was sent to the product. Tell the user an admin of this app has to run it.`;

test.each(["delete", "send", "other"] as const)("an agent is refused verb %s with the exact text", (verb) => {
  expect(actionAllowed("agent", act(verb), "POST")).toBe(REFUSAL("agent"));
  expect(actionAllowed("agent", act(verb), "POST")).toContain("not by the product");
});

test("an agent is refused an update whose method is DELETE", () => {
  expect(actionAllowed("agent", act("update"), "DELETE")).toBe(REFUSAL("agent"));
});

test.each([["read", "GET"], ["create", "POST"], ["update", "PUT"]] as const)("an agent may %s with %s", (verb, method) => {
  expect(actionAllowed("agent", act(verb), method)).toBeNull();
});

test("an admin is allowed everything", () => {
  for (const v of verbs) for (const m of ["GET", "POST", "PUT", "DELETE"]) expect(actionAllowed("admin", act(v), m)).toBeNull();
});
