// Imports dealership research from the original AutoStudio. The original database is never opened directly:
// its files are copied into data/migration first and only the copy is read. Re-running is safe: rows are matched
// by their original id or website domain, existing AutoStudio Cloud values are never overwritten (only empty
// fields are filled), and every run writes a verification report.
import fs from "node:fs";
import path from "node:path";
import type { Db } from "@/lib/db";
import { dataDir } from "@/lib/env";
import { legacyDataDir } from "@/lib/photo/library";

type R = Record<string, unknown>;
const j = (v: unknown, d: unknown = null) => { if (v == null || v === "") return d; try { return JSON.parse(String(v)); } catch { return d; } };
const s = (v: unknown) => (v == null || String(v).trim() === "" ? null : String(v));
const n = (v: unknown) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const ts = (v: unknown) => (s(v) ? new Date(String(v).replace(" ", "T") + (String(v).includes("Z") || String(v).includes("+") ? "" : "Z")).toISOString() : null);

export function reportFile() { return path.join(dataDir(), "migration", "legacy-import-report.json"); }

/** Maps the original app's status / stage / saved / liked fields to a Discover stage and a pipeline step. */
export function mapStage(r: R): { stage: string; pipeline: string | null } {
  const status = String(r.status ?? ""), stage = String(r.stage ?? "");
  if (status === "Lost" || stage === "Not interested") return { stage: "lost", pipeline: "not_interested" };
  if (Number(r.saved) === 1) return { stage: "saved", pipeline: status === "Interested" || stage === "Awaiting photo permission" ? "interested" : "new" };
  if (Number(r.liked) === -1) return { stage: "rejected", pipeline: null };
  return { stage: Number(r.lead_score ?? 0) >= 60 ? "qualified" : "discovered", pipeline: null };
}

/** Plain-language reasons from the original score evidence (only the measured / sourced ones). */
export function reasonsFrom(evidence: Array<{ reason?: string; kind?: string }>): string[] {
  return (evidence ?? []).filter((e) => e.kind !== "minus" && e.reason).map((e) => String(e.reason));
}

function snapshot(src: string): string {
  // keep the three most recent snapshots; older copies are removed (the original files are never touched)
  const root = path.join(dataDir(), "migration");
  if (fs.existsSync(root)) for (const old of fs.readdirSync(root).filter((f) => f.startsWith("legacy-snapshot-")).sort().slice(0, -2))
    fs.rmSync(path.join(root, old), { recursive: true, force: true });
  const dir = path.join(dataDir(), "migration", `legacy-snapshot-${new Date().toISOString().replace(/[:.]/g, "-")}`);
  fs.mkdirSync(dir, { recursive: true });
  for (const f of ["autostudio.db", "autostudio.db-wal", "autostudio.db-shm"]) {
    const p = path.join(src, f);
    if (fs.existsSync(p)) fs.copyFileSync(p, path.join(dir, f), fs.constants.COPYFILE_EXCL);
  }
  return path.join(dir, "autostudio.db");
}

export interface ImportReport {
  at: string; snapshot: string; source: Record<string, number>;
  dealerships: { inserted: number; merged: number; unchanged: number; skipped: number };
  listings: { inserted: number; existing: number; orphan: number };
  feedback: { inserted: number; existing: number }; searches: { inserted: number; existing: number };
  verification: { checked: number; mismatches: Array<{ legacy_id: number; field: string; source: unknown; imported: unknown }>;
    duplicateDomains: number; countsMatch: boolean };
}

