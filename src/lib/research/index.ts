// Dealership research: nationwide discovery (OpenStreetMap), website checks (robots.txt + terms first), contact
// details, inventory count and measured listing-photo problems. Everything is free ($0) and OFF until switched on in
// Settings → Research. Never bypasses a block, never sends anything to a dealer, never invents a value.
import type { Db } from "@/lib/db";
import { classify, geocode, nominatimDealers, normDomain, overpassDealers, toLead, type Http } from "./osm";
import { nextRegions } from "./regions";
import { Blocked, checkPolicy, extractContacts, fmtPhone, inventoryLinks, links, listingPhotos, normPhone, Site, statedCount, UA_BASE, vehicleLinks } from "./site";
import { measurePhoto, summarize, type PhotoMeasure } from "./measure";

export const DEFAULT_RESEARCH = {
  website_checks: false,       // check a dealer's website when you save it or when its information is out of date
  discovery: false,            // ongoing nationwide discovery in the background
  regions_per_day: 3, sites_per_day: 25, refresh_days: 60, per_region: 15,
  states: [] as string[],      // empty = nationwide
  generation: 0,               // authorization generation (see control.ts)
  verify_plan: false,          // work through existing dealerships: Strong, Potential, then Awaiting verification
};
export type ResearchSettings = typeof DEFAULT_RESEARCH;

export async function researchSettings(db: Db): Promise<ResearchSettings> {
  const r = await db.query<{ value: Partial<ResearchSettings> }>("SELECT value FROM app_settings WHERE key = 'research'");
  return { ...DEFAULT_RESEARCH, ...(r[0]?.value ?? {}) };
}

async function ua(db: Db) {
  const b = (await db.query<{ value: { your_email?: string } }>("SELECT value FROM app_settings WHERE key = 'business'"))[0]?.value;
  return b?.your_email ? `${UA_BASE} contact: ${b.your_email}` : UA_BASE;
}

/** Evidence score 0-100 with plain-language reasons (measured facts only add the big points). */
export function scoreDealer(x: { inventory_size: number | null; inventory_counted: boolean; assessment: ReturnType<typeof summarize> | null; phone_verified: boolean;
  email: boolean; sources: number; access: string | null }) {
  const reasons: Array<{ points: number; reason: string }> = [];
  const inv = x.inventory_size;
  if (inv != null) reasons.push(inv >= 20 && inv <= 150 ? { points: 25, reason: `${inv} vehicles${x.inventory_counted ? " counted on the website" : " (estimate)"}: a good size for recurring work` }
    : inv > 150 ? { points: 18, reason: `${inv} vehicles: large inventory` } : { points: 8, reason: `${inv} vehicles: small inventory` });
  const a = x.assessment;
  if (a?.cluttered_fraction != null && a.vehicles_analyzed > 0) {
    const pts = Math.round(35 * a.cluttered_fraction);
    const who = (a as { clutter_method?: string }).clutter_method === "visual" ? "Your visual check" : "Measured by the original AutoStudio";
    if (pts) reasons.push({ points: pts, reason: `${who}: ${Math.round(a.cluttered_fraction * 100)}% of ${a.vehicles_analyzed} vehicles on busy backgrounds` });
    if ((a.studio_fraction ?? 0) >= 0.8 || a.cluttered_fraction < 0.25) reasons.push({ points: -25, reason: "Most vehicles are already on clean backgrounds" });
    if (a.measured_tags.includes("inconsistent_backgrounds")) reasons.push({ points: 6, reason: "Measured: backgrounds are inconsistent across vehicles" });
  }
  const w = a?.photo_source.best_width;
  if (w) reasons.push(w >= 1000 ? { points: 12, reason: `Large original photos available (${w} px wide): strongest before/after` } : w >= 700 ? { points: 6, reason: `Standard-size photos (${w} px wide)` } : { points: 0, reason: `Small photos (${w} px wide): weaker before/after` });
  if (x.phone_verified) reasons.push({ points: 8, reason: "Phone number published on the dealer's own website" });
  if (x.email) reasons.push({ points: 4, reason: "Public business email found" });
  if (x.sources) reasons.push({ points: Math.min(5, x.sources), reason: `${x.sources} source${x.sources === 1 ? "" : "s"}` });
  if (x.access && x.access !== "allowed") reasons.push({ points: -10, reason: "Website does not allow automated checks: photos must be reviewed by hand" });
  const score = Math.max(0, Math.min(100, reasons.reduce((s, r) => s + r.points, 0)));
  // like the original: only measured photography problems can make a dealership "qualified"
  const qualified = score >= 60 && (a?.cluttered_fraction ?? 0) >= 0.5;
  return { score, qualified, reasons };
}

