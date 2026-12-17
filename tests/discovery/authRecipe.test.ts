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
