import { test, expect } from "vitest";
import { headerRecipes } from "../../server/discovery/authRecipe";
import { exchanges, storageState } from "../fixtures/exchanges";

const samples = exchanges.filter((e) => e.url.endsWith("/api/segments"));

test("header recipes: cookie-mirrored, vaulted, static; drops browser-managed", () => {
  const { recipes, vaultValues } = headerRecipes(samples, storageState, "brevo", "POST https://app.brevo.com/api/segments", []);
  expect(recipes).toContainEqual({ name: "x-csrf-token", source: { kind: "cookie", cookie: "XSRF-TOKEN" } });
  const ref = (recipes.find((r) => r.name === "x-app-token")!.source as { ref: string }).ref;
  expect(ref).toMatch(/^brevo:sessionHeader:x-app-token:[0-9a-f]{12}$/);
  expect(recipes).toContainEqual({ name: "accept", source: { kind: "static", value: "application/json" } });
  expect(recipes).toContainEqual({ name: "origin", source: { kind: "static", value: "https://app.brevo.com" } });
  for (const n of ["cookie", "user-agent", "sec-ch-ua", "content-length", "host"]) expect(recipes.map((r) => r.name)).not.toContain(n);
  expect(vaultValues).toEqual({ [ref]: "Zx9vQ2LmN8pR4tY7wK1s" });
});

test("no secret value ever lands in a static recipe", () => {
  const { recipes } = headerRecipes(samples, storageState, "brevo", "POST https://app.brevo.com/api/segments", []);
  const statics = JSON.stringify(recipes.filter((r) => r.source.kind === "static"));
  expect(statics).not.toContain("abc123xsrfvalue");
  expect(statics).not.toContain("Zx9vQ2LmN8pR4tY7wK1s");
});

// Brevo's contacts app sends x-sib-account-id / x-sib-client-id (seen in its bundle, 2026-12-17): short numbers that
// identify the user's account. They belong to the account, not the catalog.
test("an account or client id header is never a static recipe", () => {
  const withIds = samples.map((s) => ({ ...s, requestHeaders: { ...s.requestHeaders, "x-sib-account-id": "4821337", "x-sib-client-id": "99120", "x-tenant-id": "t-77", "x-user-id": "551", "x-org-id": "8" } }));
  const { recipes, vaultValues } = headerRecipes(withIds, storageState, "brevo", "POST https://app.brevo.com/api/segments", []);
  const statics = JSON.stringify(recipes.filter((r) => r.source.kind === "static"));
  for (const v of ["4821337", "99120", "t-77", "551"]) expect(statics).not.toContain(v);
  for (const n of ["x-sib-account-id", "x-sib-client-id", "x-tenant-id", "x-user-id", "x-org-id"]) expect(recipes.find((r) => r.name === n)?.source.kind).toBe("vault");
  expect(Object.values(vaultValues)).toEqual(expect.arrayContaining(["4821337", "99120"]));
  // An app version or a request id is not the account's.
  const other = samples.map((s) => ({ ...s, requestHeaders: { ...s.requestHeaders, "x-app-version": "3.2.1", "x-request-id": "r1" } }));
  const r2 = headerRecipes(other, storageState, "brevo", "POST https://app.brevo.com/api/segments", []).recipes;
  expect(r2).toContainEqual({ name: "x-app-version", source: { kind: "static", value: "3.2.1" } });
});
