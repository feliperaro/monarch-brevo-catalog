/**
 * Inputs shared by the TypeScript app and the Python client (python/). scripts/export-golden.ts runs the real TS functions
 * over them and writes python/tests/fixtures/golden.json; the Python tests must produce the same outputs.
 * Fake credentials only.
 */
import type { Binding } from "../../server/catalog/schema";

const FAR_FUTURE = 4102444800; // 2100-01-01
const LONG_AGO = 1000;

const API_KEY = "xkeysib-THEKEY-fake-for-golden-tests";

export function bind(over: Partial<Binding>): Binding {
  return {
    kind: "public", method: "POST", baseUrl: "https://api.brevo.com/v3", pathTemplate: "/x", contentType: "json",
    auth: { type: "apiKey", header: "api-key", ref: "brevo:apiKey" },
    inputSchema: { type: "object" }, params: [], source: { type: "openapi", operationId: "x" },
    ...over,
  } as Binding;
}

const session = (over: Partial<Binding>): Binding => bind({
  kind: "private", baseUrl: "https://app.brevo.com", auth: { type: "session", ref: "brevo:storageState", headers: [] },
  source: { type: "capture", captureIds: ["cap-1"] }, ...over,
});

const storageState = {
  cookies: [
    { name: "XSRF-TOKEN", value: "csrf-fake-111", domain: ".brevo.com", path: "/", expires: -1, httpOnly: false, secure: true, sameSite: "Lax" },
    { name: "sid", value: "sid-fake-222", domain: "app.brevo.com", path: "/api", expires: FAR_FUTURE, httpOnly: true, secure: true, sameSite: "Lax" },
    { name: "old", value: "old-fake-333", domain: ".brevo.com", path: "/", expires: LONG_AGO, httpOnly: true, secure: true, sameSite: "Lax" },
    { name: "other", value: "other-fake-444", domain: "evil.example.com", path: "/", expires: -1, httpOnly: true, secure: false, sameSite: "Lax" },
  ],
  origins: [{ origin: "https://app.brevo.com", localStorage: [{ name: "authToken", value: "tok-fake-555" }, { name: "theme", value: "dark-mode" }] }],
};

export type RequestCase = { name: string; binding: Binding; params: Record<string, unknown>; apiKey?: string; storageState?: unknown; vault: Record<string, string> };