// ------------------------------------------------------------------ discovery of one region
export async function discoverRegion(db: Db, region: string, f: Http = fetch, limit = 15) {
  const agent = await ua(db);
  const g = await geocode(f, agent, region);
  let els, provider;
  try { const r = await overpassDealers(f, agent, g); els = r.els; provider = `OpenStreetMap via Overpass (${r.server})`; }
  catch (e) {
    await db.query("INSERT INTO research_runs (region, level, provider, status, error) VALUES ($1, 'city', 'OpenStreetMap Overpass', 'failed', $2)", [region, String(e).slice(0, 500)]);
    els = await nominatimDealers(f, agent, region, g.boundingbox); provider = "OpenStreetMap via Nominatim search";
  }
  const known = new Set((await db.query<{ d: string }>("SELECT lower(domain) d FROM dealerships WHERE domain IS NOT NULL")).map((r) => r.d));
  const knownNames = new Set((await db.query<{ k: string }>("SELECT lower(name) || '|' || lower(COALESCE(city, '')) k FROM dealerships")).map((r) => r.k));
  const keep: Array<{ pr: number; el: (typeof els)[number] }> = []; const seen = new Set<string>(); let dup = 0;
  for (const el of els) {
    const c = classify(el); if (!c.keep) continue;
    const dom = normDomain(el.tags.website ?? el.tags["contact:website"] ?? el.tags.url);
    if (!dom || seen.has(dom)) continue; seen.add(dom);
    if (known.has(dom) || knownNames.has(`${el.tags.name.toLowerCase()}|${(el.tags["addr:city"] ?? "").toLowerCase()}`)) { dup++; continue; }
    keep.push({ pr: c.priority, el });
  }
  keep.sort((a, b) => b.pr - a.pr);
  const added: string[] = [];
  for (const { el } of keep.slice(0, limit)) {
    const l = toLead(el, g.display_name, provider);
    const r = await db.query<{ id: string }>(
      `INSERT INTO dealerships (name, website, domain, address, city, state, zip, phone, phones, sources, notes, stage, recommendation, researched_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'discovered', $12, now()) ON CONFLICT (domain) DO NOTHING RETURNING id`,
      [l.name, l.website, normDomain(l.website), l.address, l.city, l.state ?? region.split(", ").pop(), l.zip, l.phones[0]?.number ?? null, JSON.stringify(l.phones),
       JSON.stringify(l.sources), l.notes, JSON.stringify({ reasons: ["Found on OpenStreetMap: independent used-car dealer with a website (not yet checked)"], source: provider })]);
    if (r.length) added.push(r[0].id);
  }
  await db.query("INSERT INTO research_runs (region, level, provider, status, found, candidates, added, duplicates) VALUES ($1, 'city', $2, $3, $4, $5, $6, $7)",
    [region, provider, added.length ? "ok" : "empty", els.length, keep.length, added.length, dup]);
  return { region, found: els.length, candidates: keep.length, added, duplicates: dup, provider };
}

// ------------------------------------------------------------------ website check of one dealership
/** A significant change (below 60% or above 167% of the earlier figure, at least 10 vehicles apart) is flagged:
 *  a total stated on the dealer's own inventory page is likely current; anything else stays uncertain. */
export function inventoryFlag(prev: number | null, next: number, method: string) {
  if (!prev || Math.abs(next - prev) < 10 || (next >= prev * 0.6 && next <= prev * 1.67)) return null;
  const stated = /stated/.test(method);
  return { status: stated ? "stated" : "uncertain", from: prev, to: next, at: new Date().toISOString(),
    note: stated ? "The dealer's own inventory page states this total. Not yet confirmed by hand." : "Uncertain: the reading may be incomplete. Check by hand." };
}

export const SNAP = `SELECT name, website, phone, phone_verified, email, inventory_size, inventory_source, access_status, score, stage,
  (photo_assessment->>'cluttered_fraction')::float cluttered, (photo_assessment->>'studio_fraction')::float studio, (photo_assessment->>'vehicles_analyzed')::int analyzed,
  (photo_assessment->'photo_source'->>'best_width')::int best_width, (CASE jsonb_typeof(photo_assessment->'photo_source'->'photos') WHEN 'array' THEN jsonb_array_length(photo_assessment->'photo_source'->'photos') WHEN 'number' THEN (photo_assessment->'photo_source'->>'photos')::int END) photos_measured,
  photo_assessment->'photo_source'->>'measured_at' measured_at, photo_assessment->'measured_tags' tags, photo_assessment->>'clutter_method' method
  FROM dealerships WHERE id = $1`;

