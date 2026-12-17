// Starts the background job runner inside the web server when JOB_RUNNER is not "external".
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if ((process.env.JOB_RUNNER ?? "inprocess") === "external") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  const g = globalThis as unknown as { __asRunner?: boolean };
  if (g.__asRunner) return;
  g.__asRunner = true;
  const { installSignalHandlers } = await import("@/lib/lifecycle");
  installSignalHandlers();
  const { db } = await import("@/lib/db");
  const { startRunner } = await import("@/lib/jobs/runner");
  startRunner(await db());
}
