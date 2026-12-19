import { appendFile, mkdir } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { writeAtomic } from "./fsutil";

/** One action run from a chat. Only the action, outcome and run id: never params or results, so account data stays out. */
export type ActivityEntry = {
  at: string; userId: string; username: string; chatId: string; actionId: string; actionName: string;
  binding?: "public" | "private"; ok: boolean; runId?: string; verified: boolean; blocked?: boolean;
};

export class ActivityLog {
  private entries: ActivityEntry[] = [];
  private queue: Promise<unknown> = Promise.resolve();
  private constructor(private file: string) {}

  static async open(file: string): Promise<ActivityLog> {
    const log = new ActivityLog(file);
    if (existsSync(file)) {
      const text = readFileSync(file, "utf8");
      for (const line of text.split("\n")) {
        if (!line.trim()) continue;
        try { log.entries.push(JSON.parse(line) as ActivityEntry); } catch { /* skip a torn line */ }
      }
      // A torn last line (crash mid-append) would swallow the next entry: rewrite the file from what parsed.
      if (text.length && !text.endsWith("\n")) await writeAtomic(file, log.entries.map((e) => JSON.stringify(e) + "\n").join(""));
    }
    return log;
  }

  /** Resolves when every write queued so far has settled (failed or not). */
  idle(): Promise<void> { return this.queue.then(() => undefined); }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  append(e: ActivityEntry): Promise<void> {
    return this.serial(async () => {
      await mkdir(dirname(this.file), { recursive: true });
      await appendFile(this.file, JSON.stringify(e) + "\n");
      this.entries.push(e);
    });
  }

  markVerified(runId: string): Promise<void> {
    return this.serial(async () => {
      const hit = this.entries.filter((e) => e.runId === runId && !e.verified);
      if (!hit.length) return;
      for (const e of hit) e.verified = true;
      await writeAtomic(this.file, this.entries.map((e) => JSON.stringify(e)).join("\n") + "\n");
    });
  }

  /** Newest first. */
  list(filter: { userId?: string } = {}): ActivityEntry[] {
    return this.entries.filter((e) => !filter.userId || e.userId === filter.userId).reverse();
  }
}
