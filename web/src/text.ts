export type TextBlock = { kind: "p" | "li"; text: string };

const strip = (s: string) => s.replace(/\*\*|__|`/g, "").replace(/\s+/g, " ").trim();

/**
 * Spec descriptions are markdown, often flattened onto one line ("Use this to: - Get x - Check y").
 * Plain paragraphs and list items, so the UI never shows raw ** or `.
 */
export function plainBlocks(md: string): TextBlock[] {
  const out: TextBlock[] = [];
  for (const raw of md.split(/\n/)) {
    const line = strip(raw);
    if (!line) continue;
    const item = line.match(/^[-*]\s+(.*)$/);
    if (item) { out.push({ kind: "li", text: item[1] }); continue; }
    // An inline list only after a colon: "…to: - a - b". "1 - 10" stays text.
    const inline = line.match(/^(.*?:)\s+-\s+(.*)$/);
    if (inline) {
      out.push({ kind: "p", text: inline[1] });
      for (const t of inline[2].split(/\s+-\s+/)) if (t.trim()) out.push({ kind: "li", text: t.trim() });
      continue;
    }
    out.push({ kind: "p", text: line });
  }
  return out;
}
