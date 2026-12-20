import { Fragment, type ReactNode } from "react";

/** **bold** and `code` inside one line; an unclosed marker stays as typed. React escapes the rest, so no HTML gets through. */
function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /\*\*([^*]+)\*\*|`([^`]+)`/g;
  let last = 0, m: RegExpExecArray | null, i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push(m[1] !== undefined ? <strong key={`${key}-${i++}`}>{m[1]}</strong> : <code key={`${key}-${i++}`}>{m[2]}</code>);
    last = re.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

type Block = { kind: "p"; lines: string[] } | { kind: "ul" | "ol"; items: string[] };

/** The agent's markdown as paragraphs, bullet and numbered lists, headings (shown bold), bold and code. */
export function ChatText({ text }: { text: string }) {
  const blocks: Block[] = [];
  const push = (kind: "ul" | "ol", item: string) => {
    const b = blocks.at(-1);
    if (b && b.kind === kind) b.items.push(item); else blocks.push({ kind, items: [item] });
  };
  let para = true; // a blank line, a heading or a list ends the paragraph
  for (const raw of text.split("\n")) {
    const line = raw.trimEnd();
    const bullet = line.match(/^\s*[-*]\s+(.*)$/), num = line.match(/^\s*\d+[.)]\s+(.*)$/), head = line.match(/^#{1,6}\s+(.*)$/);
    if (!line.trim()) { para = true; continue; }
    if (bullet) { push("ul", bullet[1]); para = true; continue; }
    if (num) { push("ol", num[1]); para = true; continue; }
    if (head) { blocks.push({ kind: "p", lines: [`**${head[1].replace(/\*\*/g, "")}**`] }); para = true; continue; }
    const b = blocks.at(-1);
    if (!para && b?.kind === "p") b.lines.push(line); else blocks.push({ kind: "p", lines: [line] });
    para = false;
  }
  return <>{blocks.map((b, i) => b.kind === "p"
    ? <p key={i}>{b.lines.map((l, j) => <Fragment key={j}>{j > 0 && <br />}{inline(l, `${i}-${j}`)}</Fragment>)}</p>
    : b.kind === "ul" ? <ul key={i}>{b.items.map((t, j) => <li key={j}>{inline(t, `${i}-${j}`)}</li>)}</ul>
    : <ol key={i}>{b.items.map((t, j) => <li key={j}>{inline(t, `${i}-${j}`)}</li>)}</ol>)}</>;
}
