// A worker process. The API writes incidents and returns; this process claims them one at a
// time and runs the pipeline. Two workers can run safely because the claim is atomic
// (`for update skip locked`) and because an action id can only execute once.
import { openDb, type DB } from "./db/pg.ts";
import { claimNextIncident, processIncident } from "./pipeline.ts";
import type { PipelineDeps } from "./pipeline.ts";

export interface WorkerOptions {
  db: DB;
  deps: PipelineDeps;
  projectId: string;
  pollMs?: number;
  once?: boolean;
  onLog?: (line: Record<string, unknown>) => void;
}

export async function runWorker(opts: WorkerOptions): Promise<{ processed: number }> {
  const pollMs = opts.pollMs ?? 400;
  const log = opts.onLog ?? ((line) => console.log(JSON.stringify(line)));
  let processed = 0;
  let running = true;

  const stop = () => {
    running = false;
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);

  while (running) {
    const id = await claimNextIncident(opts.db, opts.projectId);
    if (!id) {
      if (opts.once) break;
      await new Promise((r) => setTimeout(r, pollMs));
      continue;
    }
    const started = Date.now();
    try {
      await processIncident(opts.deps, id, { claimed: true });
      processed++;
      log({ msg: "worker.processed", incident: id, ms: Date.now() - started });
    } catch (err) {
      // Leave the incident claimed-but-unfinished rather than pretending it was handled:
      // a human sees `assessing` and the error in the log.
      log({ msg: "worker.error", incident: id, error: String(err).slice(0, 300) });
    }
    if (opts.once) break;
  }
  return { processed };
}
