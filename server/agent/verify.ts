const PLACEHOLDER = /^<[^<>]+>$/;
const EMAIL = /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i;
/** id, ID, uuid, contactId, list_id, _id … but not words that merely end in "id" (paid, valid). Case-sensitive on purpose. */
const ID_KEY = /^(_?id|ID|Id|uuid|UUID|[a-z][a-zA-Z0-9]*(Id|ID|Uuid)|[a-zA-Z][a-zA-Z0-9]*_(id|uuid))$/;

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

export type WriteEvidence = { params: unknown; resource: string; responseBody?: unknown };
export type ReadEvidence = { body: unknown; resource: string; params?: unknown };

/**
 * A write is verified by a later successful read of the same resource that either
 * - returns an id the write's own response returned, or
 * - returns a distinctive value the write sent, which the read did not itself ask for.
 * Other resources never count: small ids like 3 recur across resources (contact 3, list 3).
 */
export function isVerifiedBy(w: WriteEvidence, r: ReadEvidence): boolean {
  if (w.resource.toLowerCase() !== r.resource.toLowerCase()) return false;
  const created = ids(w.responseBody);
  if (created.size) {
    const seen = typeof r.body === "string" ? null : ids(r.body);
    for (const id of created) if (seen ? seen.has(id) : new RegExp(`\\b${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(String(r.body))) return true;
  }
  const asked = text(r.params);
  const hay = text(r.body);
  return needles(w.params).some((n) => hay.includes(n) && !asked.includes(n));
}
