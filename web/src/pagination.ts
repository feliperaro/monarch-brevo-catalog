export type Page<T> = { rows: T[]; page: number; pages: number; from: number; to: number; total: number };

/** One page of a list, 1-based. A page out of range (filters shrank the list) clamps to the nearest page. */
export function paginate<T>(items: T[], page: number, pageSize: number): Page<T> {
  const total = items.length;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const p = Math.min(Math.max(1, Math.floor(page) || 1), pages);
  const start = (p - 1) * pageSize;
  const rows = items.slice(start, start + pageSize);
  return { rows, page: p, pages, from: total ? start + 1 : 0, to: start + rows.length, total };
}
