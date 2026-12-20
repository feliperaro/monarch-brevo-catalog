import { test, expect } from "vitest";
import { labelCluster, clusterToAction, type Label } from "../../server/discovery/label";
import { clusterExchanges } from "../../server/discovery/normalize";
import { headerRecipes } from "../../server/discovery/authRecipe";
import { exchanges, appOrigin, storageState } from "../fixtures/exchanges";
import { action } from "../fixtures/actions";
import type { LlmClient } from "../../server/llm";

const clusters = clusterExchanges(exchanges, appOrigin);
const segCluster = clusters.find((c) => c.pathTemplate === "/api/segments")!;
const listCluster = clusters.find((c) => c.pathTemplate === "/api/lists/{id}")!;
const dupCluster = clusters.find((c) => c.pathTemplate === "/v2/campaigns/{id}/duplicate")!;
const { recipes } = headerRecipes(segCluster.samples, storageState, "brevo", segCluster.key, []);
const ctx = { product: "brevo", captureIds: ["cap1", "cap2"], recipes };

const segLabel: Label = {
  isBusinessAction: true, id: "segments.create", name: "Create a segment", description: "Creates a dynamic contact segment",
  resource: "segments", verb: "create", sameAsOperationId: null,
  params: [{ name: "name", in: "body", pointer: "/name", description: "Segment name", required: true }],
};

function fakeParse(output: unknown, stop_reason = "end_turn") {
  const calls: any[] = [];
  const client = {
    beta: { messages: { create: async () => { throw new Error("unused"); } } },
    messages: { parse: async (p: any) => { calls.push(p); return { parsed_output: output, stop_reason, content: [] }; } },
  } as unknown as LlmClient;
  return { client, calls };
}

test("private-only cluster becomes a private action with capture refs and a body template", () => {
  const a = clusterToAction(segCluster, segLabel, ctx);
  expect(a).toMatchObject({ visibility: "private", verb: "create", id: "segments.create", name: "Create a segment" });
  expect(a.bindings[0]).toMatchObject({
    kind: "private", method: "POST", baseUrl: "https://app.brevo.com", pathTemplate: "/api/segments", contentType: "json",
    auth: { type: "session", ref: "brevo:storageState", headers: recipes }, source: { type: "capture", captureIds: ["cap1", "cap2"] },
  });
  expect(a.bindings[0].params).toContainEqual({ name: "name", in: "body", pointer: "/name" });
  expect(a.bindings[0].bodyTemplate).toEqual({ name: "<name>", type: "dynamic" });
  expect(a.bindings[0].inputSchema).toMatchObject({ type: "object", properties: { name: { type: "string", description: "Segment name" } }, required: ["name"] });
});

test("path placeholders are renamed to the labelled path params", () => {
  const a = clusterToAction(dupCluster, {
    ...segLabel, id: "campaigns.duplicate", name: "Duplicate an email campaign", resource: "campaigns", verb: "create",
    params: [{ name: "campaignId", in: "path", pointer: "campaignId", description: "Campaign id", required: true }],
  }, ctx);
  expect(a.bindings[0].pathTemplate).toBe("/v2/campaigns/{campaignId}/duplicate");
  expect(a.bindings[0].inputSchema.required).toEqual(["campaignId"]);
});

test("unlabelled path placeholders still become required params", () => {
  const a = clusterToAction(dupCluster, { ...segLabel, params: [] }, ctx);
  expect(a.bindings[0].pathTemplate).toBe("/v2/campaigns/{id}/duplicate");
  expect(a.bindings[0].params).toContainEqual({ name: "id", in: "path", pointer: "id" });
  expect(a.bindings[0].inputSchema.required).toEqual(["id"]);
});

test("matched cluster merges into the public action as 'both' with the public id", () => {
  const getList = action({ id: "contacts.getList", name: "Get a list's details", verb: "read" });
  const a = clusterToAction(listCluster, { ...segLabel, id: "lists.get", verb: "read", sameAsOperationId: "createContact", params: [{ name: "listId", in: "path", pointer: "listId", description: "", required: true }] }, { ...ctx, publicMatch: getList });
  expect(a.id).toBe("contacts.getList");
  expect(a.name).toBe("Get a list's details");
  expect(a.visibility).toBe("both");
  expect(a.bindings.map((b) => b.kind)).toEqual(["public", "private"]);
});

test("labelCluster sends redacted samples and public candidates, never headers", async () => {
  const { client, calls } = fakeParse(segLabel);
  const r = await labelCluster(segCluster, [action({ id: "contacts.createContact" })], client);
  expect(r).toEqual(segLabel);
  const sent = JSON.stringify(calls[0]);
  expect(sent).not.toContain("s3ss10n");
  expect(sent).not.toContain("abc123xsrfvalue");
  expect(sent).toContain("contacts.createContact");
  expect(calls[0].output_config.effort).toBe("low");
  expect(calls[0].model).toBeTruthy();
});

test("labelCluster returns null for non-business endpoints and refusals, and throws on API errors", async () => {
  expect(await labelCluster(segCluster, [], fakeParse({ ...segLabel, isBusinessAction: false }).client)).toBeNull();
  expect(await labelCluster(segCluster, [], fakeParse(segLabel, "refusal").client)).toBeNull();
  const broken = { beta: { messages: {} }, messages: { parse: async () => { throw new Error("529 overloaded"); } } } as unknown as LlmClient;
  await expect(labelCluster(segCluster, [], broken)).rejects.toThrow(/529/);
});

test("labelCluster sends each public candidate's resource and asks the model to reuse it", async () => {
  const { client, calls } = fakeParse(segLabel);
  await labelCluster(listCluster, [action({ id: "contacts.getLists", resource: "contacts" })], client);
  const user = JSON.parse(calls[0].messages[0].content);
  expect(user.publicCandidates[0]).toMatchObject({ id: "contacts.getLists", resource: "contacts" });
  expect(calls[0].system).toMatch(/resource: when a public candidate is about the same kind of object, use its resource exactly/);
});
