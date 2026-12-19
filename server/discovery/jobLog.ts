import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { writeAtomic } from "../fsutil";
import type { DiscoveryEvent, DiscoveryJob } from "./job";

export type JobLog = { jobId: string; kind: DiscoveryJob["kind"]; product: string; startedAt: string; finished: boolean; events: DiscoveryEvent[] };

/** Keeps the latest job's log on disk (data/, never committed) so it survives a reload or a server restart. */
export function persistJobLog(job: DiscoveryJob, file: string): { flushed: () => Promise<void> } {
  const startedAt = new Date().toISOString();
  let chain: Promise<void> = Promise.resolve();
  let queued = false;
  const write = () => {
    if (queued) return;
    queued = true;
    chain = chain.then(async () => {
      queued = false;
      const log: JobLog = { jobId: job.id, kind: job.kind, product: job.product, startedAt, finished: job.finished, events: job.events };
      mkdirSync(dirname(file), { recursive: true });
      await writeAtomic(file, JSON.stringify(log) + "\n");
    }).catch(() => undefined);
  };
  write();
  job.subscribe(write);
  return { flushed: () => chain };
}

export function readJobLog(file: string): JobLog | null {
  try {
    const l = JSON.parse(readFileSync(file, "utf8")) as JobLog;
    return Array.isArray(l.events) ? l : null;
  } catch { return null; }
}