export const requestCases: RequestCase[] = [
  {
    name: "public json post with nested pointers",
    binding: bind({ pathTemplate: "/contacts", params: [
      { name: "email", in: "body", pointer: "/email" },
      { name: "fname", in: "body", pointer: "/attributes/FNAME" },
      { name: "listIds", in: "body", pointer: "/listIds" },
    ] }),
    params: { email: "eduardo@example.com", fname: "Eduardo Peña", listIds: [2, 3] }, apiKey: API_KEY, vault: {},
  },
  {
    name: "get with query array, object, number and boolean",
    binding: bind({ method: "GET", pathTemplate: "/contacts", contentType: undefined, params: [
      { name: "ids", in: "query", pointer: "ids" }, { name: "filter", in: "query", pointer: "filter" },
      { name: "limit", in: "query", pointer: "limit" }, { name: "flag", in: "query", pointer: "flag" },
      { name: "ratio", in: "query", pointer: "ratio" },
    ] }),
    params: { ids: [1, 2], filter: { a: 1, b: "x y" }, limit: 10, flag: true, ratio: 1.5 }, apiKey: API_KEY, vault: {},
  },
  {
    name: "path param needing encoding",
    binding: bind({ method: "GET", pathTemplate: "/contacts/{identifier}", contentType: undefined, params: [{ name: "identifier", in: "path", pointer: "identifier" }] }),
    params: { identifier: "Eduardo Peña/1 a+b@example.com~*'()!" }, apiKey: API_KEY, vault: {},
  },
  {
    name: "query template overridden by a mapped param",
    binding: bind({ method: "GET", pathTemplate: "/lists", contentType: undefined, queryTemplate: { sort: "desc", limit: "50" }, params: [{ name: "limit", in: "query", pointer: "limit" }] }),
    params: { limit: 5 }, apiKey: API_KEY, vault: {},
  },
  {
    name: "body template with placeholders and array pointer",
    binding: bind({ pathTemplate: "/contacts/lists", bodyTemplate: { name: "<name>", tags: ["<tag>", "keep"], nested: { x: "<x>", y: 1 }, keep: "value" }, params: [
      { name: "name", in: "body", pointer: "/name" }, { name: "first", in: "body", pointer: "/items/0/id" }, { name: "slashKey", in: "body", pointer: "/a~1b/c~0d" },
    ] }),
    params: { name: "mc-test-list", first: 7, slashKey: "s" }, apiKey: API_KEY, vault: {},
  },
  {
    name: "form body",
    binding: bind({ contentType: "form", pathTemplate: "/form", params: [
      { name: "name", in: "body", pointer: "/name" }, { name: "meta", in: "body", pointer: "/meta" },
      { name: "n", in: "body", pointer: "/n" }, { name: "ok", in: "body", pointer: "/ok" }, { name: "accent", in: "body", pointer: "/accent" },
    ] }),
    params: { name: "a b&c=d~*'()", meta: { k: "v" }, n: 1.5, ok: true, accent: "Peña" }, apiKey: API_KEY, vault: {},
  },
  {
    name: "multipart body",
    binding: bind({ contentType: "multipart", pathTemplate: "/import", params: [{ name: "fileBody", in: "body", pointer: "/fileBody" }, { name: "listIds", in: "body", pointer: "/listIds" }] }),
    params: { fileBody: "EMAIL\nmc-test-1@example.com", listIds: [4] }, apiKey: API_KEY, vault: {},
  },
  {
    name: "private session with every secret kind",
    binding: session({
      pathTemplate: "/api/v2/{workspace}/lists",
      auth: { type: "session", ref: "brevo:storageState", headers: [
        { name: "x-static", source: { kind: "static", value: "1" } },
        { name: "x-csrf-token", source: { kind: "cookie", cookie: "XSRF-TOKEN" } },
        { name: "authorization", source: { kind: "localStorage", origin: "https://app.brevo.com", key: "authToken", prefix: "Bearer " } },
        { name: "x-vault", source: { kind: "vault", ref: "brevo:sessionHeader:x" } },
        { name: "x-missing", source: { kind: "cookie", cookie: "nope" } },
      ] },
      bodySecrets: [{ pointer: "/csrf", source: { kind: "cookie", cookie: "XSRF-TOKEN" } }],
      urlSecrets: [{ in: "path", key: "workspace", source: { kind: "vault", ref: "brevo:sessionUrl:ws" } }, { in: "query", key: "sid", source: { kind: "cookie", cookie: "sid" } }],
      params: [{ name: "name", in: "body", pointer: "/name" }],
    }),
    params: { name: "mc-test-list" }, storageState, vault: { "brevo:sessionHeader:x": "vault-fake-666", "brevo:sessionUrl:ws": "ws 1" },
  },
  {
    name: "private request to another host reads cookie by name, sends only matching cookies",
    binding: session({
      baseUrl: "https://api.brevo.com", pathTemplate: "/api/things", method: "GET", contentType: undefined,
      auth: { type: "session", ref: "brevo:storageState", headers: [{ name: "x-sid", source: { kind: "cookie", cookie: "sid" } }, { name: "x-ls", source: { kind: "localStorage", origin: "https://other.brevo.com", key: "authToken" } }] },
    }),
    params: {}, storageState, vault: {},
  },
  {
    name: "get with a body param sends no payload",
    binding: bind({ method: "GET", pathTemplate: "/search", contentType: undefined, params: [{ name: "q", in: "body", pointer: "/q" }] }),
    params: { q: "x" }, apiKey: API_KEY, vault: {},
  },
  {
    name: "null and missing params",
    binding: bind({ pathTemplate: "/n", params: [{ name: "a", in: "body", pointer: "/a" }, { name: "b", in: "body", pointer: "/b" }, { name: "q", in: "query", pointer: "q" }] }),
    params: { a: null }, apiKey: API_KEY, vault: {},
  },
  {
    name: "whole-body pointer",
    binding: bind({ method: "PUT", pathTemplate: "/whole", params: [{ name: "body", in: "body", pointer: "" }] }),
    params: { body: [{ email: "mc-test-2@example.com" }] }, apiKey: API_KEY, vault: {},
  },
  {
    name: "delete with numeric path param",
    binding: bind({ method: "DELETE", pathTemplate: "/contacts/{id}", contentType: undefined, params: [{ name: "id", in: "path", pointer: "id" }] }),
    params: { id: 42 }, apiKey: API_KEY, vault: {},
  },
  {
    name: "no api key saved sends an empty header",
    binding: bind({ method: "GET", pathTemplate: "/account", contentType: undefined }),
    params: {}, vault: {},
  },
];

