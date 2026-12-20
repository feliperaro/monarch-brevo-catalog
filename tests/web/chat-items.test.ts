import { test, expect } from "vitest";
import { chatReducer, approvalNote, type Item } from "../../web/src/chatItems";

const card: Item = { kind: "approval", id: "t1", actionId: "contacts.deleteList", name: "Delete a list", params: { listId: 7 } };

test("an expired approval card says it did not run and how to retry", () => {
  const xs = chatReducer([card], { type: "approval_expired", id: "t1" } as any);
  expect(xs[0]).toMatchObject({ kind: "approval", state: "expired" });
  expect(approvalNote(xs[0] as any)).toBe("Expired: not run, no answer within 15 minutes. Ask again to retry.");
});

test("a pending card has no note; answered ones say what happened", () => {
  expect(approvalNote(card as any)).toBeNull();
  expect(approvalNote({ ...card, state: "approved" } as any)).toBe("Approved.");
  expect(approvalNote({ ...card, state: "declined" } as any)).toBe("Declined: not run.");
});
