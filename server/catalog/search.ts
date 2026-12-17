import MiniSearch from "minisearch";
import type { Action, Visibility } from "./schema";

const STOP = new Set(["a", "an", "the", "to", "of", "for", "in", "on", "and", "or", "my", "me", "please", "with", "by", "from", "into"]);

/** Splits camelCase/snake/paths too, so "addContactToList" matches "add contact list". */
function tokenize(text: string): string[] {
  return text
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t && !STOP.has(t));
}

export class CatalogIndex {
  private ms: MiniSearch<Action & { pathText: string }>;
  private byId: Map<string, Action>;

  constructor(readonly actions: Action[]) {
    this.byId = new Map(actions.map((a) => [a.id, a]));
    this.ms = new MiniSearch({
      fields: ["name", "description", "tags", "resource", "id", "pathText"],
      storeFields: [],
      tokenize,
      extractField: (doc, field) => {
        const v = (doc as any)[field];
        return Array.isArray(v) ? v.join(" ") : v;
      },
      searchOptions: { boost: { name: 3, id: 2, description: 1 }, fuzzy: 0.2, prefix: true, combineWith: "OR" },
    });
    this.ms.addAll(actions.map((a) => ({ ...a, pathText: a.bindings.map((b) => `${b.method} ${b.pathTemplate}`).join(" ") })));
  }

  search(q: string, opts: { visibility?: Visibility; limit?: number } = {}): Action[] {
    const limit = opts.limit ?? 8;
    return this.ms
      .search(q)
      .map((r) => this.byId.get(r.id as string)!)
      .filter((a) => !opts.visibility || a.visibility === opts.visibility || (opts.visibility !== "both" && a.visibility === "both"))
      .slice(0, limit);
  }

  get(id: string): Action | undefined {
    return this.byId.get(id);
  }
}