export const cookieCases: { name: string; storageState: unknown; url: string }[] = [
  { name: "app host", storageState, url: "https://app.brevo.com/api/x" },
  { name: "app host outside the sid path", storageState, url: "https://app.brevo.com/apix" },
  { name: "dot domain to sibling host", storageState, url: "https://api.brevo.com/v3/x" },
  { name: "dot domain to bare domain", storageState, url: "https://brevo.com/" },
  { name: "secure cookies on http", storageState, url: "http://app.brevo.com/api/x" },
  { name: "unrelated host", storageState, url: "https://example.org/" },
  { name: "path equal to cookie path", storageState, url: "https://app.brevo.com/api" },
  { name: "no cookies", storageState: { cookies: [], origins: [] }, url: "https://app.brevo.com/" },
];

const ATTR_ONE_OF = {
  type: "object",
  properties: { attributes: { type: "object", additionalProperties: { oneOf: [
    { type: "number", format: "double" }, { type: "integer" }, { type: "string" }, { type: "boolean" }, { type: "array", items: { type: "string" } },
  ] } } },
};
const one = (type: string, extra: object = {}) => ({ type: "object", properties: { v: { type, ...extra } } });

export const validationCases: { name: string; schema: object; params: Record<string, unknown> }[] = [
  { name: "required missing", schema: { type: "object", properties: { email: { type: "string" } }, required: ["email"] }, params: {} },
  { name: "unknown param", schema: { type: "object", properties: { a: { type: "string" } }, additionalProperties: false }, params: { x: 1 } },
  { name: "missing and unknown", schema: { type: "object", properties: { a: { type: "string" } }, required: ["a"], additionalProperties: false }, params: { x: 1 } },
  { name: "integer from string", schema: one("integer"), params: { v: "3" } },
  { name: "integer from fractional string", schema: one("integer"), params: { v: "3.5" } },
  { name: "integer from bad string", schema: one("integer"), params: { v: "abc" } },
  { name: "integer from boolean", schema: one("integer"), params: { v: true } },
  { name: "integer from null", schema: one("integer"), params: { v: null } },
  { name: "integer from empty string", schema: one("integer"), params: { v: "" } },
  { name: "number from string", schema: one("number"), params: { v: "1.5" } },
  { name: "boolean from string true", schema: one("boolean"), params: { v: "true" } },
  { name: "boolean from string false", schema: one("boolean"), params: { v: "false" } },
  { name: "boolean from 1", schema: one("boolean"), params: { v: 1 } },
  { name: "boolean from other string", schema: one("boolean"), params: { v: "yes" } },
  { name: "boolean from null", schema: one("boolean"), params: { v: null } },
  { name: "string from number", schema: one("string"), params: { v: 3 } },
  { name: "string from float", schema: one("string"), params: { v: 1.5 } },
  { name: "string from boolean", schema: one("string"), params: { v: true } },
  { name: "string from null", schema: one("string"), params: { v: null } },
  { name: "string from object", schema: one("string"), params: { v: { a: 1 } } },
  { name: "nullable string keeps null", schema: { type: "object", properties: { v: { type: ["string", "null"] } } }, params: { v: null } },
  { name: "multi-type from string", schema: { type: "object", properties: { v: { type: ["integer", "boolean"] } } }, params: { v: "true" } },
  { name: "array items coerced", schema: { type: "object", properties: { ids: { type: "array", items: { type: "integer" } } } }, params: { ids: ["1", "2"] } },
  { name: "scalar is not wrapped in an array", schema: { type: "object", properties: { ids: { type: "array", items: { type: "integer" } } } }, params: { ids: 1 } },
  { name: "nested object coerced", schema: { type: "object", properties: { attributes: { type: "object", properties: { AGE: { type: "integer" } } } } }, params: { attributes: { AGE: "30" } } },
  { name: "additionalProperties schema coerced", schema: { type: "object", properties: { m: { type: "object", additionalProperties: { type: "integer" } } } }, params: { m: { a: "1", b: 2 } } },
  { name: "oneOf string number", schema: ATTR_ONE_OF, params: { attributes: { AGE: "30" } } },
  { name: "oneOf integer", schema: ATTR_ONE_OF, params: { attributes: { AGE: 30 } } },
  { name: "oneOf float", schema: ATTR_ONE_OF, params: { attributes: { AGE: 1.5 } } },
  { name: "oneOf boolean", schema: ATTR_ONE_OF, params: { attributes: { OPT: true } } },
  { name: "oneOf text", schema: ATTR_ONE_OF, params: { attributes: { FNAME: "Eduardo" } } },
  { name: "oneOf array", schema: ATTR_ONE_OF, params: { attributes: { TAGS: ["a"] } } },
  { name: "enum after coercion", schema: one("integer", { enum: [1, 2] }), params: { v: "2" } },
  { name: "enum fail", schema: one("string", { enum: ["a", "b"] }), params: { v: "c" } },
  { name: "minimum fail", schema: one("integer", { minimum: 1 }), params: { v: 0 } },
  { name: "maximum ok", schema: one("integer", { maximum: 50 }), params: { v: "50" } },
  { name: "maxLength fail", schema: one("string", { maxLength: 3 }), params: { v: "abcd" } },
  { name: "minLength ok", schema: one("string", { minLength: 1 }), params: { v: "a" } },
  { name: "pattern fail", schema: one("string", { pattern: "^[a-z]+$" }), params: { v: "A1" } },
  { name: "email ok", schema: one("string", { format: "email" }), params: { v: "mc-test+1@example.com" } },
  { name: "email bad", schema: one("string", { format: "email" }), params: { v: "nope" } },
  { name: "date-time ok", schema: one("string", { format: "date-time" }), params: { v: "2026-12-17T10:00:00Z" } },
  { name: "date-time with offset ok", schema: one("string", { format: "date-time" }), params: { v: "2026-12-17T10:00:00.123+02:00" } },
  { name: "date-time without zone", schema: one("string", { format: "date-time" }), params: { v: "2026-12-17T10:00:00" } },
  { name: "date-time bad", schema: one("string", { format: "date-time" }), params: { v: "2026-12-17" } },
  { name: "date ok", schema: one("string", { format: "date" }), params: { v: "2026-12-17" } },
  { name: "date bad day", schema: one("string", { format: "date" }), params: { v: "2026-02-30" } },
  { name: "date bad", schema: one("string", { format: "date" }), params: { v: "17/12/2026" } },
  { name: "uuid ok", schema: one("string", { format: "uuid" }), params: { v: "123e4567-e89b-12d3-a456-426614174000" } },
  { name: "uuid urn ok", schema: one("string", { format: "uuid" }), params: { v: "urn:uuid:123e4567-e89b-12d3-a456-426614174000" } },
  { name: "uuid bad", schema: one("string", { format: "uuid" }), params: { v: "123" } },
  { name: "url ok", schema: one("string", { format: "url" }), params: { v: "https://example.com/a?b=c" } },
  { name: "url bad", schema: one("string", { format: "url" }), params: { v: "not a url" } },
  { name: "url ftp", schema: one("string", { format: "url" }), params: { v: "ftp://example.com/file" } },
  { name: "url no scheme", schema: one("string", { format: "url" }), params: { v: "example.com" } },
  { name: "uri ok", schema: one("string", { format: "uri" }), params: { v: "mailto:a@example.com" } },
  { name: "uri bad", schema: one("string", { format: "uri" }), params: { v: "nope" } },
  { name: "hostname ok", schema: one("string", { format: "hostname" }), params: { v: "app.brevo.com" } },
  { name: "hostname bad", schema: one("string", { format: "hostname" }), params: { v: "bad_host!" } },
  { name: "byte ok", schema: one("string", { format: "byte" }), params: { v: "aGVsbG8=" } },
  { name: "byte bad", schema: one("string", { format: "byte" }), params: { v: "!!" } },
  { name: "int64 ok", schema: one("integer", { format: "int64" }), params: { v: 5 } },
  { name: "int64 from string", schema: one("integer", { format: "int64" }), params: { v: "7" } },
  { name: "double ok", schema: one("number", { format: "double" }), params: { v: 1.5 } },
  { name: "unknown format objectID", schema: one("string", { format: "objectID" }), params: { v: "anything" } },
  { name: "unknown format uuidv4", schema: one("string", { format: "uuidv4" }), params: { v: "x" } },
  { name: "unknown format mobile", schema: one("string", { format: "mobile" }), params: { v: "x" } },
  { name: "format on non-string ignored", schema: one("integer", { format: "email" }), params: { v: 3 } },
  { name: "empty object", schema: { type: "object" }, params: {} },
  { name: "default not applied", schema: one("integer", { default: 5 }), params: {} },
];