export async function importLegacy(db: Db, opts: { sourceDir?: string; dbFile?: string } = {}): Promise<ImportReport> {
  const file = opts.dbFile ?? snapshot(opts.sourceDir ?? legacyDataDir());
  const { DatabaseSync } = await import(/* webpackIgnore: true */ "node:sqlite");
  const src = new DatabaseSync(file);
  const all = (q: string) => src.prepare(q).all() as R[];
  const count = (t: string) => Number((src.prepare(`SELECT count(*) n FROM "${t}"`).get() as R).n);
  const report: ImportReport = {
    at: new Date().toISOString(), snapshot: file,
    source: { dealerships: count("dealerships"), vehicles: count("vehicles"), feedback: count("feedback"),
      photo_feedback: count("photo_feedback"), search_history: count("search_history") },
    dealerships: { inserted: 0, merged: 0, unchanged: 0, skipped: 0 }, listings: { inserted: 0, existing: 0, orphan: 0 },
    feedback: { inserted: 0, existing: 0 }, searches: { inserted: 0, existing: 0 },
    verification: { checked: 0, mismatches: [], duplicateDomains: 0, countsMatch: false },
  };
  const idMap = new Map<number, string>();
  const fresh = new Set<number>();

  const dealers = all("SELECT * FROM dealerships WHERE COALESCE(is_test, 0) = 0 ORDER BY id");
  await db.tx(async (t) => {
    for (const r of dealers) {
      const lid = Number(r.id);
      const domain = s(r.domain)?.toLowerCase() ?? null;
      if (!s(r.name)) { report.dealerships.skipped++; continue; }
      const { stage, pipeline } = mapStage(r);
      const evidence = j(r.score_evidence, []) as Array<{ reason?: string; kind?: string }>;
      const research = j(r.research, {}) as R;
      const v = {
        name: s(r.name), website: s(r.website), domain, city: s(r.city), state: s(r.state), phone: s(r.phone), email: s(r.email),
        phone_verified: Number(r.phone_verified) === 1, inventory_size: n(r.inventory_size),
        score: n(r.lead_score) == null ? null : Math.max(0, Math.min(100, Math.round(Number(r.lead_score)))),
        recommendation: { reasons: reasonsFrom(evidence), source: "original AutoStudio" },
        sources: j(r.source_urls, []), verified_at: ts(r.verified_on),
        address: s(r.address), zip: s(r.zip), phones: j(r.phones, []), emails: j(r.emails, []), phone_note: s(r.phone_note),
        decision_maker: s(r.decision_maker), decision_maker_title: s(r.decision_maker_title),
        inventory_source: s(research.inventory_source_url), photo_assessment: j(r.analysis, null), research,
        access_status: s(r.crawl_policy), access_evidence: j(r.policy_evidence, null), platform: s(r.platform),
        notes: [s(r.notes), s(r.personal_notes)].filter(Boolean).join("\n\n") || null,
        preference: Number(r.liked) === 1 ? 1 : Number(r.liked) === -1 ? -1 : 0,
        next_follow_up: ts(r.next_follow_up), quoted_price: n(r.quoted_price),
        researched_at: ts(r.updated_at ?? r.created_at), legacy_score_evidence: evidence, created_at: ts(r.created_at),
      };
      const found = await t.query<{ id: string; legacy_id: number | null }>(
        "SELECT id, legacy_id FROM dealerships WHERE legacy_id = $1 OR ($2::text IS NOT NULL AND lower(domain) = $2) ORDER BY (legacy_id = $1) DESC LIMIT 1", [lid, domain]);
      if (found.length) {
        const id = found[0].id; idMap.set(lid, id);
        const before = JSON.stringify((await t.query("SELECT to_jsonb(x) - 'updated_at' r FROM dealerships x WHERE id = $1", [id]))[0]);
        // fill only empty fields; never overwrite what AutoStudio Cloud already holds
        const r2 = await t.query<{ id: string }>(
          `UPDATE dealerships SET legacy_id = COALESCE(legacy_id, $2),
             website = COALESCE(website, $3), city = COALESCE(city, $4), state = COALESCE(state, $5), phone = COALESCE(phone, $6),
             email = COALESCE(email, $7), inventory_size = COALESCE(inventory_size, $8), address = COALESCE(address, $9), zip = COALESCE(zip, $10),
             phones = CASE WHEN phones = '[]'::jsonb THEN $11::jsonb ELSE phones END, emails = CASE WHEN emails = '[]'::jsonb THEN $12::jsonb ELSE emails END,
             phone_note = COALESCE(phone_note, $13), decision_maker = COALESCE(decision_maker, $14), decision_maker_title = COALESCE(decision_maker_title, $15),
             inventory_source = COALESCE(inventory_source, $16), photo_assessment = COALESCE(photo_assessment, $17::jsonb),
             research = CASE WHEN research = '{}'::jsonb THEN $18::jsonb ELSE research END, access_status = COALESCE(access_status, $19),
             access_evidence = COALESCE(access_evidence, $20::jsonb), platform = COALESCE(platform, $21), notes = COALESCE(notes, $22),
             legacy_score_evidence = COALESCE(legacy_score_evidence, $23::jsonb), researched_at = COALESCE(researched_at, $24)
           WHERE id = $1 RETURNING id`,
          [id, lid, v.website, v.city, v.state, v.phone, v.email, v.inventory_size, v.address, v.zip, JSON.stringify(v.phones), JSON.stringify(v.emails),
           v.phone_note, v.decision_maker, v.decision_maker_title, v.inventory_source, v.photo_assessment ? JSON.stringify(v.photo_assessment) : null,
           JSON.stringify(v.research), v.access_status, v.access_evidence ? JSON.stringify(v.access_evidence) : null, v.platform, v.notes,
           JSON.stringify(v.legacy_score_evidence), v.researched_at]);
        const after = JSON.stringify((await t.query("SELECT to_jsonb(x) - 'updated_at' r FROM dealerships x WHERE id = $1", [r2[0].id]))[0]);
        if (after !== before) report.dealerships.merged++; else report.dealerships.unchanged++;
        continue;
      }
      const ins = await t.query<{ id: string }>(
        `INSERT INTO dealerships (legacy_id, name, website, domain, city, state, phone, email, phone_verified, inventory_size, stage, score,
           recommendation, sources, verified_at, address, zip, phones, emails, phone_note, decision_maker, decision_maker_title, inventory_source,
           photo_assessment, research, access_status, access_evidence, platform, notes, preference, pipeline, next_follow_up, quoted_price,
           researched_at, legacy_score_evidence, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,
           COALESCE($36::timestamptz, now()), now()) RETURNING id`,
        [lid, v.name, v.website, v.domain, v.city, v.state, v.phone, v.email, v.phone_verified, v.inventory_size, stage, v.score,
         JSON.stringify(v.recommendation), JSON.stringify(v.sources), v.verified_at, v.address, v.zip, JSON.stringify(v.phones), JSON.stringify(v.emails),
         v.phone_note, v.decision_maker, v.decision_maker_title, v.inventory_source, v.photo_assessment ? JSON.stringify(v.photo_assessment) : null,
         JSON.stringify(v.research), v.access_status, v.access_evidence ? JSON.stringify(v.access_evidence) : null, v.platform, v.notes, v.preference,
         pipeline, v.next_follow_up, v.quoted_price, v.researched_at, JSON.stringify(v.legacy_score_evidence), v.created_at]);
      idMap.set(lid, ins[0].id); fresh.add(lid); report.dealerships.inserted++;
    }
  });

  // listings seen on dealer websites (evidence behind the photo assessments)
  const have = new Set((await db.query<{ legacy_id: number }>("SELECT legacy_id FROM dealer_listings WHERE legacy_id IS NOT NULL")).map((r) => Number(r.legacy_id)));
  const listings = all("SELECT * FROM vehicles ORDER BY id");
  for (let i = 0; i < listings.length; i += 500) {
    await db.tx(async (t) => {
      for (const r of listings.slice(i, i + 500)) {
        const lid = Number(r.id);
        if (have.has(lid)) { report.listings.existing++; continue; }
        const did = idMap.get(Number(r.dealership_id));
        if (!did) { report.listings.orphan++; continue; }
        await t.query(
          `INSERT INTO dealer_listings (legacy_id, dealership_id, listing_url, vin, stock_number, title, year, make, model, price, mileage, photo_urls, photo_count, analysis, demo_score, found_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,COALESCE($16::timestamptz, now())) ON CONFLICT (legacy_id) DO NOTHING`,
          [lid, did, s(r.listing_url), s(r.vin), s(r.stock_number), s(r.title), n(r.year), s(r.make), s(r.model), n(r.price), n(r.mileage),
           JSON.stringify(j(r.photo_urls, [])), n(r.photo_count), r.analysis ? JSON.stringify(j(r.analysis, null)) : null, n(r.demo_score), ts(r.found_at)]);
        report.listings.inserted++;
      }
    });
  }

  // learning signals
  const fb = [
    ...all("SELECT * FROM feedback ORDER BY id").map((r) => ({ key: `f:${r.id}`, dealer: Number(r.dealership_id), action: String(r.action), reasons: j(r.reasons, []),
      features: (j(r.snapshot, {}) as R).features ?? [], photo: null, note: s(r.note), at: ts(r.ts) })),
    ...all("SELECT * FROM photo_feedback ORDER BY id").map((r) => ({ key: `p:${r.id}`, dealer: Number(r.dealership_id), action: `photo_${r.action}`, reasons: j(r.reasons, []),
      features: (j(r.measured, {}) as R).tags ?? [], photo: s(r.photo_url), note: null, at: ts(r.created_at) })),
  ];
  await db.tx(async (t) => {
    for (const f of fb) {
      const did = idMap.get(f.dealer) ?? null;
      const r = await t.query(
        `INSERT INTO dealer_feedback (legacy_id, dealership_id, action, reasons, features, photo_url, note, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,COALESCE($8::timestamptz, now())) ON CONFLICT (legacy_id) DO NOTHING RETURNING id`,
        [f.key, did, f.action, JSON.stringify(f.reasons), JSON.stringify(f.features), f.photo, f.note, f.at]);
      if (r.length) report.feedback.inserted++; else report.feedback.existing++;
      // save / reject history for dealerships created by this import (once)
      const dec = { save: "saved", unsave: "restored", not_interested: "rejected", dislike: "rejected" }[f.action];
      if (r.length && did && dec && fresh.has(f.dealer))
        await t.query("INSERT INTO dealership_decisions (dealership_id, decision, reason, created_at) VALUES ($1,$2,$3,COALESCE($4::timestamptz, now()))",
          [did, dec, `original AutoStudio${(f.reasons as string[]).length ? ": " + (f.reasons as string[]).join(", ") : ""}`, f.at]);
    }
    for (const r of all("SELECT * FROM search_history ORDER BY id")) {
      const x = await t.query(
        `INSERT INTO research_runs (legacy_id, region, level, provider, status, found, candidates, added, duplicates, error, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,COALESCE($11::timestamptz, now())) ON CONFLICT (legacy_id) DO NOTHING RETURNING id`,
        [Number(r.id), s(r.region), s(r.level), s(r.provider), s(r.status), n(r.found), n(r.candidates), n(r.added), n(r.duplicates), s(r.error)?.slice(0, 500) ?? null, ts(r.ts)]);
      if (x.length) report.searches.inserted++; else report.searches.existing++;
    }
  });

  // verification: every original dealership is present exactly once, and key fields match the source
  const imported = await db.query<R>("SELECT legacy_id, name, domain, phone, inventory_size, score, state FROM dealerships WHERE legacy_id IS NOT NULL");
  const byLid = new Map(imported.map((r) => [Number(r.legacy_id), r]));
  for (const r of dealers) {
    const m = byLid.get(Number(r.id));
    if (!m) { report.verification.mismatches.push({ legacy_id: Number(r.id), field: "missing", source: r.name, imported: null }); continue; }
    report.verification.checked++;
    if (!fresh.has(Number(r.id))) continue;  // merged rows keep the newer AutoStudio Cloud values by design
    const want: R = { name: s(r.name), domain: s(r.domain)?.toLowerCase() ?? null, phone: s(r.phone), inventory_size: n(r.inventory_size), state: s(r.state),
      score: n(r.lead_score) == null ? null : Math.max(0, Math.min(100, Math.round(Number(r.lead_score)))) };
    for (const [k, w] of Object.entries(want)) {
      const got = m[k] == null ? null : typeof w === "number" ? Number(m[k]) : String(m[k]);
      if (got !== w) report.verification.mismatches.push({ legacy_id: Number(r.id), field: k, source: w, imported: got });
    }
  }
  report.verification.duplicateDomains = Number((await db.query<{ n: number }>(
    "SELECT count(*)::int n FROM (SELECT lower(domain) FROM dealerships WHERE domain IS NOT NULL GROUP BY 1 HAVING count(*) > 1) x"))[0].n);
  const listingCount = Number((await db.query<{ n: number }>("SELECT count(*)::int n FROM dealer_listings WHERE legacy_id IS NOT NULL"))[0].n);
  report.verification.countsMatch = report.verification.checked === dealers.length - report.dealerships.skipped
    && listingCount === report.source.vehicles - report.listings.orphan && report.verification.mismatches.length === 0;
  src.close();
  fs.mkdirSync(path.dirname(reportFile()), { recursive: true });
  fs.writeFileSync(reportFile(), JSON.stringify(report, null, 1));
  return report;
}

export function lastImportReport(): ImportReport | null {
  try { return JSON.parse(fs.readFileSync(reportFile(), "utf8")); } catch { return null; }
}
