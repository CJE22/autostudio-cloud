import fs from "node:fs";
import { describe, expect, it } from "vitest";

const set = JSON.parse(fs.readFileSync("fixtures/exterior-validation.json", "utf8"));
const known = new Set(["validation-sets.json", "exterior-validation.json", "outdoor-validation.json"].flatMap((f) => JSON.parse(fs.readFileSync(`fixtures/${f}`, "utf8")).photos.map((p: { title: string }) => p.title)));
const tuning = new Set(["dealer-lot-set.json", "gallery-sets.json", "interior-sets.json"].filter((f) => fs.existsSync(`fixtures/${f}`))
  .flatMap((f) => JSON.parse(fs.readFileSync(`fixtures/${f}`, "utf8")).photos.map((p: { title: string }) => p.title)));
const vehicle = (t: string) => t.replace(/ \(\d+\)\.\w+$/, "");

describe("independent exterior validation set", () => {
  it("has at least 100 photos of many vehicles, none dominating", () => {
    expect(set.selection.length).toBeGreaterThanOrEqual(100);
    const per = new Map<string, number>(); for (const t of set.selection) per.set(vehicle(t), (per.get(vehicle(t)) ?? 0) + 1);
    expect(per.size).toBeGreaterThanOrEqual(25);
    expect(Math.max(...per.values())).toBeLessThanOrEqual(10);
  });
  it("every photo is a hold-out with a known source and never part of a tuning set", () => {
    for (const t of set.selection) { expect(known.has(t)).toBe(true); expect(tuning.has(t)).toBe(false); expect(set.truth[t]).toBe("exterior"); }
    for (const p of set.photos) { expect(p.tags).toContain("holdout"); expect(p.license).toBe("CC BY-SA 4.0"); expect(p.sha1).toMatch(/^[0-9a-f]{40}$/); }
  });
});

describe("outdoor validation set", () => {
  const o = JSON.parse(fs.readFileSync("fixtures/outdoor-validation.json", "utf8"));
  it("is independent, attributed and diverse", () => {
    expect(o.photos.length).toBeGreaterThanOrEqual(90);
    expect(new Set(o.photos.map((p: { tags: string[] }) => p.tags.find((t) => t.startsWith("gallery:")))).size).toBeGreaterThanOrEqual(50);
    for (const p of o.photos) { expect(tuning.has(p.title)).toBe(false); expect(set.selection.includes(p.title)).toBe(false); expect(p.author).toBe("Mr.choppers"); expect(p.sha1).toMatch(/^[0-9a-f]{40}$/); }
  });
});
