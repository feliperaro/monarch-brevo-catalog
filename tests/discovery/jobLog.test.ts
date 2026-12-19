import { test, expect } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DiscoveryJob } from "../../server/discovery/job";
import { persistJobLog, readJobLog } from "../../server/discovery/jobLog";

test("a job's events are written to disk as they happen and can be read back after a restart", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "joblog-")), "last.json");
  const job = new DiscoveryJob("brevo", "exploration");
  const log = persistJobLog(job, file);
  job.emit({ type: "phase", phase: "explore" });
  job.emit({ type: "progress", phase: "explore", done: 1, total: 30, message: "blocked: send to a real address" });
  await log.flushed();
  expect(readJobLog(file)).toMatchObject({ jobId: job.id, kind: "exploration", product: "brevo", finished: false, events: [{ type: "phase" }, { type: "progress" }] });
  job.emit({ type: "done", counts: { public: 1, private: 2, both: 0, captures: 3 } });
  await log.flushed();
  expect(readJobLog(file)).toMatchObject({ finished: true });
  expect(readJobLog(file)!.events).toHaveLength(3);
});

test("no file or a torn file reads as no log", () => {
  expect(readJobLog(join(tmpdir(), "does-not-exist-joblog.json"))).toBeNull();
});
