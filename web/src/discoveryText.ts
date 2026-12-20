/** The line at the end of a discovery: what the catalog holds, and new captures only when this run made some. */
export function doneLine(c: { public: number; private: number; both: number; captures: number }): string {
  const base = `Done: ${c.public} public · ${c.private} private · ${c.both} both`;
  return c.captures > 0 ? `${base} · ${c.captures} new request${c.captures === 1 ? "" : "s"} captured` : base;
}
