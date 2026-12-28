// Worker thread for SigLIP: kept apart from the photo engine so renders are not held up, and ended when idle so its
// memory is returned to the computer.
import { parentPort } from "node:worker_threads";
import * as siglip from "./siglip.mjs";

parentPort.on("message", async ({ id, fn, args }) => {
  const t0 = Date.now(), c0 = process.cpuUsage();
  try {
    let result;
    if (fn === "load") result = await siglip.load(args);
    else if (fn === "prompts") result = await siglip.promptEmbeddings(args?.set);
    else if (fn === "embed") result = await siglip.embed(args.path);
    else if (fn === "unload") result = await siglip.unload();
    else throw new Error(`unknown function ${fn}`);
    const c = process.cpuUsage(c0);
    parentPort.postMessage({ id, ok: true, result, ms: Date.now() - t0, cpuMs: Math.round((c.user + c.system) / 1000), rss: process.memoryUsage().rss });
  } catch (e) {
    parentPort.postMessage({ id, ok: false, error: e instanceof Error ? e.message : String(e) });
  }
});
