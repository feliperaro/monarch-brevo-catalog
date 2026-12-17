import { test, expect } from "vitest";
import { readFileSync } from "node:fs";
import { openApiToActions, findOpenApiSpecs, apiKeySchemes } from "../../server/discovery/openapi";

const mini = JSON.parse(readFileSync("tests/fixtures/openapi-mini.json", "utf8"));
const acts = openApiToActions(mini, { product: "brevo" });
const byOp = (op: string) => acts.find((a) => a.bindings[0].source.type === "openapi" && (a.bindings[0].source as any).operationId === op)!;

test("maps operations to public actions with bindings", () => {
  const add = byOp("addContactToList");
  expect(add).toMatchObject({ visibility: "public", verb: "create", resource: "contacts", name: "Add existing contacts to a list" });
  expect(add.bindings[0]).toMatchObject({
    kind: "public", method: "POST", baseUrl: "https://api.brevo.com/v3",
    pathTemplate: "/contacts/lists/{listId}/contacts/add", auth: { type: "apiKey", header: "api-key", ref: "brevo:apiKey" },
  });
  expect(add.bindings[0].inputSchema.required).toEqual(expect.arrayContaining(["listId"]));
  expect(add.bindings[0].params).toContainEqual({ name: "listId", in: "path", pointer: "listId" });
});

test("unresolvable oneOf body becomes a single free-form body param with the body description", () => {
  const add = byOp("addContactToList");
  expect(add.bindings[0].params).toContainEqual({ name: "body", in: "body", pointer: "" });
  const bodyProp = (add.bindings[0].inputSchema.properties as any).body;
  expect(bodyProp.type).toBe("object");
  expect(bodyProp.description).toMatch(/Emails addresses OR IDs/);
});

test("resolves $ref and allOf; object bodies become top-level params", () => {
  const c = byOp("createContact");
  expect(c.bindings[0].params).toContainEqual({ name: "email", in: "body", pointer: "/email" });
  expect(c.bindings[0].params).toContainEqual({ name: "listIds", in: "body", pointer: "/listIds" });
  expect(c.bindings[0].inputSchema.required).toEqual(["email"]);
  expect(JSON.stringify(c.bindings[0].inputSchema)).not.toContain("$ref"); // cycles cut, no dangling refs
});

test("query params, verbs and stable ids", () => {
  const l = byOp("contacts_getLists");
  expect(l.verb).toBe("read");
  expect(l.bindings[0].params).toContainEqual({ name: "limit", in: "query", pointer: "limit" });
  expect(byOp("sendTransacEmail").verb).toBe("send");
  expect(byOp("deleteContact").verb).toBe("delete");
  expect(acts.map((a) => a.id).sort()).toEqual(["contacts.addContactToList", "contacts.createContact", "contacts.deleteContact", "contacts.getLists", "smtp.sendTransacEmail"]);
});

test("apiKeySchemes", () => expect(apiKeySchemes(mini)).toEqual([{ header: "api-key", description: "Pass the key as `api-key`." }]));

const fakeFetch = (routes: Record<string, unknown>) => (async (u: string | URL) => {
  const url = String(u);
  if (!(url in routes)) return new Response("nf", { status: 404 });
  const v = routes[url];
  return typeof v === "string" ? new Response(v, { headers: { "content-type": v.startsWith("<") ? "text/html" : "text/plain" } }) : Response.json(v);
}) as typeof fetch;

test("findOpenApiSpecs follows llms.txt links", async () => {
  const f = fakeFetch({ "https://developers.brevo.com/llms.txt": "…[OpenAPI](https://developers.brevo.com/openapi.json)…", "https://developers.brevo.com/openapi.json": mini });
  const r = await findOpenApiSpecs("https://www.brevo.com", f);
  expect(r?.urls).toEqual(["https://developers.brevo.com/openapi.json"]);
  expect(r?.specs).toHaveLength(1);
});

test("findOpenApiSpecs expands an HTML index of several specs", async () => {
  const index = '<ul><li><a href="openapi/a.json">A</a></li><li><a href="openapi/b.json">B</a></li></ul>';
  const f = fakeFetch({
    "https://developers.brevo.com/llms.txt": "[OpenAPI JSON](https://developers.brevo.com/openapi.json)",
    "https://developers.brevo.com/openapi.json": index,
    "https://developers.brevo.com/openapi/a.json": mini,
    "https://developers.brevo.com/openapi/b.json": { ...mini, paths: {} },
  });
  const r = await findOpenApiSpecs("https://www.brevo.com", f);
  expect(r?.urls).toEqual(["https://developers.brevo.com/openapi/a.json", "https://developers.brevo.com/openapi/b.json"]);
});

test("findOpenApiSpecs returns null when nothing is found", async () => {
  expect(await findOpenApiSpecs("https://nothing.test", fakeFetch({}))).toBeNull();
});
