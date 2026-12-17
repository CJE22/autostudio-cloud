// Local photo storage. Originals are written once, made read-only and never touched again; everything derived
// (masks, results, crops, thumbnails) lives in separate folders.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { dataDir } from "@/lib/env";

export function storageRoot(): string { return path.join(dataDir(), "storage"); }

export const DIRS = {
  originals: () => path.join(storageRoot(), "originals"),
  masks: () => path.join(storageRoot(), "masks"),
  results: () => path.join(storageRoot(), "results"),
  work: () => path.join(storageRoot(), "work"),
  thumbs: () => path.join(dataDir(), "cache", "thumbs"),
};

export function sha256(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

/** Store an original by its content hash. Returns the path relative to the storage root. */
export function saveOriginal(buf: Buffer, ext: string): { rel: string; sha: string; created: boolean } {
  const sha = sha256(buf);
  const clean = ext.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 5) || "jpg";
  const rel = path.posix.join("originals", sha.slice(0, 2), `${sha}.${clean}`);
  const abs = path.join(storageRoot(), rel);
  if (fs.existsSync(abs)) return { rel, sha, created: false };
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, buf, { flag: "wx" });
  fs.chmodSync(abs, 0o444); // read-only: originals are never modified
  return { rel, sha, created: true };
}

/** Absolute path for a storage-relative path; refuses anything outside the storage folder. */
export function abs(rel: string): string {
  const root = path.resolve(storageRoot());
  const p = path.resolve(root, rel);
  if (p !== root && !p.startsWith(root + path.sep)) throw new Error("Path outside storage");
  return p;
}

export function rel(absPath: string): string {
  return path.relative(storageRoot(), absPath).split(path.sep).join("/");
}

export function resultDir(photoId: string, versionId: string): string {
  return path.join(DIRS.results(), photoId, versionId);
}
