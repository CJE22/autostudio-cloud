// Runs photo-engine work off the web server's main thread so pages stay responsive while photos are processed.
import { parentPort } from "node:worker_threads";
import * as engine from "./engine.mjs";

parentPort.on("message", async ({ id, fn, args }) => {
  try {
    if (typeof engine[fn] !== "function") throw new Error(`Unknown engine function ${fn}`);
    parentPort.postMessage({ id, ok: true, result: await engine[fn](args) });
  } catch (e) {
    parentPort.postMessage({ id, ok: false, error: e instanceof Error ? e.message : String(e) });
  }
});