const w = (params: unknown, extra: object = {}) => ({ params, resource: "contacts", ...extra });
const r = (body: unknown, extra: object = {}) => ({ body, resource: "contacts", ...extra });
const email = "mc-test-3@example.com";

export const verifyCases: { name: string; write: object; read: object }[] = [
  { name: "create: email seen", write: w({ email: "eduardo@example.com", listIds: [2] }), read: r({ contacts: [{ email: "eduardo@example.com" }] }) },
  { name: "create: free text case-insensitive", write: w({ attributes: { FNAME: "Eduardo Silva" } }), read: r({ attributes: { FNAME: "eduardo silva" } }) },
  { name: "create: single short word is not evidence", write: w({ attributes: { FNAME: "Eduardo" } }), read: r({ attributes: { FNAME: "Eduardo" } }) },
  { name: "create: nothing seen", write: w({ name: "VIP" }), read: r({ items: [] }) },
  { name: "create: placeholders ignored", write: w({ name: "<name>" }), read: r({ x: "<name>" }) },
  { name: "create: empty params", write: w({}), read: r({ x: "anything" }) },
  { name: "create: read echoing its own query", write: w({ email: "eduardo@example.com" }), read: r({ query: "eduardo@example.com", results: [] }, { params: { q: "eduardo@example.com" } }) },
  { name: "create: new id in read", write: w({}, { responseBody: { id: 42 } }), read: r({ contacts: [{ id: 42 }] }) },
  { name: "create: listId key counts", write: w({}, { responseBody: { listId: 9 } }), read: r({ lists: [{ id: 9 }] }) },
  { name: "create: id-like word does not count", write: w({}, { responseBody: { paid: 42 } }), read: r({ contacts: [{ id: 42 }] }) },
  { name: "create: id only in truncated text", write: w({}, { responseBody: { id: 42 } }), read: r('[{"id":7,"modifiedAt":"2026-12-17T10:42:07Z"}…[truncated]') },
  { name: "create: other resource", write: w({ email }), read: { body: { email }, resource: "lists" } },
  { name: "create: read failed", write: w({ email }), read: r({ email }, { status: 500 }) },
  { name: "create: mc-test value", write: w({ name: "mc-test-x" }), read: r({ lists: [{ name: "MC-TEST-X" }] }) },
  { name: "create: long value", write: w({ code: "abcdefghijklmn" }), read: r({ code: "abcdefghijklmn" }) },
  { name: "create: long digits are not distinctive", write: w({ phone: "1234567890123" }), read: r({ phone: "1234567890123" }) },
  { name: "update: old value", write: w({ id: 5, name: "mc-test renamed" }, { verb: "update" }), read: r({ id: 5, name: "old name" }) },
  { name: "update: new value", write: w({ id: 5, name: "mc-test renamed" }, { verb: "update" }), read: r({ id: 5, name: "mc-test renamed" }) },
  { name: "update: id only", write: w({ id: 5, n: 3 }, { verb: "update", responseBody: { id: 5 } }), read: r({ id: 5, n: 3 }) },
  { name: "delete: targeted empty list", write: w({ identifier: email }, { verb: "delete" }), read: r({ contacts: [] }, { params: { email } }) },
  { name: "delete: targeted still listed", write: w({ identifier: email }, { verb: "delete" }), read: r({ contacts: [{ email }] }, { params: { email } }) },
  { name: "delete: single object back", write: w({ identifier: email }, { verb: "delete" }), read: r({ email, id: 7 }, { params: { identifier: email } }) },
  { name: "delete: 404", write: w({ identifier: email }, { verb: "delete" }), read: r({ code: "document_not_found" }, { params: { identifier: email }, status: 404 }) },
  { name: "delete: untargeted listing", write: w({ identifier: email }, { verb: "delete" }), read: r({ contacts: [] }, { params: {} }) },
  { name: "delete: by id 404", write: w({ id: 77 }, { verb: "delete" }), read: r(null, { params: { id: 77 }, status: 404 }) },
  { name: "delete: by id 500", write: w({ id: 77 }, { verb: "delete" }), read: r(null, { params: { id: 77 }, status: 500 }) },
  { name: "delete: targeted text body", write: w({ id: 77 }, { verb: "delete" }), read: r("cut…[truncated]", { params: { id: 77 } }) },
  { name: "delete: targeted array without the id", write: w({ id: 77 }, { verb: "delete" }), read: r({ lists: [{ id: 78 }] }, { params: { id: 77 } }) },
  { name: "delete: targeted array with the id", write: w({ id: 77 }, { verb: "delete" }), read: r({ lists: [{ id: 77 }] }, { params: { id: 77 } }) },
  { name: "resource case-insensitive", write: w({ email }), read: { body: { email }, resource: "Contacts" } },
  { name: "delete: targeted empty text body", write: w({ id: 77 }, { verb: "delete" }), read: r("", { params: { id: 77 } }) },
  { name: "create: null status", write: w({ email }), read: r({ email }, { status: null }) },
];

