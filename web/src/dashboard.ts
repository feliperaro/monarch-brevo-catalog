import type { ActivityEntry } from "../../server/activity";

/** One "Recent actions" row as the table shows it. */
export function activityRow(e: ActivityEntry) {
  return {
    time: e.at.slice(0, 19).replace("T", " "),
    user: e.username,
    action: e.actionName,
    binding: e.binding ?? "-",
    outcome: e.blocked ? "⛔ blocked" : e.ok && e.verified ? "✓ verified" : e.ok ? "ok" : "✗ failed",
    runId: e.runId,
  };
}

export function catalogTotal(c: { public: number; private: number; both: number } | null): number {
  return c ? c.public + c.private + c.both : 0;
}
