// Quality control: suitability decisions, compatibility ranking, gallery consistency, rule undo and the gate.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "as-qc-"));
process.env.AUTOSTUDIO_DATA_DIR = TMP;

import { db as getDb, type Db } from "@/lib/db";
import { addPhoto } from "@/lib/photo/library";
import { COLLECTIONS, collectionPrompt, TEST_PLAN } from "@/lib/photo/collections";
import { ensureRules, preRenderGate, ruleEnabled, setRuleStatus } from "@/lib/photo/qc";
// @ts-expect-error plain JS module
import { suitabilityDecision } from "@/photo-engine/suitability.mjs";
// @ts-expect-error plain JS module
import { recommend } from "@/photo-engine/compatibility.mjs";
// @ts-expect-error plain JS module
import { galleryConsistency, tileGrid } from "@/photo-engine/detect.mjs";

let db: Db;
beforeAll(async () => { db = await getDb(); await ensureRules(db); });
afterAll(async () => { await db.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

const base = { vehicleFound: true, vehicleScore: 0.9, obstructions: [], attachedSalient: 0, otherVehicles: [], cut: { left: 0, right: 0, top: 0, bottom: 0 } };
describe("suitability decision", () => {
  it("passes a clean photo and stops clear problems; uncertain ones go to a person", () => {
    expect(suitabilityDecision(base).verdict).toBe("ok");
    expect(suitabilityDecision({ ...base, obstructions: [{ name: "dining table", score: 0.8, hides: 0.08 }] }).verdict).toBe("block");
    expect(suitabilityDecision({ ...base, attachedSalient: 0.3 }).verdict).toBe("block");
    expect(suitabilityDecision({ ...base, cut: { ...base.cut, top: 0.46 } }).verdict).toBe("block");
    expect(suitabilityDecision({ ...base, cut: { ...base.cut, right: 0.14 } }).verdict).toBe("review");
    expect(suitabilityDecision({ ...base, attachedSalient: 0.04 }).verdict).toBe("review");
    expect(suitabilityDecision({ ...base, vehicleScore: 0.4 }).verdict).toBe("review");
    expect(suitabilityDecision({ ...base, otherVehicles: [{ name: "car", relation: "beside it", sizeVsMain: 0.9 }] }).verdict).toBe("block");
    expect(suitabilityDecision({ vehicleFound: false }).verdict).toBe("block");
    // class-agnostic: an unknown object (stand, easel, sign) standing inside the vehicle's outline
    expect(suitabilityDecision({ ...base, hiddenBySalient: 0.06 }).verdict).toBe("block");
    expect(suitabilityDecision({ ...base, hiddenBySalient: 0.03 }).verdict).toBe("review");
  });
});

const m = (o: Record<string, unknown> = {}) => ({ paint: { lightness: 0.3, saturation: 0.1, hue: 0, name: "grey/silver" }, reflections: [], highlights: { pattern: "soft, diffuse light" },
  shadow: {}, framing: {}, outdoorLight: { light: "overcast" }, ...o });
describe("compatibility", () => {
  it("ranks an indoor spotlit photo into the spotlight showroom and never outdoors", () => {
    const r = recommend(m({ highlights: { pattern: "many small point lights" } }), "indoor", COLLECTIONS);
    expect(r.best.collection).toBe("showroom"); expect(r.best.variant).toBe("spotlight-grid");
    expect(r.ranked.filter((x: { collection: string; score: number }) => x.collection === "landscape").every((x: { score: number }) => x.score < 0)).toBe(true);
  });
  it("counts a green reflection against neutral outdoor scenes and for the landscape", () => {
    const r = recommend(m({ reflections: [{ name: "green", share: 0.026 }] }), "outdoor", COLLECTIONS);
    expect(r.best.collection).toBe("landscape");
    const minimal = r.ranked.find((x: { variant: string }) => x.variant === "minimalist-outdoor");
    expect(minimal.against.join(" ")).toMatch(/green reflection/);
  });
  it("uncertain sun or overcast leaves the weather to a person", () => {
    const r = recommend(m({ outdoorLight: { light: "uncertain" } }), "outdoor", COLLECTIONS);
    expect(r.best.weather).toBeNull(); expect(r.needsPerson).toBe(true);
  });
});

describe("gallery consistency and tiles", () => {
  it("flags the photo whose floor or walls differ from the rest", () => {
    const s = (L: number) => ({ floor: { L, a: 0, b: 0 }, walls: { L: 70, a: 0, b: 0 } });
    const r = galleryConsistency([{ id: "1", ...s(40) }, { id: "2", ...s(42) }, { id: "3", ...s(41) }, { id: "4", ...s(70) }]);
    expect(r.rows.find((x: { id: string }) => x.id === "4").flags.length).toBe(1);
    expect(r.rows.find((x: { id: string }) => x.id === "1").flags.length).toBe(0);
  });
  it("tiles cover the picture with overlap", () => {
    const t = tileGrid(1600, 1200, 4, 3);
    expect(t).toHaveLength(13);
    expect(Math.max(...t.map((r: number[]) => r[0] + r[2]))).toBe(1600);
    expect(Math.max(...t.map((r: number[]) => r[1] + r[3]))).toBe(1200);
  });
});

describe("plan and prompts", () => {
  it("Stage 2 uses one environment per gallery with the strongest wording, plus two gate tests", () => {
    const s2 = TEST_PLAN.filter((t) => t.stage === 2);
    expect(s2.filter((t) => t.collection === "showroom" && t.expect !== "blocked").every((t) => t.wording === "B" && t.variant === "spotlight-grid")).toBe(true);
    expect(s2.filter((t) => t.collection === "gray-studio").every((t) => t.wording === "A" && t.variant === "mid")).toBe(true);
    expect(s2.filter((t) => t.expect === "blocked")).toHaveLength(2);
  });
  it("outdoor prompts (revision 3) leave nowhere for a car to be; indoor showroom wording B is unchanged", () => {
    expect(collectionPrompt("outdoor-lot", "modern-dealership", "A", "overcast")).toMatch(/opaque glass.*nothing parked anywhere/);
    expect(collectionPrompt("landscape", "park-road", "A", "sun")).toMatch(/no road/);
    expect(collectionPrompt("showroom", "spotlight-grid", "B")).toMatch(/frosted glass panels that show nothing behind them/);
  });
});

describe("rules and the gate", () => {
  it("a disabled rule can be enabled again, and the history keeps both changes", async () => {
    await setRuleStatus(db, "qc.kept_foreground", "disabled", "owner", "test");
    expect(await ruleEnabled(db, "qc.kept_foreground")).toBe(false);
    await setRuleStatus(db, "qc.kept_foreground", "enabled", "owner", "undo");
    expect(await ruleEnabled(db, "qc.kept_foreground")).toBe(true);
    const h = (await db.query<{ history: unknown[] }>("SELECT history FROM learned_rules WHERE id = 'qc.kept_foreground'"))[0].history;
    expect(h.length).toBeGreaterThanOrEqual(3);
  });
  it("the gate stops a photo marked unsuitable, and a reviewed one only after your allowance", async () => {
    const jpg = await sharp({ create: { width: 200, height: 150, channels: 3, background: { r: 10, g: 80, b: 90 } } }).jpeg().toBuffer();
    const id = (await addPhoto(db, { buf: jpg, name: "x.jpg", basis: "own_photos", shotType: "exterior" })).id;
    const put = (verdict: string) => db.query(`INSERT INTO photo_analysis (photo_id, kind, result) VALUES ($1, 'suitability', $2) ON CONFLICT (photo_id, kind) DO UPDATE SET result = EXCLUDED.result, override = NULL`,
      [id, JSON.stringify({ decision: { verdict, reasons: verdict === "block" ? ["dining table in front"] : [], review: verdict === "review" ? ["possible stand"] : [] } })]);
    await put("block"); expect((await preRenderGate(db, id)).send).toBe(false);
    await put("review"); expect((await preRenderGate(db, id)).send).toBe(false);
    await db.query("UPDATE photo_analysis SET override = $2 WHERE photo_id = $1", [id, JSON.stringify({ decision: "send" })]);
    expect((await preRenderGate(db, id)).send).toBe(true);
    await put("ok"); expect((await preRenderGate(db, id)).send).toBe(true);
    await setRuleStatus(db, "qc.suitability_gate", "disabled", "owner", "test"); await put("block");
    expect((await preRenderGate(db, id)).send).toBe(true);   // undo: the rule no longer stops anything
    await setRuleStatus(db, "qc.suitability_gate", "enabled", "owner", "test");
  });
});

describe("mask widening", () => {
  it("growMask really widens and narrows (a blur and threshold in one sharp pipeline did not)", async () => {
    // @ts-expect-error plain JS module
    const { growMask } = await import("@/photo-engine/detect.mjs");
    const W = 60, H = 40, m = Buffer.alloc(W * H);
    for (let y = 15; y < 25; y++) for (let x = 20; x < 40; x++) m[y * W + x] = 255;
    const count = (b: Buffer) => b.reduce((s: number, v: number) => s + (v > 127 ? 1 : 0), 0);
    expect(count(await growMask(m, W, H, 3, 8))).toBeGreaterThan(count(m));
    expect(count(await growMask(m, W, H, 3, 250))).toBeLessThan(count(m));
  });
});
