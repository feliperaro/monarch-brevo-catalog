import { test, expect } from "vitest";
import { postmanToActions, type PostmanCollection } from "../../server/discovery/postman";
import { buildRequest } from "../../server/exec/executor";
import { describeTool } from "../../server/agent/tools";

const url = (raw: string, extra: Record<string, unknown> = {}) => {
  const [p, q] = raw.split("?");
  return {
    raw: "{{baseUrl}}" + raw, host: ["{{baseUrl}}"], path: p.split("/").filter(Boolean),
    ...(q ? { query: q.split("&").map((kv) => { const [key, value] = kv.split("="); return { key, value, description: `the ${key}` }; }) } : {}),
    ...extra,
  };
};
const req = (name: string, method: string, raw: string, more: Record<string, unknown> = {}) => ({ name, request: { method, url: url(raw, (more as any).url), ...more, ...((more as any).url ? { url: url(raw, (more as any).url) } : {}) } });

const collection: PostmanCollection = {
  info: { name: "API documentation", schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json" },
  auth: { type: "apikey", apikey: [{ key: "key", value: "X-API-Key" }, { key: "value", value: "{{token}}" }] },
  item: [
    { name: "Accounts and settings", item: [{ name: "Reseller", item: [{ name: "Child accounts", item: [
      req("Get a child account's details", "GET", "/reseller/children/:childIdentifier", { url: { variable: [{ key: "childIdentifier", value: "abc", description: "Either auth key or id of reseller's child" }] }, description: "Returns the **child** account." }),
      req("Creates a reseller child", "POST", "/reseller/children", { body: { mode: "raw", raw: JSON.stringify({ email: "josh@example.com", companyName: "Acme", language: "en", limit: 5, note: null }), options: { raw: { language: "json" } } } }),
      req("Remove Email and/or SMS credits from a specific child account", "POST", "/reseller/children/:childIdentifier/credits/remove", { url: { variable: [{ key: "childIdentifier", value: "" }] }, body: { mode: "raw", raw: '{"sms": 300}' } }),
    ] }] }] },
    { name: "Transactional", item: [
      req("Get your transactional email activity aggregated over a period of time", "GET", "/v3/smtp/statistics/events?limit=2500&offset=0&tags=x&unique=true"),
      req("Send a transactional email", "POST", "/smtp/email", { body: { mode: "raw", raw: "{}" } }),
    ] },
    { name: "Marketing", item: [
      req("Delete a WhatsApp campaign", "DELETE", "/whatsappCampaigns"),
      req("Create a WhatsApp template", "GET", "/whatsappCampaigns/template"),
      req("Upload a file", "POST", "/files", { body: { mode: "formdata", formdata: [{ key: "file", type: "file", src: "" }, { key: "dealId", value: "42", type: "text" }] } }),
    ] },
    { name: "Edge cases", item: [
      { name: "Delete balance definition", request: { method: "DELETE", url: { raw: "{{baseUrl}}/loyalty/balance/:balanceDefinitionId\n", host: ["{{baseUrl}}"], path: ["loyalty", "balance", ":balanceDefinitionId\n"] } } },
      { name: "Track event", request: { method: "POST", url: { raw: "https://in-automate.brevo.com/api/v2/trackEvent", host: ["in-automate", "brevo", "com"], path: ["api", "v2", "trackEvent"] } } },
    ] },
  ],
};

const opts = {
  product: "brevo", baseUrl: "https://api.brevo.com/v3", auth: { header: "api-key", ref: "brevo:apiKey" },
  existing: { keys: new Set(["POST /smtp/email"]), ids: new Set(["reseller.getAChildAccountsDetails"]) },
};

test("requests become public actions with path, query and body params; OpenAPI's api-key header is kept", () => {
  const { actions } = postmanToActions(collection, opts);
  const { actions: all } = postmanToActions(collection, { ...opts, existing: { keys: opts.existing.keys, ids: new Set<string>() } });
  const child = all.find((a) => a.bindings[0].pathTemplate === "/reseller/children/{childIdentifier}" && a.bindings[0].method === "GET")!;
  expect(child).toMatchObject({ verb: "read", resource: "reseller", visibility: "public", tags: expect.arrayContaining(["postman", "Accounts and settings / Reseller / Child accounts"]) });
  expect(child.bindings[0]).toMatchObject({ kind: "public", baseUrl: "https://api.brevo.com/v3", auth: { type: "apiKey", header: "api-key", ref: "brevo:apiKey" }, source: { type: "postman", folder: "Accounts and settings / Reseller / Child accounts" } });
  expect(child.bindings[0].inputSchema).toMatchObject({ required: ["childIdentifier"], properties: { childIdentifier: { type: "string", description: "Either auth key or id of reseller's child" } } });
  expect(child.description).toBe("Returns the child account.");

  const create = actions.find((a) => a.name === "Creates a reseller child")!;
  expect(create.verb).toBe("create");
  expect(create.bindings[0].params).toEqual(expect.arrayContaining([{ name: "email", in: "body", pointer: "/email" }, { name: "limit", in: "body", pointer: "/limit" }]));
  const props = create.bindings[0].inputSchema.properties as any;
  expect(props.limit.type).toBe("integer");
  expect(props.note.type).toBeUndefined(); // an example of null says nothing about the type
  expect(create.bindings[0].inputSchema.required).toBeUndefined(); // Postman examples do not say what is required
});

test("a /v3 prefix that repeats the base URL is stripped; query examples give types", () => {
  const { actions } = postmanToActions(collection, opts);
  const stats = actions.find((a) => a.bindings[0].pathTemplate === "/smtp/statistics/events")!;
  const p = stats.bindings[0].inputSchema.properties as any;
  expect([p.limit.type, p.unique.type, p.tags.type]).toEqual(["integer", "boolean", "string"]);
  expect(stats.bindings[0].params).toContainEqual({ name: "limit", in: "query", pointer: "limit" });
});

test("operations the catalog already has, and inconsistent entries, are skipped with a reason", () => {
  const { actions, skipped } = postmanToActions(collection, opts);
  expect(actions.some((a) => a.bindings[0].pathTemplate === "/smtp/email")).toBe(false);
  expect(skipped).toEqual(expect.arrayContaining([
    expect.objectContaining({ key: "POST /smtp/email", reason: expect.stringMatching(/already/) }),
    expect.objectContaining({ key: "DELETE /whatsappCampaigns", reason: expect.stringMatching(/no id/) }),
    expect.objectContaining({ key: "GET /whatsappCampaigns/template", reason: expect.stringMatching(/GET/) }),
    expect.objectContaining({ name: "Get a child account's details", reason: expect.stringMatching(/same operation/) }),
    expect.objectContaining({ name: "Track event", reason: expect.stringMatching(/another API host/) }),
  ]));
});

test("stray whitespace in a path segment does not hide a path variable", () => {
  const { actions } = postmanToActions(collection, opts);
  const del = actions.find((a) => a.name === "Delete balance definition")!;
  expect(del.bindings[0].pathTemplate).toBe("/loyalty/balance/{balanceDefinitionId}");
  expect(del.bindings[0].inputSchema.required).toEqual(["balanceDefinitionId"]);
});

test("verbs use the same rule as OpenAPI (POST …/remove is a delete); ids are unique; form bodies stay form", () => {
  const { actions } = postmanToActions(collection, opts);
  expect(actions.find((a) => a.bindings[0].pathTemplate.endsWith("/credits/remove"))!.verb).toBe("delete");
  const ids = actions.map((a) => a.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect(ids.some((id) => id.startsWith("reseller.getAChildAccountsDetails"))).toBe(false); // same operation as an existing action
  const upload = actions.find((a) => a.bindings[0].pathTemplate === "/files")!;
  expect(upload.bindings[0].contentType).toBe("multipart");
});

test("an imported action builds a real Brevo request and shows its source to the agent", () => {
  const { actions } = postmanToActions(collection, opts);
  const create = actions.find((a) => a.name === "Creates a reseller child")!;
  const { url: u, init } = buildRequest(create.bindings[0], { email: "a@example.com", limit: 3 }, { apiKey: "k", vault: null as any });
  expect(u).toBe("https://api.brevo.com/v3/reseller/children");
  expect(JSON.parse(init.body as string)).toEqual({ email: "a@example.com", limit: 3 });
  expect(new Headers(init.headers).get("api-key")).toBe("k");
  expect(JSON.stringify(describeTool(create))).toContain("postman");
});

test("the API's old host name with the same base path counts as the same API", () => {
  const legacy = { ...collection, item: [{ name: "Transactional", item: [
    { name: "Validate domain configuration", request: { method: "GET", url: { raw: "https://api.sendinblue.com/v3/senders/domains/:domainName", host: ["api", "sendinblue", "com"], path: ["v3", "senders", "domains", ":domainName"] } } },
  ] }] };
  const { actions } = postmanToActions(legacy, opts);
  expect(actions.map((a) => `${a.bindings[0].baseUrl}${a.bindings[0].pathTemplate}`)).toEqual(["https://api.brevo.com/v3/senders/domains/{domainName}"]);
});

test("re-importing replaces earlier Postman actions and removes the ones no longer produced", async () => {
  const { importPlan } = await import("../../server/discovery/postman");
  const spec = { id: "contacts.createContact", name: "Create a contact", description: "", resource: "contacts", verb: "create" as const, tags: [], visibility: "public" as const, replay: { status: "untested" as const, runs: [] },
    bindings: [{ kind: "public" as const, method: "POST" as const, baseUrl: "https://api.brevo.com/v3", pathTemplate: "/smtp/email", auth: { type: "apiKey" as const, header: "api-key", ref: "brevo:apiKey" }, inputSchema: {}, params: [], source: { type: "openapi" as const, operationId: "sendTransacEmail" } }] };
  const stale = { ...postmanToActions(collection, opts).actions[0], id: "api.trackEvent" };
  const plan = importPlan([spec, stale], collection, { product: "brevo" });
  expect(plan.baseUrl).toBe("https://api.brevo.com/v3");
  expect(plan.remove).toEqual(["api.trackEvent"]);
  expect(plan.actions.length).toBeGreaterThan(0);
  expect(plan.skipped).toContainEqual(expect.objectContaining({ key: "POST /smtp/email" }));
});
