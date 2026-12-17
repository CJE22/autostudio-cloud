// One background worker thread for the photo engine; calls are queued one at a time (predictable memory use).
import path from "node:path";
import { Worker } from "node:worker_threads";

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };
const g = globalThis as unknown as { __asPhotoWorker?: { w: Worker; pending: Map<number, Pending>; next: number; chain: Promise<unknown> } };

function workerPath(): string {
  return path.join(/*turbopackIgnore: true*/ process.cwd(), "src", "photo-engine", "worker.mjs");
}

function state() {
  if (!g.__asPhotoWorker) {
    const w = new Worker(workerPath());
    const s = { w, pending: new Map<number, Pending>(), next: 1, chain: Promise.resolve() as Promise<unknown> };
    w.on("message", (m: { id: number; ok: boolean; result?: unknown; error?: string }) => {
      const p = s.pending.get(m.id); if (!p) return;
      s.pending.delete(m.id);
      if (m.ok) p.resolve(m.result); else p.reject(new Error(m.error));
    });
    const fail = (e: Error) => { for (const p of s.pending.values()) p.reject(e); s.pending.clear(); g.__asPhotoWorker = undefined; };
    w.on("error", fail);
    w.on("exit", (code) => { if (code !== 0) fail(new Error(`photo worker stopped (${code})`)); else g.__asPhotoWorker = undefined; });
    w.unref();
    g.__asPhotoWorker = s;
  }
  return g.__asPhotoWorker;
}

export function engineCall<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const s = state();
  const run = () => new Promise<T>((resolve, reject) => {
    const id = s.next++;
    s.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
    s.w.postMessage({ id, fn, args });
  });
  const p = s.chain.then(run, run);
  s.chain = p.catch(() => undefined);
  return p;
}
