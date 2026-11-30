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
  /** Incidents in flight at once. One slow ticket call must not hold up the queue. */
  concurrency?: number;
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
  const concurrency = Math.max(1, Math.min(opts.concurrency ?? Number(process.env.SCOUT_WORKER_CONCURRENCY ?? 3), 10));
  const log = opts.onLog ?? ((line: Record<string, unknown>) => console.log(JSON.stringify(line)));
  const wake = createWake();
  let notified = 0;
  const unlisten = opts.db.listen
    ? await opts.db.listen(INCIDENT_CHANNEL, () => {
        notified++;
        wake.ping();
      })
    : null;
  log({ msg: "worker.listening", channel: INCIDENT_CHANNEL, listening: !!unlisten, concurrency });

  let processed = 0;
  let running = true;
  const inFlight = new Set<Promise<void>>();

  const stop = () => {
    running = false;
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);

  const lane = async () => {
    while (running) {
      if (inFlight.size >= concurrency) {
        await Promise.race(inFlight);
        continue;
      }
      const id = await claimNextIncident(opts.db, opts.projectId);
      if (!id) {
        if (opts.once) return;
        // Notified instantly by ingestion; the timer only covers a missed notification.
        const how = await wake.wait(Math.max(pollMs, 5000));
        if (how === "timeout" && inFlight.size > 0) log({ msg: "worker.idle", how, notified, inFlight: inFlight.size });
        continue;
      }
      const started = Date.now();
      const tracker = { job: Promise.resolve() as Promise<void> };
      const timeoutMs = Number(process.env.SCOUT_JOB_TIMEOUT_MS ?? 120_000);
      tracker.job = (async () => {
        try {
          // A hung provider call must not hold a lane forever: the incident stays claimed and
          // visible as `assessing`, and the log says which one.
          await Promise.race([
            processIncident(opts.deps, id, { claimed: true }),
            new Promise((_, reject) => setTimeout(() => reject(new Error(`job exceeded ${timeoutMs}ms`)), timeoutMs)),
          ]);
          processed++;
          log({ msg: "worker.processed", incident: id, ms: Date.now() - started });
        } catch (err) {
          log({ msg: "worker.error", incident: id, error: String(err).slice(0, 300) });
        } finally {
          inFlight.delete(tracker.job);
        }
      })();
      inFlight.add(tracker.job);
      if (opts.once) {
        await tracker.job;
        return;
      }
    }
  };

  await Promise.all(Array.from({ length: opts.once ? 1 : concurrency }, lane));
  await Promise.all(inFlight);
  if (unlisten) await unlisten();
  return { processed };
}
