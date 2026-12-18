/**
 * Committed evidence keeps structure, not the user's data: response bodies become shapes, request bodies keep only test values.
 * The full bodies stay in memory (verification, labelling); only what is written to catalog/ goes through these.
 */

const TEST_EMAIL_DOMAIN = /@example\.(com|org|net)$/i;

/** Keys kept, values replaced by their JSON type; arrays shaped by their first item. */
export function shapeOf(v: unknown, depth = 0): unknown {
  if (v === null || v === undefined) return v ?? null;
  if (typeof v === "string") return "<string>";
  if (typeof v === "number") return Number.isInteger(v) ? "<integer>" : "<number>";
  if (typeof v === "boolean") return "<boolean>";
  if (depth >= 8) return "<object>";
  if (Array.isArray(v)) return v.length ? [shapeOf(v[0], depth + 1)] : [];
  if (typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shapeOf(x, depth + 1)]));
  return `<${typeof v}>`;
}

const isTestString = (s: string) => s.startsWith("mc-test-") || TEST_EMAIL_DOMAIN.test(s.trim());

/** Numbers, booleans, null, mc-test- strings and example.com emails stay; every other string becomes "<string>". */
export function keepTestValues(v: unknown, depth = 0): unknown {
  if (typeof v === "string") return isTestString(v) ? v : "<string>";
  if (v === null || typeof v !== "object") return v;
  if (depth >= 8) return "<object>";
  if (Array.isArray(v)) return v.map((x) => keepTestValues(x, depth + 1));
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, keepTestValues(x, depth + 1)]));
}
