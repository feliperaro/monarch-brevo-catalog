const PLACEHOLDER = /^<[^<>]+>$/;

function strings(v: unknown, out: string[] = []): string[] {
  if (typeof v === "string") { if (v.length >= 4 && !PLACEHOLDER.test(v)) out.push(v.toLowerCase()); }
  else if (Array.isArray(v)) v.forEach((x) => strings(x, out));
  else if (v && typeof v === "object") Object.values(v).forEach((x) => strings(x, out));
  return out;
}

/** A write is verified when a later read returns at least one distinctive string the write sent (email, name, subject…). */
export function isVerifiedBy(writeParams: unknown, readBody: unknown): boolean {
  const needles = strings(writeParams);
  if (!needles.length) return false;
  const hay = (typeof readBody === "string" ? readBody : JSON.stringify(readBody ?? "")).toLowerCase();
  return needles.some((s) => hay.includes(s));
}
