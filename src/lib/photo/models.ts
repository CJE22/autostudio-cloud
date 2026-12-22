// Model files from fixtures/models.json only: free, licence recorded, pinned revision, verified by the published hash
// (LFS sha256 or git blob sha1). Nothing else is downloaded; a file that does not match is deleted and reported.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { dataDir } from "@/lib/env";

type ModelFile = { path: string; size: number; sha256?: string; gitSha1?: string };
export type ModelEntry = { id: string; purpose: string; licence: string; repo: string; revision: string; source: string; files: ModelFile[] };

export function modelList(): ModelEntry[] {
  return JSON.parse(fs.readFileSync(path.join(/*turbopackIgnore: true*/ process.cwd(), "fixtures", "models.json"), "utf8")).models;
}
export const modelDir = (id: string) => path.join(dataDir(), "models", id);
export const modelFile = (id: string, p: string) => path.join(modelDir(id), path.basename(p));

function verify(file: string, f: ModelFile): boolean {
  if (!fs.existsSync(file) || fs.statSync(file).size !== f.size) return false;
  const buf = fs.readFileSync(file);
  if (f.sha256) return crypto.createHash("sha256").update(buf).digest("hex") === f.sha256;
  if (f.gitSha1) return crypto.createHash("sha1").update(Buffer.concat([Buffer.from(`blob ${buf.length}\0`), buf])).digest("hex") === f.gitSha1;
  return false;
}

export function modelStatus() {
  return modelList().map((m) => ({ id: m.id, purpose: m.purpose, licence: m.licence, files: m.files.length,
    present: m.files.filter((f) => fs.existsSync(modelFile(m.id, f.path)) && fs.statSync(modelFile(m.id, f.path)).size === f.size).length }));
}

export async function downloadModels(ids?: string[]) {
  const out: { file: string; result: string }[] = [];
  for (const m of modelList().filter((x) => !ids || ids.includes(x.id))) {
    fs.mkdirSync(modelDir(m.id), { recursive: true });
    for (const f of m.files) {
      const dest = modelFile(m.id, f.path);
      if (verify(dest, f)) { out.push({ file: `${m.id}/${f.path}`, result: "already present" }); continue; }
      const url = `https://huggingface.co/${m.repo}/resolve/${m.revision}/${f.path}`;
      const res = await fetch(url, { redirect: "follow" });
      if (!res.ok) { out.push({ file: `${m.id}/${f.path}`, result: `HTTP ${res.status}` }); continue; }
      const tmp = `${dest}.part`;
      fs.writeFileSync(tmp, Buffer.from(await res.arrayBuffer()));
      if (!verify(tmp, f)) { fs.rmSync(tmp, { force: true }); out.push({ file: `${m.id}/${f.path}`, result: "hash mismatch: deleted" }); continue; }
      fs.renameSync(tmp, dest);
      out.push({ file: `${m.id}/${f.path}`, result: "downloaded and verified" });
    }
  }
  return out;
}