/** Website check with a verification record: what was known before, what the website shows now, what changed, time taken. */
export async function verifyDealer(db: Db, id: string, f: Http = fetch, opts: { modelPath?: string | null; maxVehicles?: number; batch?: string } = {}) {
  const before = (await db.query<Record<string, unknown>>(SNAP, [id]))[0] ?? null;
  const t = Date.now();
  try {
    const r = await checkSite(db, id, f, opts);
    const after = (await db.query<Record<string, unknown>>(SNAP, [id]))[0] ?? null;
    const changes: Record<string, { before: unknown; after: unknown }> = {};
    for (const k of Object.keys(after ?? {})) if (JSON.stringify(before?.[k] ?? null) !== JSON.stringify(after?.[k] ?? null)) changes[k] = { before: before?.[k] ?? null, after: after?.[k] ?? null };
    const notes = ((await db.query<{ n: unknown }>("SELECT access_evidence->'notes' n FROM dealerships WHERE id = $1", [id]))[0]?.n) ?? [];
    await db.query("INSERT INTO research_checks (dealership_id, batch, ms, requests, policy, before, after, changes, notes) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
      [id, opts.batch ?? null, Date.now() - t, "requests" in r ? r.requests : 0, "policy" in r ? r.policy : null, JSON.stringify(before), JSON.stringify(after), JSON.stringify(changes), JSON.stringify(notes)]);
    return { ...r, ms: Date.now() - t, changed: Object.keys(changes) };
  } catch (e) {
    await db.query("INSERT INTO research_checks (dealership_id, batch, ms, before, error) VALUES ($1, $2, $3, $4, $5)", [id, opts.batch ?? null, Date.now() - t, JSON.stringify(before), String(e).slice(0, 500)]);
    throw e;
  }
}

