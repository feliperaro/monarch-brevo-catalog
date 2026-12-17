import type { RawExchange } from "../../server/discovery/normalize";

const base = { at: "2026-12-17T00:00:00Z", pageUrl: "https://app.brevo.com/contact/list", status: 200, resourceType: "fetch" };
const json = { "content-type": "application/json; charset=utf-8" };
const ex = (o: Partial<RawExchange> & Pick<RawExchange, "method" | "url">): RawExchange => ({
  ...base, requestHeaders: { accept: "application/json" }, responseHeaders: json, responseBody: "{}", ...o,
});

export const appOrigin = "https://app.brevo.com";
export const cookies = [
  { name: "XSRF-TOKEN", value: "abc123xsrfvalue", domain: ".brevo.com", path: "/", expires: -1, httpOnly: false, secure: true, sameSite: "Lax" as const },
  { name: "sid", value: "s3ss10n", domain: ".brevo.com", path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax" as const },
];
export const storageState = { cookies, origins: [] };

export const exchanges: RawExchange[] = [
  ex({ method: "GET", url: "https://app.brevo.com/api/lists/123", responseBody: '{"id":123,"name":"Newsletter","count":4}' }),
  ex({ method: "GET", url: "https://app.brevo.com/api/lists/123?fields=name", responseBody: '{"id":123,"name":"Newsletter"}' }),
  ex({ method: "GET", url: "https://app.brevo.com/api/lists/987", responseBody: '{"id":987,"name":"VIP"}' }),
  ex({ method: "GET", url: "https://app.brevo.com/api/lists/555", responseBody: '{"id":555,"name":"Other","folderId":2}' }),
  ex({ method: "POST", url: "https://app.brevo.com/api/segments", requestBody: '{"name":"Openers","type":"dynamic","rules":[{"field":"opened","op":"gt","value":1}]}',
    requestHeaders: { accept: "application/json", "content-type": "application/json", "x-csrf-token": "abc123xsrfvalue", cookie: "sid=s3ss10n", "user-agent": "UA", "sec-ch-ua": "x", "content-length": "80", host: "app.brevo.com", "x-app-token": "Zx9vQ2LmN8pR4tY7wK1s" },
    responseBody: '{"id":44,"name":"Openers"}' }),
  ex({ method: "POST", url: "https://app.brevo.com/api/segments", requestBody: '{"name":"Clickers","type":"dynamic"}',
    requestHeaders: { accept: "application/json", "content-type": "application/json", "x-csrf-token": "abc123xsrfvalue", "x-app-token": "Zx9vQ2LmN8pR4tY7wK1s" }, responseBody: '{"id":45,"name":"Clickers"}' }),
  ex({ method: "POST", url: "https://app.brevo.com/v2/campaigns/6f1c2a9e-0b5c-4f43-9c2b-1d2e3f4a5b6c/duplicate", responseBody: '{"id":"new"}' }),
  ex({ method: "GET", url: "https://www.google-analytics.com/g/collect?v=2", responseHeaders: { "content-type": "text/plain" } }),
  ex({ method: "GET", url: "https://app.brevo.com/static/app.4f3a.js", resourceType: "script", responseHeaders: { "content-type": "application/javascript" } }),
  ex({ method: "GET", url: "https://app.brevo.com/contact/list", resourceType: "document", responseHeaders: { "content-type": "text/html" } }),
  ex({ method: "GET", url: "https://app.brevo.com/api/whoami", responseHeaders: { "content-type": "text/html" }, responseBody: "<html>" }),
  ex({ method: "GET", url: "https://api.brevo.com/v3/account", responseBody: '{"email":"x"}' }),
  ex({ method: "GET", url: "https://app.brevo.com/api/thing", status: 0 }),
];
