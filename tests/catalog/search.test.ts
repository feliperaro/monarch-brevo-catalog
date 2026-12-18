import { test, expect } from "vitest";
import { CatalogIndex } from "../../server/catalog/search";
import { fixtureActions } from "../fixtures/actions";

test("search ranks name/description matches", () => {
  const idx = new CatalogIndex(fixtureActions);
  expect(idx.search("add contact to list")[0].id).toBe("contacts.addToList");
  expect(idx.search("create a contact")[0].id).toBe("contacts.createContact");
});

test("search filters by visibility and get() finds by id", () => {
  const idx = new CatalogIndex(fixtureActions);
  const priv = idx.search("campaign", { visibility: "private" });
  expect(priv.length).toBeGreaterThan(0);
  expect(priv.every(a => a.visibility !== "public")).toBe(true);
  expect(idx.get("lists.getLists")?.name).toBe("Get all the lists");
  expect(idx.get("missing")).toBeUndefined();
});
