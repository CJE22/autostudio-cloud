// Clean shutdown: finish the current database work, close the database, then exit.
const g = globalThis as unknown as { __asDb?: Promise<{ close(): Promise<void> }>; __asStopping?: boolean };

export async function shutdown(reason: string): Promise<void> {
  if (g.__asStopping) return;
  g.__asStopping = true;
  console.log(`[autostudio] stopping (${reason})`);
  try { if (g.__asDb) await (await g.__asDb).close(); } catch { /* already closed */ }
  process.exit(0);
}

export function installSignalHandlers() {
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"] as const) {
    try { process.on(sig, () => { void shutdown(sig); }); } catch { /* signal not supported on this platform */ }
  }
}
