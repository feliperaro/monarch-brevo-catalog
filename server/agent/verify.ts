const PLACEHOLDER = /^<[^<>]+>$/;
const EMAIL = /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i;
/** id, ID, uuid, contactId, list_id, _id … but not words that merely end in "id" (paid, valid). Case-sensitive on purpose. */
const ID_KEY = /^(_?id|ID|Id|uuid|UUID|identifier|[a-z][a-zA-Z0-9]*(Id|ID|Uuid)|[a-zA-Z][a-zA-Z0-9]*_(id|uuid))$/;

/** Strings a later read could only contain if the write happened: emails, mc-test- data, free text (has a space) or long values. Enum-like words never count. */
function needles(v: unknown, out: string[] = []): string[] {
  if (typeof v === "string") {
    const s = v.trim();
    if (!PLACEHOLDER.test(s) && (EMAIL.test(s) || /mc-test/i.test(s) || (s.length >= 6 && /\s/.test(s)) || (s.length >= 12 && !/^\d+$/.test(s)))) out.push(s.toLowerCase());
  } else if (Array.isArray(v)) v.forEach((x) => needles(x, out));
  else if (v && typeof v === "object") Object.values(v).forEach((x) => needles(x, out));
  return out;
}

/** Values of id-like keys anywhere in a JSON value. */
function ids(v: unknown, out: Set<string> = new Set(), depth = 0): Set<string> {
  if (depth > 8) return out;
  if (Array.isArray(v)) v.forEach((x) => ids(x, out, depth + 1));
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) {
    if (ID_KEY.test(k) && (typeof x === "number" || (typeof x === "string" && x.length >= 2))) out.add(String(x));
    else ids(x, out, depth + 1);
  }
  return out;
}

const text = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v ?? "")).toLowerCase();

export type WriteEvidence = { params: unknown; resource: string; responseBody?: unknown; verb?: string };
export type ReadEvidence = { body: unknown; resource: string; params?: unknown; status?: number };

/** Every primitive value in the read's own params, lower-cased: what the read asked for. */
function askedValues(v: unknown, out: Set<string> = new Set()): Set<string> {
  if (v === null || v === undefined) return out;
  if (typeof v !== "object") out.add(String(v).toLowerCase());
  else Object.values(v as object).forEach((x) => askedValues(x, out));
  return out;
}

const hasArray = (v: unknown, depth = 0): boolean =>
  Array.isArray(v) || (depth < 3 && !!v && typeof v === "object" && Object.values(v).some((x) => hasArray(x, depth + 1)));

/** Does any array element (at any depth) carry one of these ids or values? */
function inArrays(v: unknown, idSet: Set<string>, values: string[], depth = 0): boolean {
  if (depth > 8 || !v || typeof v !== "object") return false;
  if (Array.isArray(v)) return v.some((x) => [...ids(x)].some((id) => idSet.has(id)) || values.some((n) => text(x).includes(n)) || inArrays(x, idSet, values, depth + 1));
  return Object.values(v).some((x) => inArrays(x, idSet, values, depth + 1));
}

const isEmpty = (v: unknown) => v === null || v === undefined || v === "" || (typeof v === "object" && Object.keys(v as object).length === 0);

/**
 * Deletes: a later lookup of the same resource that asks for the deleted item (by id or a distinctive value) and
 * either answers 404, or succeeds without it (a search or listing whose items do not include it, or an empty answer).
 * A plain listing that did not ask for it proves nothing.
 */
function deleteVerified(w: WriteEvidence, r: ReadEvidence): boolean {
  const idSet = ids(w.params);
  const values = needles(w.params);
  const asked = askedValues(r.params);
  const targeted = [...idSet].some((x) => asked.has(x.toLowerCase())) || values.some((n) => asked.has(n));
  if (!targeted) return false;
  if (r.status === 404) return true;
  if (r.status !== undefined && (r.status < 200 || r.status >= 300)) return false;
  if (typeof r.body === "string") return false; // cut-off text: cannot tell
  if (isEmpty(r.body)) return true;
  return hasArray(r.body) ? !inArrays(r.body, idSet, values) : false; // a single object back means it still exists
}

/**
 * A write is verified by a later successful read of the same resource. Other resources never count: small ids
 * like 3 recur across resources (contact 3, list 3).
 * - create / send / other: the read returns an id the write's response returned, or a distinctive value the write sent
 *   that the read did not itself ask for.
 * - update: the read returns the new distinctive values (an id alone only shows the item exists).
 * - delete: see deleteVerified.
 * Ids are matched only in parsed JSON, never by searching text (a cut-off body is a string).
 */
export function isVerifiedBy(w: WriteEvidence, r: ReadEvidence): boolean {
  return verificationEvidence(w, r) !== null;
}

/** Test data (mc-test-…, @example.com) can be shown as evidence; any other value the write sent is the user's data. */
const isTestNeedle = (n: string) => n.startsWith("mc-test-") || /@example\.(com|org|net)$/.test(n);

/**
 * What made the read verify the write ("eduardo@example.com", "id 42", "lookup answered 404"), or null when it does not.
 * It is committed with the replay, so a matching value that is not test data is never repeated: an id is named instead.
 */
export function verificationEvidence(w: WriteEvidence, r: ReadEvidence): string | null {
  if (w.resource.toLowerCase() !== r.resource.toLowerCase()) return null;
  if (w.verb === "delete") return deleteVerified(w, r) ? (r.status === 404 ? "lookup answered 404" : "lookup no longer contains it") : null;
  if (r.status !== undefined && (r.status < 200 || r.status >= 300)) return null;
  const asked = text(r.params);
  const hay = text(r.body);
  const value = needles(w.params).find((n) => hay.includes(n) && !asked.includes(n));
  const shown = value === undefined ? undefined : isTestNeedle(value) ? value : "a value it sent";
  if (w.verb === "update") return shown ?? null;
  if (typeof r.body !== "string") {
    const seen = ids(r.body);
    for (const id of ids(w.responseBody)) if (seen.has(id)) return value !== undefined && isTestNeedle(value) ? value : `id ${id}`;
  }
  return shown ?? null;
}
