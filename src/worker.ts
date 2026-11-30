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

export const INCIDENT_CHANNEL = "scout_incidents";

/** A wake-up that can be signalled from a database notification. */
export function createWake() {
  let resolve: (() => void) | null = null;
  let pending = false;
  return {
    ping() {
      pending = true;
      resolve?.();
      resolve = null;
    },
    async wait(ms: number) {
      if (pending) {
        pending = false;
        return "notified" as const;
      }
      const timer = new Promise<"timeout">((r) => setTimeout(() => r("timeout"), ms));
      const hit = new Promise<"notified">((r) => {
        resolve = () => r("notified");
      });
      const which = await Promise.race([timer, hit]);
      resolve = null;
      pending = false;
      return which;
    },
  };
}

export async function runWorker(opts: WorkerOptions): Promise<{ processed: number }> {
  const pollMs = opts.pollMs ?? 400;
  const log = opts.onLog ?? ((line: Record<string, unknown>) => console.log(JSON.stringify(line)));
  const wake = createWake();
  let notified = 0;
  const unlisten = opts.db.listen ? await opts.db.listen(INCIDENT_CHANNEL, () => {
    notified++;
    wake.ping();
  }) : null;
  log({ msg: "worker.listening", channel: INCIDENT_CHANNEL, listening: !!unlisten });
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
      // A notification wakes us immediately; the timer is only a safety net for a missed
      // one (a worker that started after the notify, or a lost connection).
      const how = await wake.wait(Math.max(pollMs, 5000));
      log({ msg: "worker.idle", how, notified });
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
  if (unlisten) await unlisten();
  return { processed };
}
