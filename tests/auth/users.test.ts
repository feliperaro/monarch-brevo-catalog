import { test, expect, describe, afterEach, vi } from "vitest";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scryptSync } from "node:crypto";
import { UserStore, hashPassword, checkPassword } from "../../server/auth/users";

vi.mock("node:crypto", async (orig) => {
  const actual = await orig<typeof import("node:crypto")>();
  return { ...actual, scryptSync: vi.fn(actual.scryptSync) };
});

const tmpFile = () => join(mkdtempSync(join(tmpdir(), "users-")), "users.json");
afterEach(() => vi.useRealTimers());

describe("password hashing", () => {
  test("round-trips and rejects a wrong password", () => {
    const h = hashPassword("correct horse 1");
    expect(checkPassword("correct horse 1", h)).toBe(true);
    expect(checkPassword("correct horse 2", h)).toBe(false);
  });
  test("two hashes of the same password differ", () => {
    expect(hashPassword("correct horse 1")).not.toBe(hashPassword("correct horse 1"));
  });
  test("format is scrypt$salt$key", () => {
    expect(hashPassword("correct horse 1")).toMatch(/^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
  });
  test("a malformed hash is just false", () => {
    expect(checkPassword("x", "garbage")).toBe(false);
  });
});

describe("createAdmin", () => {
  test("works only while the store is empty", async () => {
    const s = await UserStore.open(tmpFile());
    const a = await s.createAdmin("Admin", "a long password");
    expect(a).toMatchObject({ username: "admin", role: "admin", active: true });
    await expect(s.createAdmin("other", "a long password")).rejects.toThrow("setup is already done");
  });
  test("rejects a short password", async () => {
    const s = await UserStore.open(tmpFile());
    await expect(s.createAdmin("admin", "short")).rejects.toThrow("password must be at least 10 characters");
    expect(s.count()).toBe(0);
  });
  test("persists across reopen", async () => {
    const f = tmpFile();
    await (await UserStore.open(f)).createAdmin("admin", "a long password");
    const s = await UserStore.open(f);
    expect(s.count()).toBe(1);
    expect(s.verify("admin", "a long password")?.role).toBe("admin");
  });
});

describe("invites", () => {
  test("lowercases the username and blocks sign-in until accepted", async () => {
    const s = await UserStore.open(tmpFile());
    const { user, token } = await s.invite("Ana", "agent");
    expect(user.username).toBe("ana");
    expect(s.verify("ana", "a long password")).toBeNull();
    const done = await s.acceptInvite(token, "a long password");
    expect(done.id).toBe(user.id);
    expect(s.verify("ana", "a long password")?.id).toBe(user.id);
    expect(s.verify("ana", "wrong password!")).toBeNull();
  });
  test("a token works once", async () => {
    const s = await UserStore.open(tmpFile());
    const { token } = await s.invite("ana", "agent");
    await s.acceptInvite(token, "a long password");
    await expect(s.acceptInvite(token, "another long one")).rejects.toThrow("invite is invalid or expired");
  });
  test("a bogus token is invalid", async () => {
    const s = await UserStore.open(tmpFile());
    await expect(s.acceptInvite("nope", "a long password")).rejects.toThrow("invite is invalid or expired");
  });
  test("expires after 72 hours", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const s = await UserStore.open(tmpFile());
    const { token } = await s.invite("ana", "agent");
    vi.setSystemTime(new Date("2026-01-04T00:01:00Z"));
    await expect(s.acceptInvite(token, "a long password")).rejects.toThrow("invite is invalid or expired");
  });
  test("is still valid just inside 72 hours", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const s = await UserStore.open(tmpFile());
    const { token } = await s.invite("ana", "agent");
    vi.setSystemTime(new Date("2026-01-03T23:59:00Z"));
    await expect(s.acceptInvite(token, "a long password")).resolves.toBeTruthy();
  });
  test("reinvite issues a new token and kills the old one", async () => {
    const s = await UserStore.open(tmpFile());
    const { user, token } = await s.invite("ana", "agent");
    const t2 = await s.reinvite(user.id);
    expect(t2).not.toBe(token);
    await expect(s.acceptInvite(token, "a long password")).rejects.toThrow("invite is invalid or expired");
    await expect(s.acceptInvite(t2, "a long password")).resolves.toBeTruthy();
  });
  test("an invite for a deactivated user is invalid", async () => {
    const s = await UserStore.open(tmpFile());
    const { user, token } = await s.invite("ana", "agent");
    await s.setActive(user.id, false);
    await expect(s.acceptInvite(token, "a long password")).rejects.toThrow("invite is invalid or expired");
  });
  test("accept enforces the minimum password length", async () => {
    const s = await UserStore.open(tmpFile());
    const { token } = await s.invite("ana", "agent");
    await expect(s.acceptInvite(token, "short")).rejects.toThrow("password must be at least 10 characters");
  });
  test("duplicate username is rejected", async () => {
    const s = await UserStore.open(tmpFile());
    await s.invite("ana", "agent");
    await expect(s.invite("ANA", "agent")).rejects.toThrow("username is taken");
  });
  test.each(["a", "x y", "ab", "x".repeat(33)])("bad username %j is rejected", async (name) => {
    const s = await UserStore.open(tmpFile());
    await expect(s.invite(name, "agent")).rejects.toThrow("username must be 3–32 of a-z 0-9 . _ -");
  });
});

