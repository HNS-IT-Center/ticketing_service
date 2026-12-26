/**
 * Called by Next once when a server starts. Starts the scheduled jobs
 * (lib/jobs): the app runs as one long-lived container, so a timer in it is
 * the whole scheduler. In development they stay off unless ENABLE_JOBS=1, so a
 * laptop does not send reminders; JOBS_DISABLED=1 turns them off anywhere.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    if (process.env.JOBS_DISABLED === "1" || process.env.NEXT_PHASE === "phase-production-build") return;
    if (process.env.NODE_ENV !== "production" && process.env.ENABLE_JOBS !== "1") return;
    const { startJobs } = await import("./lib/jobs/start");
    startJobs();
  }
}
