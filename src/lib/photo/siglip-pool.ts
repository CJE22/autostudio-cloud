// SigLIP runs in its own worker thread, started only when a classification job needs it and ended after 3 minutes
// without work (the model's memory is returned to the computer). Calls are queued one at a time.
import os from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { dataDir } from "@/lib/env";

type Reply = { id: number; ok: boolean; result?: unknown; error?: string; ms?: number; cpuMs?: number; rss?: number };
export type Timed<T> = { result: T; ms: number; cpuMs: number; rss: number };
type Pending = { resolve: (v: Timed<unknown>) => void; reject: (e: Error) => void };
const g = globalThis as unknown as { __asSiglip?: { w: Worker; pending: Map<number, Pending>; next: number; chain: Promise<unknown>; idle?: NodeJS.Timeout; loaded: boolean } };
const IDLE_MS = 3 * 60_000;

export const modelDir = () => path.join(dataDir(), "models");
/** Threads for the model: half the cores (at least 1, at most 4), so the website and renders keep running. */
export const siglipThreads = () => Math.max(1, Math.min(4, Math.floor(os.cpus().length / 2)));

function state() {
  if (!g.__asSiglip) {
    const w = new Worker(path.join(/*turbopackIgnore: true*/ process.cwd(), "src", "photo-engine", "siglip-worker.mjs"));
    const s = { w, pending: new Map<number, Pending>(), next: 1, chain: Promise.resolve() as Promise<unknown>, loaded: false };
    w.on("message", (m: Reply) => {
      const p = s.pending.get(m.id); if (!p) return;
      s.pending.delete(m.id);
      if (m.ok) p.resolve({ result: m.result, ms: m.ms ?? 0, cpuMs: m.cpuMs ?? 0, rss: m.rss ?? 0 }); else p.reject(new Error(m.error));
    });
    const fail = (e: Error) => { for (const p of s.pending.values()) p.reject(e); s.pending.clear(); g.__asSiglip = undefined; };
    w.on("error", fail);
    w.on("exit", () => fail(new Error("SigLIP worker ended")));
    w.unref();
    g.__asSiglip = s;
  }
  return g.__asSiglip;
}

export function siglipCall<T>(fn: string, args: Record<string, unknown> = {}): Promise<Timed<T>> {
  const s = state();
  if (s.idle) clearTimeout(s.idle);
  const run = () => new Promise<Timed<unknown>>((resolve, reject) => {
    const id = s.next++;
    s.pending.set(id, { resolve, reject });
    s.w.postMessage({ id, fn, args });
  });
  const p = s.chain.then(run, run) as Promise<Timed<T>>;
  s.chain = p.catch(() => undefined).then(() => {
    if (s.pending.size === 0) s.idle = setTimeout(() => { s.w.terminate(); g.__asSiglip = undefined; }, IDLE_MS);
  });
  return p;
}

export function siglipRunning(): boolean { return !!g.__asSiglip; }