const KNOWN = ["secretvalue123", "abc"];
const sessionJson = JSON.stringify({
  cookies: [
    { name: "sid", value: "plainvalue", httpOnly: true }, { name: "XSRF-TOKEN", value: "csrfval1", httpOnly: false },
    { name: "ui", value: "contacts", httpOnly: false }, { name: "x", value: "abc123def456ghi789jkl0", httpOnly: false },
    { name: "_ga", value: "GA1.2.3456789012.1234567890", httpOnly: true }, { name: "short", value: "abc", httpOnly: true },
  ],
  origins: [{ origin: "https://app.brevo.com", localStorage: [{ name: "authToken", value: "tokval99" }, { name: "theme", value: "dark-mode" }, { name: "n", value: "eyJhbGciOiJI.eyJzdWIiOiIx.c2ln" }] }],
});

export const redactCases: { name: string; fn: "value" | "headers" | "url" | "expand" | "scan"; input: unknown; known: string[] }[] = [
  { name: "headers", fn: "headers", known: KNOWN, input: { cookie: "a=b", "x-api-key": "k", "x-csrf-token": "t", "x-session-id": "s", accept: "application/json", "x-custom": "has secretvalue123 inside", "user-agent": "real.person@gmail.com" } },
  {
    name: "value: keys, known values, patterns and emails", fn: "value", known: KNOWN, input: {
      password: "p", apiKey: "k", api_key: "k2", auth: "a", x_auth: "b", authorization: "c", author: "not secret", n: 5, sessionId: null,
      token: { deep: "x" }, nested: { ok: "text with secretvalue123", email: "real.person@gmail.com", ex: "eduardo@example.com", other: "other@corp.io", again: "Real.Person@gmail.com" },
      arr: ["xkeysib-0123456789abcdef0123456789", "eyJhbGciOiJI.eyJzdWIiOiIx.c2lnbmF0dXJl", "Bearer abcdefghijklmnopqrstuvwxyz", "xsmtpsib-0123456789abcdef0123456789", "sk-ant-api03-abcdefghijklmnopqrstuv"],
    },
  },
  { name: "value: short known value is kept", fn: "value", known: KNOWN, input: "abc and secretvalue123" },
  { name: "value: plain string", fn: "value", known: [], input: "nothing to hide" },
  { name: "url: query key, path value, email", fn: "url", known: KNOWN, input: "https://app.brevo.com/api/secretvalue123/x?token=abc&q=hello world&email=real.person@gmail.com&n=1" },
  { name: "url: encoded path", fn: "url", known: KNOWN, input: "https://api.brevo.com/v3/contacts/Pe%C3%B1a%20x%40example.com" },
  { name: "url: not a url", fn: "url", known: KNOWN, input: "not a url secretvalue123" },
  { name: "expand: session json", fn: "expand", known: [], input: [sessionJson, "xkeysib-fake-0123456789", "short", "not json at all"] },
  { name: "scan: patterns and known values", fn: "scan", known: KNOWN, input: "key xkeysib-0123456789abcdef0123456789 jwt eyJhbGciOiJI.eyJzdWIiOiIx.c2lnbmF0dXJl secretvalue123 abc" },
  { name: "scan: clean", fn: "scan", known: KNOWN, input: "nothing here" },
];

