import { test, expect } from "vitest";
import { bindHost, productIdFromUrl } from "../server/config";

test("productIdFromUrl takes the registrable domain label", () => {
  expect(productIdFromUrl("https://www.brevo.com")).toBe("brevo");
  expect(productIdFromUrl("brevo.com/pricing")).toBe("brevo");
  expect(productIdFromUrl("https://app.example.co.uk/x")).toBe("example");
  expect(productIdFromUrl("https://login.brevo.com/")).toBe("brevo");
});

test("bindHost is loopback unless BIND_HOST says otherwise (Docker sets 0.0.0.0)", () => {
  expect(bindHost({})).toBe("127.0.0.1");
  expect(bindHost({ BIND_HOST: "0.0.0.0" })).toBe("0.0.0.0");
  expect(bindHost({ HOST: "mybox" })).toBe("127.0.0.1"); // shells and CI images export HOST as the machine name
});
