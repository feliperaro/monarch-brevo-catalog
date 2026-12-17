import { findOpenApiSpecs, openApiToActions } from "../server/discovery/openapi";
const r = await findOpenApiSpecs("https://www.brevo.com");
const acts = r!.specs.flatMap((s) => openApiToActions(s, { product: "brevo" }));
const ids = new Set(acts.map((a) => a.id));
console.log("specs", r!.urls.length, "actions", acts.length, "unique ids", ids.size);
const verbs: Record<string, number> = {}; acts.forEach((a) => (verbs[a.verb] = (verbs[a.verb] ?? 0) + 1)); console.log(verbs);
for (const id of ["contacts.createContact", "contacts.addContactToList", "contacts.getLists"]) { const a = acts.find((x) => x.id === id); console.log(id, a ? JSON.stringify(a.bindings[0].params) : "MISSING"); }
console.log("json bytes", JSON.stringify(acts).length);
