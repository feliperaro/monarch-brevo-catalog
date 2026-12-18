import { test, expect } from "vitest";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Vault } from "../server/vault";

const tmpFile = () => join(mkdtempSync(join(tmpdir(), "vault-")), "vault.enc");

test("vault round-trips and never stores plaintext", async () => {
  const f = tmpFile();
  const key = randomBytes(32);
  const v = await Vault.open(f, key);
  await v.set("p:apiKey", "xkeysib-SECRET123");
  expect((await Vault.open(f, key)).get("p:apiKey")).toBe("xkeysib-SECRET123");
  expect(readFileSync(f, "utf8")).not.toContain("SECRET123");
  expect(v.values()).toEqual(["xkeysib-SECRET123"]);
  await v.delete("p:apiKey");
  expect((await Vault.open(f, key)).get("p:apiKey")).toBeUndefined();
});

test("vault with wrong key throws", async () => {
  const f = tmpFile();
  const v = await Vault.open(f, randomBytes(32));
  await v.set("a", "b");
  await expect(Vault.open(f, randomBytes(32))).rejects.toThrow(/decrypt/i);
});

test("opening a missing file yields an empty vault", async () => {
  const v = await Vault.open(tmpFile(), randomBytes(32));
  expect(v.values()).toEqual([]);
});