export async function checkSite(db: Db, id: string, f: Http = fetch, opts: { modelPath?: string | null; maxVehicles?: number } = {}) {
  const [d] = await db.query<{ id: string; website: string | null; phone: string | null; email: string | null; phones: Array<{ number: string; label: string | null; source_url: string | null }>;
    emails: Array<{ email: string }>; sources: string[]; inventory_size: number | null; inventory_source: string | null; is_test: boolean }>("SELECT * FROM dealerships WHERE id = $1", [id]);
  if (!d?.website) return { skipped: "no website" };
  if (d.is_test) return { skipped: "test record: no website is contacted" };
  const s = new Site(d.website, await ua(db), f as typeof fetch);
  const { policy, home } = await checkPolicy(s);
  const contacts = { phones: [] as Array<{ number: string; label: string; source_url: string }>, emails: [] as Array<{ email: string; source_url: string }> };
  let inv: number | null = null, invSource: string | null = null; const vehicles: Array<{ url: string; photos: PhotoMeasure[] }> = []; const counts: number[] = [];
  const listings: Array<{ url: string; title: string | null; photos: string[] }> = [];
  if (policy.crawl_allowed && home) {
    try {
      const c = extractContacts(home, `${s.base}/`); contacts.phones.push(...c.phones); contacts.emails.push(...c.emails);
      const contactPage = links(home, `${s.base}/`).find((a) => s.sameSite(a.href) && /contact/i.test(`${a.href} ${a.text}`))?.href;
      if (contactPage && s.allowed(contactPage)) { const r = await s.get(contactPage); const c2 = extractContacts(r.text, r.final); contacts.phones.push(...c2.phones); contacts.emails.push(...c2.emails); }
      const invUrl = inventoryLinks(home, `${s.base}/`, s).find((u) => s.allowed(u));
      if (invUrl) {
        const r = await s.get(invUrl);
        const vdps = vehicleLinks(r.text, r.final, s);
        const stated = statedCount(r.text);
        const prev = d.inventory_size;
        if (stated && prev && /counted by AutoStudio/i.test(d.inventory_source ?? "") && (stated < prev * 0.3 || stated > prev * 3)) {
          policy.notes.push(`Inventory page states ${stated}, far from the ${prev} counted before: kept ${prev}; check by hand.`);
        } else if (stated) { inv = stated; invSource = `${r.final} (number stated on the dealer's inventory page; counted by AutoStudio)`; }
        else if (vdps.length >= 5 && !(prev && prev > vdps.length)) { inv = vdps.length; invSource = `${r.final} (vehicles listed on the first inventory page; counted by AutoStudio; may be more)`; }
        // when the inventory page lists no vehicle links (often built by script), try vehicle pages recorded earlier
        let pages = vdps;
        if (!pages.length) pages = (await db.query<{ listing_url: string }>(
          "SELECT listing_url FROM dealer_listings WHERE dealership_id = $1 AND listing_url IS NOT NULL ORDER BY found_at DESC LIMIT 12", [id])).map((r) => r.listing_url).filter((u) => s.sameSite(u));
        for (const v of pages.filter((u) => s.allowed(u)).slice(0, (opts.maxVehicles ?? 6) + 4)) {
          if (vehicles.length >= (opts.maxVehicles ?? 6)) break;
          const p = await s.get(v); if (p.status !== 200) continue;
          const photos = listingPhotos(p.text, p.final);
          if (!photos.length) continue;
          counts.push(photos.length);
          const title = p.text.match(/<title>([^<]{3,140})<\/title>/i)?.[1]?.trim() ?? null;
          listings.push({ url: p.final, title, photos: photos.slice(0, 40) });
          const measured: PhotoMeasure[] = [];
          for (const u of photos.slice(0, 2)) {
            const bytes = await s.image(u); if (!bytes) continue;
            // size only: the automatic background measure failed calibration (22 Dec), so backgrounds are judged by you
            const m = await measurePhoto(u, bytes, null); if (m) measured.push(m);
          }
          if (measured.length) vehicles.push({ url: p.final, photos: measured });
        }
      }
    } catch (e) { if (!(e instanceof Blocked)) throw e; policy.notes.push(`Stopped part-way: ${e.message}`); }
  }
  // keep the background judgement already on record (original AutoStudio or your visual check); add measured sizes and counts
  const measuredNow = vehicles.length ? summarize(vehicles, counts) : null;
  const prevA = (await db.query<{ a: Record<string, unknown> | null }>("SELECT photo_assessment a FROM dealerships WHERE id = $1", [id]))[0]?.a ?? null;
  const assessment = measuredNow ? {
    ...(prevA ?? {}), photo_source: measuredNow.photo_source, avg_photos: measuredNow.avg_photos, listings_checked: vehicles.length, examples: measuredNow.examples,
    measured_tags: [...new Set([...((prevA?.measured_tags as string[] | undefined) ?? []).filter((t) => !["low_resolution", "low_photo_count"].includes(t)), ...measuredNow.measured_tags.filter((t) => ["low_resolution", "low_photo_count"].includes(t))])],
  } as unknown as ReturnType<typeof summarize> : null;
  const sitePhones = new Set(contacts.phones.map((p) => p.number));
  const allPhones = [...contacts.phones, ...(d.phones ?? [])].filter((p, i, a) => a.findIndex((q) => normPhone(q.number) === normPhone(p.number)) === i);
  const best = contacts.phones[0]?.number ?? (d.phone ? normPhone(d.phone) : null);
  const phoneVerified = !!best && sitePhones.has(normPhone(best) ?? "");
  const email = d.email ?? contacts.emails[0]?.email ?? null;
  const sources = [...new Set([...(d.sources ?? []), `${s.base}/`, ...policy.terms_urls])];
  const counted = !!invSource;
  const sc = scoreDealer({ inventory_size: inv ?? d.inventory_size, inventory_counted: counted || /counted by AutoStudio/i.test(d.inventory_source ?? ""), assessment,
    phone_verified: phoneVerified, email: !!email, sources: sources.length, access: policy.policy });
  await db.tx(async (t) => {
    await t.query(
      `UPDATE dealerships SET access_status = $2, access_evidence = $3, platform = COALESCE($4, platform), phones = $5, phone = COALESCE($6, phone), phone_verified = $7,
         email = $8, emails = CASE WHEN $9::jsonb = '[]'::jsonb THEN emails ELSE $9::jsonb END, inventory_size = COALESCE($10, inventory_size), inventory_source = COALESCE($11, inventory_source),
         research = CASE WHEN $12::jsonb IS NOT NULL AND photo_assessment IS NOT NULL AND NOT (research ? 'previous_assessment')
           THEN research || jsonb_build_object('previous_assessment', photo_assessment) ELSE research END,
         photo_assessment = COALESCE($12::jsonb, photo_assessment), sources = $13, researched_at = now(), updated_at = now(),
         score = CASE WHEN $12::jsonb IS NULL AND photo_assessment IS NOT NULL THEN score ELSE $14 END,
         recommendation = CASE WHEN $12::jsonb IS NULL AND photo_assessment IS NOT NULL THEN recommendation ELSE $15::jsonb END,
         stage = CASE WHEN stage IN ('discovered', 'qualified') THEN (CASE WHEN $16 THEN 'qualified' ELSE stage END) ELSE stage END
       WHERE id = $1`,
      [id, policy.policy, JSON.stringify(policy), policy.platform ?? null, JSON.stringify(allPhones), best ? fmtPhone(best) : null, phoneVerified, email,
       JSON.stringify(contacts.emails), inv, invSource, assessment ? JSON.stringify(assessment) : null, JSON.stringify(sources), sc.score,
       JSON.stringify({ reasons: sc.reasons.filter((r) => r.points > 0).map((r) => r.reason), cautions: sc.reasons.filter((r) => r.points < 0).map((r) => r.reason), source: "AutoStudio website check" }), sc.qualified]);
    if (inv != null && inv !== d.inventory_size) {
      const method = /number stated/.test(invSource ?? "") ? "stated on the dealer's inventory page" : "vehicles on the first inventory page (may be more)";
      await t.query("INSERT INTO inventory_history (dealership_id, count, source, method) VALUES ($1, $2, $3, $4)", [id, inv, invSource, method]);
      const flag = inventoryFlag(d.inventory_size, inv, method);
      if (flag) await t.query("UPDATE dealerships SET inventory_flag = $2 WHERE id = $1", [id, JSON.stringify(flag)]);
    }
    for (const l of listings) {
      const ex = await t.query("SELECT 1 FROM dealer_listings WHERE dealership_id = $1 AND listing_url = $2", [id, l.url]);
      if (!ex.length) await t.query("INSERT INTO dealer_listings (dealership_id, listing_url, title, photo_urls, photo_count) VALUES ($1, $2, $3, $4, $5)", [id, l.url, l.title, JSON.stringify(l.photos), l.photos.length]);
    }
  });
  return { policy: policy.policy, requests: s.requests, inventory: inv, vehicles: vehicles.length, score: sc.score, qualified: sc.qualified };
}

