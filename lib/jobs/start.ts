import "server-only";
import { runKpiJobs } from "./kpi-jobs";

const EVERY_MS = 5 * 60_000;
const FIRST_AFTER_MS = 20_000;

/** Start the clock once per process. A tick still running is not overlapped. */
export function startJobs(): void {
  const g = globalThis as { __hnsJobs?: boolean };
  if (g.__hnsJobs) return;
  g.__hnsJobs = true;
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await runKpiJobs(Date.now());
    } finally {
      busy = false;
    }
  };
  setTimeout(tick, FIRST_AFTER_MS).unref();
  setInterval(tick, EVERY_MS).unref();
}