describe("verify timing", () => {
  test("runs exactly one scrypt for known, unknown and pending users", async () => {
    const s = await UserStore.open(tmpFile());
    await s.createAdmin("admin", "a long password");
    await s.invite("ana", "agent");
    const calls = (name: string, pw: string) => {
      vi.mocked(scryptSync).mockClear();
      expect(s.verify(name, pw)).toBeNull();
      return vi.mocked(scryptSync).mock.calls.length;
    };
    expect(calls("admin", "wrong password!")).toBe(1);
    expect(calls("nobody", "wrong password!")).toBe(1);
    expect(calls("ana", "wrong password!")).toBe(1);
  });
});

describe("state", () => {
  test("a deactivated user cannot sign in", async () => {
    const s = await UserStore.open(tmpFile());
    const a = await s.createAdmin("admin", "a long password");
    await s.setActive(a.id, false);
    expect(s.verify("admin", "a long password")).toBeNull();
    expect(s.get(a.id)?.active).toBe(false);
  });
  test("the file never holds the password or the token", async () => {
    const f = tmpFile();
    const s = await UserStore.open(f);
    await s.createAdmin("admin", "plain secret pw");
    const { token } = await s.invite("ana", "agent");
    const raw = readFileSync(f, "utf8");
    expect(raw).not.toContain("plain secret pw");
    expect(raw).not.toContain(token);
  });
  test("list hides hashes and flags pending invites", async () => {
    const s = await UserStore.open(tmpFile());
    await s.createAdmin("admin", "a long password");
    const { token } = await s.invite("ana", "agent");
    let l = s.list();
    expect(JSON.stringify(l)).not.toContain("passwordHash");
    expect(JSON.stringify(l)).not.toContain("scrypt$");
    expect(l.find((u) => u.username === "ana")?.pendingInvite).toBe(true);
    expect(l.find((u) => u.username === "admin")?.pendingInvite).toBe(false);
    await s.acceptInvite(token, "a long password");
    l = s.list();
    expect(l.find((u) => u.username === "ana")?.pendingInvite).toBe(false);
  });
  test("setPassword checks the old password", async () => {
    const s = await UserStore.open(tmpFile());
    const a = await s.createAdmin("admin", "a long password");
    await expect(s.setPassword(a.id, "wrong one here", "new long password")).rejects.toThrow("current password is wrong");
    await expect(s.setPassword(a.id, "a long password", "short")).rejects.toThrow("password must be at least 10 characters");
    await s.setPassword(a.id, "a long password", "new long password");
    expect(s.verify("admin", "a long password")).toBeNull();
    expect(s.verify("admin", "new long password")).not.toBeNull();
  });
});
