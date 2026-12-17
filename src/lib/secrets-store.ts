// Saves a key into .env.local on this computer (git-ignored) and loads it into the running app, so no restart is
// needed. The value is never logged, never returned to the browser and never written anywhere else.
import fs from "node:fs";
import path from "node:path";

export function envFile(): string {
  return path.join(/*turbopackIgnore: true*/ process.cwd(), ".env.local");
}

export type KeyCheck = { ok: true } | { ok: false; reason: string };

/** Photoroom in Phase 2: sandbox keys only. The reason never contains the value. */
export function checkPhotoroomKey(raw: string): KeyCheck {
  const v = raw.trim();
  if (!v) return { ok: false, reason: "The field was empty." };
  if (/\s/.test(v)) return { ok: false, reason: "The key contains spaces or line breaks. Paste only the key itself." };
  if (!v.startsWith("sandbox_")) return { ok: false, reason: "This is not a sandbox key. It must start with sandbox_ (paid keys are not accepted in this phase). If Photoroom shows a key without that prefix, type sandbox_ in front of it." };
  if (v.length < 20 || v.length > 200) return { ok: false, reason: "The key length looks wrong. Copy the whole key again." };
  if (!/^[A-Za-z0-9_\-.]+$/.test(v)) return { ok: false, reason: "The key contains characters a Photoroom key does not have." };
  return { ok: true };
}

/** Photoroom live (production) key, used ONLY for free-trial test batches you approve one by one. The reason never
 *  contains the value. */
export function checkLiveTrialKey(raw: string): KeyCheck {
  const v = raw.trim();
  if (!v) return { ok: false, reason: "The field was empty." };
  if (/\s/.test(v)) return { ok: false, reason: "The key contains spaces or line breaks. Paste only the key itself." };
  if (v.startsWith("sandbox_")) return { ok: false, reason: "This is the sandbox key. The live-trial field takes the live (production) key; the sandbox key stays in its own field." };
  if (v.startsWith("sk-")) return { ok: false, reason: "This looks like an OpenAI key, not a Photoroom key. It was not saved." };
  if (v.length < 20 || v.length > 200) return { ok: false, reason: "The key length looks wrong. Copy the whole key again." };
  if (!/^[A-Za-z0-9_\-.]+$/.test(v)) return { ok: false, reason: "The key contains characters a Photoroom key does not have." };
  return { ok: true };
}

/** OpenAI: stored for later phases only; no OpenAI call is made in Phase 2. The reason never contains the value. */
export function checkOpenAIKey(raw: string): KeyCheck {
  const v = raw.trim();
  if (!v) return { ok: false, reason: "The field was empty." };
  if (/\s/.test(v)) return { ok: false, reason: "The key contains spaces or line breaks. Paste only the key itself." };
  if (v.startsWith("sandbox_")) return { ok: false, reason: "This looks like a Photoroom sandbox key, not an OpenAI key. It was not saved." };
  if (!v.startsWith("sk-")) return { ok: false, reason: "An OpenAI API key starts with sk-. It was not saved." };
  if (v.length < 20 || v.length > 400 || !/^[A-Za-z0-9_\-]+$/.test(v)) return { ok: false, reason: "The key looks incomplete or contains unexpected characters. Copy the whole key again." };
  return { ok: true };
}

/** Replace (or add) NAME=value in .env.local, atomically, keeping every other line exactly as it was. */
export function writeEnvValue(name: string, value: string, file = envFile()): void {
  if (!/^[A-Z][A-Z0-9_]*$/.test(name)) throw new Error("Invalid setting name");
  const lines = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split(/\r?\n/) : [];
  let found = false;
  const out = lines.map((l) => {
    if (new RegExp(`^\\s*${name}\\s*=`).test(l)) { found = true; return `${name}=${value}`; }
    return l;
  });
  if (!found) out.push(`${name}=${value}`);
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, out.join("\r\n").replace(/(\r\n)*$/, "\r\n"), { mode: 0o600 });
  fs.renameSync(tmp, file);
  if (value) process.env[name] = value; else delete process.env[name];
}

/** Loads one value from .env.local into the running app (used when the file was edited by hand). */
export function reloadEnvValue(name: string, file = envFile()): boolean {
  if (!fs.existsSync(file)) return false;
  for (const l of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = l.match(new RegExp(`^\\s*${name}\\s*=\\s*(.*)\\s*$`));
    if (m) { const v = m[1].replace(/^["']|["']$/g, "").trim(); if (v) process.env[name] = v; else delete process.env[name]; return !!v; }
  }
  return false;
}
