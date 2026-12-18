import type { Action, Binding } from "../../server/catalog/schema";

export const pubBinding = (over: Partial<Binding> = {}): Binding => ({
  kind: "public", method: "POST", baseUrl: "https://api.brevo.com/v3", pathTemplate: "/contacts",
  auth: { type: "apiKey", header: "api-key", ref: "brevo:apiKey" },
  inputSchema: { type: "object", properties: { email: { type: "string" } }, required: ["email"] },
  params: [{ name: "email", in: "body", pointer: "/email" }],
  source: { type: "openapi", operationId: "createContact" }, ...over,
});

export const privBinding = (over: Partial<Binding> = {}): Binding => ({
  kind: "private", method: "POST", baseUrl: "https://app.brevo.com", pathTemplate: "/api/contacts",
  auth: { type: "session", ref: "brevo:storageState", headers: [] },
  inputSchema: { type: "object", properties: { email: { type: "string" } }, required: ["email"] },
  params: [{ name: "email", in: "body", pointer: "/email" }],
  bodyTemplate: { email: "<email>" },
  source: { type: "capture", captureIds: ["cap1"] }, ...over,
});

export const action = (over: Partial<Action> & Pick<Action, "id">): Action => ({
  name: over.id, description: "", resource: "contacts", verb: "create", tags: [], visibility: "public",
  bindings: [pubBinding()], replay: { status: "untested", runs: [] }, ...over,
});

export const fixtureActions: Action[] = [
  action({ id: "contacts.createContact", name: "Create a contact", description: "Creates a new contact in your account", tags: ["contacts"] }),
  action({ id: "contacts.addToList", name: "Add existing contacts to a list", description: "Add contacts to a contact list by email", resource: "contacts", tags: ["lists"] }),
  action({ id: "emailCampaigns.create", name: "Create an email campaign", description: "Create an email campaign", resource: "emailCampaigns" }),
  action({ id: "campaigns.duplicate", name: "Duplicate an email campaign", description: "Copy an existing campaign draft", resource: "emailCampaigns", visibility: "private", bindings: [privBinding()] }),
  action({ id: "lists.getLists", name: "Get all the lists", description: "Retrieve contact lists", resource: "contacts", verb: "read" }),
];
