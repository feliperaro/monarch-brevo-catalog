import { test, expect } from "vitest";
import { readFileSync } from "node:fs";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildGolden, GOLDEN_PATH } from "../scripts/export-golden";
import { Vault } from "../server/vault";

// The Python client (python/) is tested against this file; it must match what the TS functions produce today.
test("python/tests/fixtures/golden.json is up to date (run npm run export:golden)", async () => {
  const onDisk = JSON.parse(readFileSync(GOLDEN_PATH, "utf8"));
  const fresh = await buildGolden();
  const { fileText, ...vaultRest } = onDisk.vault;
  const { fileText: _f, ...freshVaultRest } = fresh.vault;
  expect({ ...onDisk, vault: vaultRest }).toEqual({ ...fresh, vault: freshVaultRest });
  // The stored vault file (random IV) must still decrypt with the TS Vault to the expected entries.
  const dir = mkdtempSync(join(tmpdir(), "golden-vault-"));
  writeFileSync(join(dir, "vault.enc"), fileText);
  const v = await Vault.open(join(dir, "vault.enc"), Buffer.from(onDisk.vault.keyHex, "hex"));
  for (const [k, val] of Object.entries(onDisk.vault.expected as Record<string, string>)) expect(v.get(k)).toBe(val);
});
