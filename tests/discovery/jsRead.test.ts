import { test, expect } from "vitest";
import { appShellUrl, chunkUrls, crosscheck, internalHosts, readPublicJs, scriptUrls } from "../../server/discovery/jsRead";

// Same fixtures as python/tests/test_js_discovery.py: the two readers must agree.
const SHELL = `<html><head><link href="https://product-homepage.brevo.com/remoteEntryContainer.js">
<script src="https://mfe.brevo.com/spa-mfe.app.5d16.js"></script><script src="/static/main.js"></script></head></html>`;
const LOADER = 'g.u=e=>"spa-mfe."+(550===e?"CommonBanner":e)+"."+{99:"0e25",422:"f565"}[e]+".js",g.p="x"';
const BUNDLE = `const A="https://contacts-api-v2.brevo.com",B="//crm-backend-api.brevo.com/crm/backend";
const C="https://designsystem.brevo.com/icons.svg";fetch(A+"/lists/get-lists");`;
const pages: Record<string, string> = {
  "https://app.brevo.com/": SHELL,
  "https://product-homepage.brevo.com/remoteEntryContainer.js": "",
  "https://mfe.brevo.com/spa-mfe.app.5d16.js": LOADER,
  "https://app.brevo.com/static/main.js": "",
  "https://mfe.brevo.com/spa-mfe.99.0e25.js": BUNDLE,
  "https://mfe.brevo.com/spa-mfe.422.f565.js": 'x="https://segments-api.brevo.com/segment"',
};

test("scriptUrls reads absolute and relative js from the app shell, in page order", () => {
  expect(scriptUrls(SHELL, "https://app.brevo.com/")).toEqual([
    "https://product-homepage.brevo.com/remoteEntryContainer.js",
    "https://mfe.brevo.com/spa-mfe.app.5d16.js",
    "https://app.brevo.com/static/main.js",
  ]);
});

test("chunkUrls expands a webpack chunk map next to the loader", () => {
  expect(chunkUrls(LOADER, "https://mfe.brevo.com/spa-mfe.app.5d16.js")).toEqual([
    "https://mfe.brevo.com/spa-mfe.99.0e25.js",
    "https://mfe.brevo.com/spa-mfe.422.f565.js",
  ]);
});

test("internalHosts keeps api hosts and drops static ones", () => {
  expect(internalHosts(BUNDLE, "brevo.com")).toEqual({ "contacts-api-v2.brevo.com": 1, "crm-backend-api.brevo.com": 1 });
});

test("readPublicJs follows scripts and chunks and counts hosts, each file fetched once", async () => {
  const seen: string[] = [];
  const r = await readPublicJs("https://app.brevo.com/", async (u) => { seen.push(u); return pages[u] ?? ""; }, { maxFiles: 50 });
  expect(r.files).toBe(6);
  expect(r.hosts).toEqual({ "contacts-api-v2.brevo.com": 1, "crm-backend-api.brevo.com": 1, "segments-api.brevo.com": 1 });
  expect(seen.length).toBe(new Set(seen).size);
});

test("readPublicJs stops at maxFiles", async () => {
  expect((await readPublicJs("https://app.brevo.com/", async () => SHELL, { maxFiles: 2 })).files).toBe(2);
});

test("a file that fails to load counts as read with no hosts; the read goes on", async () => {
  const r = await readPublicJs("https://app.brevo.com/", async (u) => { if (u.endsWith("main.js")) throw new Error("timeout"); return pages[u] ?? ""; }, {});
  expect(r.hosts["segments-api.brevo.com"]).toBe(1);
});

test("crosscheck says which private actions call a host seen in the public js", () => {
  const actions = [
    { id: "contactLists.duplicate", bindings: [{ kind: "private", baseUrl: "https://contacts-api-v2.brevo.com", method: "POST", pathTemplate: "/lists/duplicate" }] },
    { id: "x.other", bindings: [{ kind: "private", baseUrl: "https://other-api.brevo.com", method: "GET", pathTemplate: "/a" }] },
    { id: "contacts.list", bindings: [{ kind: "public", method: "GET", pathTemplate: "/contacts" }] },
  ] as any;
  expect(crosscheck(actions, { "contacts-api-v2.brevo.com": 3 })).toEqual([
    { id: "contactLists.duplicate", call: "POST https://contacts-api-v2.brevo.com/lists/duplicate", hostInPublicJs: true },
    { id: "x.other", call: "GET https://other-api.brevo.com/a", hostInPublicJs: false },
  ]);
});

test("appShellUrl uses the saved app origin, else app.<domain>", () => {
  expect(appShellUrl("https://www.brevo.com", "https://app.brevo.com")).toBe("https://app.brevo.com/");
  expect(appShellUrl("https://www.brevo.com")).toBe("https://app.brevo.com/");
});
