import { test, expect } from "vitest";
import { productIdFromUrl } from "../server/config";

test("productIdFromUrl takes the registrable domain label", () => {
  expect(productIdFromUrl("https://www.brevo.com")).toBe("brevo");
  expect(productIdFromUrl("brevo.com/pricing")).toBe("brevo");
  expect(productIdFromUrl("https://app.example.co.uk/x")).toBe("example");
  expect(productIdFromUrl("https://login.brevo.com/")).toBe("brevo");
});
