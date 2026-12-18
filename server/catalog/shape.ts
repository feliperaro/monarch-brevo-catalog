/**
 * Committed evidence keeps structure, not the user's data: response bodies become shapes, request bodies keep only test values.
 * The full bodies stay in memory (verification, labelling); only what is written to catalog/ goes through these.
 */

import { scrubStrings } from "./redact";

const TEST_EMAIL_DOMAIN = /@example\.(com|org|net)$/i;

const isTestString = (s: string) => s.startsWith("mc-test-") || TEST_EMAIL_DOMAIN.test(s.trim());

/** Object keys can be data too ({"maria@gmail.com": …}): keys with an @, a space or over 40 characters become "<key>". */
const safeKey = (k: string) => (isTestString(k) || !(k.includes("@") || /\s/.test(k) || k.length > 40) ? k : "<key>");

/** Integers of 10+ digits are more likely phones than ids. */
const longNumber = (n: number) => Number.isInteger(n) && Math.abs(n) >= 1e9;

/** Keys kept, values replaced by their JSON type; arrays shaped by their first item. */
export function shapeOf(v: unknown, depth = 0): unknown {
  if (v === null || v === undefined) return v ?? null;
  if (typeof v === "string") return "<string>";
  if (typeof v === "number") return Number.isInteger(v) ? "<integer>" : "<number>";
  if (typeof v === "boolean") return "<boolean>";
  if (depth >= 8) return "<object>";
  if (Array.isArray(v)) return v.length ? [shapeOf(v[0], depth + 1)] : [];
  if (typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [safeKey(k), shapeOf(x, depth + 1)]));
  return `<${typeof v}>`;
}

/** Numbers, booleans, null, mc-test- strings and example.com emails stay; every other string becomes "<string>". */
export function keepTestValues(v: unknown, depth = 0): unknown {
  if (typeof v === "string") return isTestString(v) ? v : "<string>";
  if (typeof v === "number" && longNumber(v)) return "<integer>";
  if (v === null || typeof v !== "object") return v;
  if (depth >= 8) return "<object>";
  if (Array.isArray(v)) return v.map((x) => keepTestValues(x, depth + 1));
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [safeKey(k), keepTestValues(x, depth + 1)]));
}

/** A URL to commit: query values keep only test data, small numbers and booleans (?q=Maria+Silva → ?q=<string>). */
export function committedUrl(url: string): string {
  let u: URL;
  try { u = new URL(url); } catch { return "<url>"; }
  const kept = [...u.searchParams.entries()].map(([k, x]) => [safeKey(k), isTestString(x) || /^\d{1,9}$/.test(x) || /^(true|false)$/.test(x) ? x : "<string>"]);
  u.search = kept.length ? new URLSearchParams(kept).toString() : "";
  return u.toString();
}

/**
 * The agent's closing line, as committed in a replay report: only its verdict. "RESULT: ok - found <someone>" would put
 * account data in the report, so ok is just "RESULT: ok"; a failure reason or an error is scrubbed like the rest.
 */
export function committedVerdict(text: string, knownSecrets: string[]): string {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const verdict = [...lines].reverse().find((l) => l.startsWith("RESULT:"));
  if (verdict) return /^RESULT:\s*ok\b/.test(verdict) ? "RESULT: ok" : scrubStrings(verdict, knownSecrets);
  const last = lines.at(-1) ?? "";
  return last.startsWith("error: ") ? scrubStrings(last, knownSecrets) : "";
}
