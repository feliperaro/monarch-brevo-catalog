"""Small catalog actions for tests (shape of catalog.json entries)."""
import json

API = {"type": "apiKey", "header": "api-key", "ref": "brevo:apiKey"}
SESSION = {"type": "session", "ref": "brevo:storageState", "headers": [{"name": "x-csrf-token", "source": {"kind": "cookie", "cookie": "XSRF-TOKEN"}}]}
STORAGE = {"cookies": [{"name": "XSRF-TOKEN", "value": "csrf-fake-111", "domain": ".brevo.com", "path": "/", "expires": -1, "httpOnly": False, "secure": True}], "origins": []}
VAULT = {"brevo:apiKey": "xkeysib-THEKEY-fake-for-python-tests", "brevo:storageState": json.dumps(STORAGE)}


def binding(**over):
    b = {"kind": "public", "method": "GET", "baseUrl": "https://api.brevo.com/v3", "pathTemplate": "/x", "auth": API,
         "inputSchema": {"type": "object"}, "params": [], "source": {"type": "openapi", "operationId": "x"}}
    b.update(over)
    return b


def action(id, verb, resource="contacts", visibility="public", **b):
    return {"id": id, "name": id, "description": f"{verb} {resource}", "resource": resource, "verb": verb, "tags": [resource],
            "visibility": visibility, "bindings": [binding(**b)], "replay": {"status": "untested", "runs": []}}


CREATE_CONTACT = action("contacts.createContact", "create", method="POST", pathTemplate="/contacts", contentType="json",
                        inputSchema={"type": "object", "properties": {"email": {"type": "string", "format": "email"}, "listIds": {"type": "array", "items": {"type": "integer"}}}, "required": ["email"]},
                        params=[{"name": "email", "in": "body", "pointer": "/email"}, {"name": "listIds", "in": "body", "pointer": "/listIds"}])
GET_CONTACT = action("contacts.getContactInfo", "read", pathTemplate="/contacts/{identifier}",
                     inputSchema={"type": "object", "properties": {"identifier": {"type": "string"}}, "required": ["identifier"]},
                     params=[{"name": "identifier", "in": "path", "pointer": "identifier"}])
GET_LISTS = action("contacts.getLists", "read", resource="contacts", pathTemplate="/contacts/lists")
ADD_TO_LIST = action("contacts.addContactToList", "update", method="POST", pathTemplate="/contacts/lists/{listId}/contacts/add", contentType="json",
                     inputSchema={"type": "object", "properties": {"listId": {"type": "integer"}, "emails": {"type": "array", "items": {"type": "string"}}}, "required": ["listId", "emails"]},
                     params=[{"name": "listId", "in": "path", "pointer": "listId"}, {"name": "emails", "in": "body", "pointer": "/emails"}])
DELETE_CONTACT = action("contacts.deleteContact", "delete", method="DELETE", pathTemplate="/contacts/{identifier}",
                        inputSchema={"type": "object", "properties": {"identifier": {"type": "string"}}, "required": ["identifier"]},
                        params=[{"name": "identifier", "in": "path", "pointer": "identifier"}])
SEARCH_POST = action("contacts.searchContacts", "read", method="POST", pathTemplate="/contacts/search", contentType="json")
PRIVATE_LISTS = action("web.contacts.getLists", "read", visibility="private", kind="private", baseUrl="https://app.brevo.com", pathTemplate="/api/lists", auth=SESSION,
                       source={"type": "capture", "captureIds": ["cap-1"]})
SEND_TEST = action("smtp.sendTestTemplate", "send", resource="smtp", method="POST", pathTemplate="/smtp/templates/{templateId}/sendTest", contentType="json",
                   inputSchema={"type": "object", "properties": {"templateId": {"type": "integer"}}, "required": ["templateId"]},
                   params=[{"name": "templateId", "in": "path", "pointer": "templateId"}])
BOTH_LISTS = {**action("contacts.getFolders", "read", pathTemplate="/contacts/folders"), "visibility": "both"}
ALL = [CREATE_CONTACT, GET_CONTACT, GET_LISTS, ADD_TO_LIST, DELETE_CONTACT, SEARCH_POST, PRIVATE_LISTS, SEND_TEST]