/** shapeOf (server/catalog/shape.ts): what committed evidence keeps of an answer. Values are wrapped so a top-level null survives JSON. */
const deep = (n: number): unknown => (n === 0 ? 1 : { a: deep(n - 1) });
export const shapeCases: { name: string; value: unknown }[] = [
  { name: "types", value: { id: 7, name: "Felipe Co", tags: ["vip", "x"], ok: true, n: null, price: 1.5, whole: 2.0, neg: -3 } },
  { name: "empty array, plain string, null", value: [[], "plain", null] },
  { name: "array shaped by its first item", value: [{ a: 1 }, { b: "x" }] },
  { name: "data keys", value: { "maria.silva@gmail.com": { a: 1 }, "Maria Silva": 2, "mc-test-a@example.com": 3, ["k".repeat(41)]: 4, ["k".repeat(40)]: 5, ok: 6 } },
  { name: "key length counts UTF-16 units", value: { ["😀".repeat(21)]: 1, ["😀".repeat(20)]: 2, "naïve key": 3, "tab\tkey": 4 } },
  { name: "depth 8 stops", value: deep(10) },
];

export const vaultCase = {
  keyHex: "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff",
  entries: { "brevo:apiKey": API_KEY, "brevo:storageState": JSON.stringify(storageState), "brevo:appOrigin": "https://app.brevo.com", "brevo:sessionHeader:x": "Peña ✓" },
};