// ------------------------------------------------------------------ ongoing research (only when switched on)
async function dailyCount(db: Db, kind: string): Promise<number> {
  const r = await db.query<{ n: number }>("SELECT count(*)::int n FROM jobs WHERE kind = $1 AND created_at >= date_trunc('day', now())", [kind]);
  return Number(r[0]?.n ?? 0);
}

/** Today's website checks against the daily cap, for the screens. The day resets at midnight UTC. */
export async function verificationToday(db: Db) {
  const s = await researchSettings(db);
  const { slotsUsed } = await import("./control");
  const today = Math.max(await dailyCount(db, "research.check_site"), await slotsUsed(db));
  const reset = new Date(); reset.setUTCHours(24, 0, 0, 0);
  return { today, cap: s.sites_per_day, left: Math.max(0, s.sites_per_day - today), resetsAt: reset.toISOString() };
}

/** Called every few minutes by the business worker. Does nothing unless research is switched on in Settings. */
export async function researchTick(db: Db, holder = "default") {
  const { holdLease, nextToVerify, queueCheck } = await import("./control");
  const out = { regions: 0, sites: 0, lease: false };
  if (!(await holdLease(db, holder))) return out;   // another scheduler is active
  out.lease = true;
  const s = await researchSettings(db);
  const { enqueue } = await import("@/lib/jobs/queue");
  if (s.discovery) {
    const left = s.regions_per_day - await dailyCount(db, "research.discover");
    if (left > 0) for (const region of await nextRegions(db, Math.min(left, 3), s.states)) {
      await enqueue(db, "research.discover", { region, limit: s.per_region, gen: s.generation ?? 0 }, { key: `discover:${region}:${new Date().toISOString().slice(0, 10)}:g${s.generation ?? 0}`, maxAttempts: 1, priority: 1 }); out.regions++;
    }
  }
  if (s.website_checks && s.verify_plan) {
    const left = s.sites_per_day - await dailyCount(db, "research.check_site");
    const queued = Number((await db.query<{ n: number }>("SELECT count(*)::int n FROM jobs WHERE kind = 'research.check_site' AND status IN ('queued', 'running')"))[0].n);
    if (left > 0 && queued < 3) for (const id of await nextToVerify(db, Math.min(left, 5))) {
      if ((await queueCheck(db, id, { batch: `plan-${new Date().toISOString().slice(0, 10)}` })) === "queued") out.sites++;
    }
  }
  return out;
}
