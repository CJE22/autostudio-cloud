// Studio > Collection tests: the representative test of AutoStudio's six signature collections (free sandbox renders,
// watermarked). Organised by collection and vehicle, each with original-versus-edited comparison, full-resolution
// files, technical indicators and your review. Your approvals record visual quality only: a sandbox test is never
// deliverable, and nothing here is ever approved automatically. AutoLearn summarises what you approved and rejected.
import Link from "next/link";
import { db } from "@/lib/db";
import { COLLECTIONS, CRITERIA, TEST_PLAN, type CollectionKey } from "@/lib/photo/collections";
import { TEST_PROVIDER } from "@/lib/photo/collection-test";
import { FLAWS } from "@/lib/photo/flaws";
import { View } from "../workspace/client";
import { allowPhoto, reviewTest, setRule } from "./actions";
import { ensureRules } from "@/lib/photo/qc";
import { readinessMetrics } from "@/lib/photo/metrics";
// @ts-expect-error plain JS module
import { galleryConsistency } from "@/photo-engine/detect.mjs";

export const dynamic = "force-dynamic";

type Row = { id: string; photo_id: string; path: string; params: { testId: string; stage: number; collection: CollectionKey; collectionName: string; variant: string; wording: string;
  weather: string | null; prompt: string; purpose: string; expect: string | null; ms: number; billing?: "sandbox" | "paid" | "reused"; credits?: number; promptRevision?: number; reusedFrom?: string };
  checks: { preservation?: { changedShare: number; meanDiff: number; outline: string } | null; flags?: { code: string; severity: string; label: string }[];
    qc?: { autoRejected: boolean; reasons: string[]; stats: unknown; ms: number }; autoVerdict?: string; qcError?: string };
  original_path: string; original_name: string; width: number; height: number; created_at: string;
  verdict: string | null; flaws: string[] | null; note: string | null };
const img = (p: string, w: number) => `/api/files/${p}?w=${w}`;
const flawName = Object.fromEntries(FLAWS);
const vname = (c: CollectionKey, v: string) => COLLECTIONS.find((x) => x.key === c)?.variants.find((x) => x.key === v)?.name ?? v;
const nice = (n: string) => n.replace(/\.\w+$/, "");

export default async function CollectionTests({ searchParams }: { searchParams: Promise<{ stage?: string; collection?: string; view?: string; msg?: string; err?: string }> }) {
  const sp = await searchParams;
  const d = await db();
  const rows = await d.query<Row>(
    `SELECT v.id, v.photo_id, v.path, v.params, v.checks, v.created_at, p.original_path, p.original_name, p.width, p.height, r.verdict, r.flaws, r.note
     FROM photo_versions v JOIN photos p ON p.id = v.photo_id
     LEFT JOIN LATERAL (SELECT verdict, flaws, note FROM version_reviews WHERE version_id = v.id ORDER BY created_at DESC LIMIT 1) r ON true
     WHERE v.provider = $1 ORDER BY v.params->>'collection', p.original_name, v.params->>'testId'`, [TEST_PROVIDER]);
  const jobs = await d.query<{ test: string; status: string; last_error: string | null }>(
    "SELECT DISTINCT ON (payload->>'testId') payload->>'testId' test, status, last_error FROM jobs WHERE kind IN ('photo.collection_test', 'photo.collection_test_paid') ORDER BY payload->>'testId', id DESC");
  const auth = (await d.query<{ value: { max: number; used: number } }>("SELECT value FROM app_settings WHERE key = 'collection_paid_authorization'"))[0]?.value ?? null;
  const jobOf = new Map(jobs.map((j) => [j.test, j]));
  await ensureRules(d);
  const rm = await readinessMetrics(d);
  const scenes = await d.query<{ id: string; vehicle: string; collection: string; variant: string; weather: string | null; status: string; analysis: { choice?: { flagged: string[]; excluded: { photoId: string; why: string }[]; minScore: number } }; consistency: unknown }>(
    "SELECT id, vehicle, collection, variant, weather, status, analysis, consistency FROM scenes ORDER BY updated_at DESC");
  const rules = await d.query<{ id: string; title: string; kind: string; status: string; description: string; evidence: Record<string, string>; history: { at: string; status: string; by: string; reason?: string }[] }>(
    "SELECT id, title, kind, status, description, evidence, history FROM learned_rules ORDER BY kind, id");
  const failures = await d.query<{ id: number; created_at: string; source: string; test_id: string | null; code: string; cause: string; settings: Record<string, unknown>; corrective_action: string | null; status: string; original_name: string | null }>(
    "SELECT f.id, f.created_at, f.source, f.test_id, f.code, f.cause, f.settings, f.corrective_action, f.status, p.original_name FROM quality_failures f LEFT JOIN photos p ON p.id = f.photo_id ORDER BY f.created_at DESC LIMIT 80");
  const analysis = new Map<string, { suitability?: { decision: { verdict: string; reasons: string[]; review: string[] } }; suitOverride?: unknown; compatibility?: { place: string | null; recommendation: { best: { collectionName: string; variantName: string; weather: string | null; reasons: string[] } | null; avoid: { collection: string; variant: string; against: string[] }[]; needsPerson: boolean } } }>();
  for (const a of await d.query<{ photo_id: string; kind: string; result: never; override: unknown }>("SELECT photo_id, kind, result, override FROM photo_analysis WHERE photo_id = ANY($1::uuid[])", [[...new Set(TEST_PLAN.map((t) => t.photoId))]])) {
    const x = analysis.get(a.photo_id) ?? {}; if (a.kind === "suitability") { x.suitability = a.result; x.suitOverride = a.override; } else if (a.kind === "compatibility") x.compatibility = a.result; analysis.set(a.photo_id, x);
  }
  const sceneIds = (await d.query<{ id: string }>("SELECT DISTINCT unnest(photo_ids)::text id FROM scenes")).map((x) => x.id);
  const photoName = new Map((await d.query<{ id: string; original_name: string }>("SELECT id, original_name FROM photos WHERE id = ANY($1::uuid[])", [[...new Set([...TEST_PLAN.map((t) => t.photoId), ...sceneIds])]])).map((p) => [p.id, p.original_name]));
  const cond = new Map((await d.query<{ photo_id: string; place: string; place_confidence: number; light: string | null; details: { light?: { reason: string } | null } }>(
    "SELECT photo_id, place, place_confidence, light, details FROM photo_conditions WHERE photo_id = ANY($1::uuid[])", [[...new Set(TEST_PLAN.map((t) => t.photoId))]])).map((c) => [c.photo_id, c]));
  const stage = Number(sp.stage) || 0;
  const coll = COLLECTIONS.some((c) => c.key === sp.collection) ? (sp.collection as CollectionKey) : null;
  const byVehicle = sp.view === "vehicle";
  const shown = rows.filter((r) => (!stage || r.params.stage === stage) && (!coll || r.params.collection === coll));
  const q = (o: Record<string, string | undefined>) => "/studio/collections?" + new URLSearchParams(Object.entries({ stage: stage ? String(stage) : undefined, collection: coll ?? undefined, view: byVehicle ? "vehicle" : undefined, ...o }).filter(([, v]) => v) as [string, string][]).toString();
  const back = q({});

  // progress per stage
  const stages = [1, 2, 3].map((s) => {
    const plan = TEST_PLAN.filter((t) => t.stage === s);
    const done = rows.filter((r) => r.params.stage === s);
    const failed = plan.filter((t) => jobOf.get(t.id)?.status === "failed").length;
    const waiting = plan.filter((t) => ["queued", "running"].includes(jobOf.get(t.id)?.status ?? "")).length;
    return { s, planned: plan.length, done: done.length, reviewed: done.filter((r) => r.verdict).length, failed, waiting };
  });

  // AutoLearn: what you approved and rejected, per collection and configuration
  const learn = COLLECTIONS.map((c) => {
    const mine = rows.filter((r) => r.params.collection === c.key && r.verdict);
    const configs = new Map<string, { n: number; ok: number; fix: number; bad: number }>();
    for (const r of mine) { const k = `${vname(c.key, r.params.variant)} · wording ${r.params.wording}${r.params.weather ? ` · ${r.params.weather}` : ""}`;
      const x = configs.get(k) ?? { n: 0, ok: 0, fix: 0, bad: 0 }; x.n++; if (r.verdict === "acceptable") x.ok++; else if (r.verdict === "unacceptable") x.bad++; else x.fix++; configs.set(k, x); }
    const reasons = new Map<string, number>(); for (const r of mine) for (const f of r.flaws ?? []) reasons.set(f, (reasons.get(f) ?? 0) + 1);
    return { c, n: mine.length, ok: mine.filter((r) => r.verdict === "acceptable").length, configs: [...configs.entries()].sort((a, b) => b[1].ok / b[1].n - a[1].ok / a[1].n),
      reasons: [...reasons.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4), notes: mine.filter((r) => r.note).map((r) => ({ note: r.note!, verdict: r.verdict!, photo: nice(r.original_name) })) };
  }).filter((x) => x.n);

  const groups = new Map<string, Row[]>();
  for (const r of shown) { const k = byVehicle ? nice(r.original_name) : r.params.collectionName; groups.set(k, [...(groups.get(k) ?? []), r]); }

  const Card = ({ r }: { r: Row }) => {
    const pres = r.checks.preservation;
    const warn = (r.checks.flags ?? []).filter((f) => f.severity !== "info");
    const anchor = `t-${r.params.testId}`;
    return (
      <div className="ds-panel" id={anchor} style={{ marginBottom: 16 }}>
        <div className="ds-panel-head" style={{ flexWrap: "wrap", gap: 8 }}>
          <div><strong>{byVehicle ? r.params.collectionName : nice(r.original_name)}</strong>
            <span className="muted small"> · {vname(r.params.collection, r.params.variant)} · wording {r.params.wording}{r.params.weather ? ` · ${r.params.weather}` : ""} · stage {r.params.stage}</span></div>
          <div className="row" style={{ gap: 6 }}>
            {r.params.expect === "avoid" && <span className="badge warn">Deliberate mismatch</span>}
            {r.checks.autoVerdict === "auto_rejected" && <span className="badge bad">Automatically rejected</span>}
            <span className="badge">{r.params.billing === "paid" ? `Paid test · ${r.params.credits ?? "?"} credit${r.params.credits === 1 ? "" : "s"} · not deliverable` : r.params.billing === "reused" ? "Reused render · 0 credits" : "Sandbox test · watermarked"}</span>
            {r.verdict && <span className={`badge ${r.verdict === "acceptable" ? "ok" : r.verdict === "unacceptable" ? "bad" : "warn"}`}>{r.verdict === "acceptable" ? "You approved the look" : r.verdict === "unacceptable" ? "You rejected it" : "Needs correction"}</span>}
          </div>
        </div>
        <div className="sw" style={{ gridTemplateColumns: "minmax(0, 1fr) 340px", gap: 16, padding: 16 }}>
          <div>
            <View original={img(r.original_path, 1600)} edited={img(r.path, 1600)} aligned={true} frame={{ ox: 0, oy: 0, W: r.width, H: r.height }} ow={r.width} oh={r.height} />
            <p className="small" style={{ margin: "8px 0 0" }}>
              <a href={`/api/files/${r.path.replace(/result\.jpg$/, "result.png")}`} target="_blank" rel="noreferrer">Edited at full resolution</a>{" · "}
              <a href={`/api/files/${r.original_path}`} target="_blank" rel="noreferrer">Original at full resolution</a>
            </p>
            {(() => {
              const qc = r.checks.qc, a = analysis.get(r.photo_id), comp = a?.compatibility?.recommendation;
              const avoid = comp?.avoid.find((x) => x.collection === r.params.collection && x.variant === r.params.variant);
              return <div className="small" style={{ marginTop: 8, display: "grid", gap: 4 }}>
                {r.params.reusedFrom && <p className="muted" style={{ margin: 0 }}>Same photo, prompt and seed as {r.params.reusedFrom}: reused, no new call or credit.</p>}
                {qc ? (qc.autoRejected
                  ? <p className="ds-note bad" style={{ margin: 0 }}>Automatically rejected: {qc.reasons.join("; ")}.</p>
                  : <p className="muted" style={{ margin: 0 }}>Automatic checks found no other vehicles, people or kept objects (they can miss small, distant or reflected ones). Your visual judgement decides.</p>)
                  : r.checks.qcError ? <p className="ds-note bad" style={{ margin: 0 }}>Automatic checks could not run: {r.checks.qcError}</p> : <p className="muted" style={{ margin: 0 }}>Automatic checks not run yet.</p>}
                {comp?.best && <p style={{ margin: 0 }}>Recommended for this original: <b>{comp.best.collectionName} – {comp.best.variantName}{comp.best.weather ? ` (${comp.best.weather})` : ""}</b>{comp.needsPerson ? " (uncertain: your choice)" : ""}.{avoid ? <span className="ds-note bad" style={{ display: "block", marginTop: 4 }}>This environment is a poor match: {avoid.against.join("; ")}.</span> : null}</p>}
              </div>;
            })()}
            <details className="small" style={{ marginTop: 8 }}><summary>Settings and technical indicators</summary>
              <p className="muted" style={{ margin: "6px 0" }}>{r.params.purpose}</p>
              <p style={{ margin: "6px 0" }}><b>Prompt (revision {r.params.promptRevision ?? 1}):</b> {r.params.prompt}</p>
              {(() => { const c = cond.get(r.photo_id); return <p style={{ margin: "6px 0" }}><b>Original's conditions (local estimate):</b> {c ? `${c.place} (${Math.round(c.place_confidence * 100)}%)${c.place === "outdoor" ? ` · light: ${c.light}${c.details.light?.reason ? ` — ${c.details.light.reason}` : ""}` : ""}` : "not measured yet"}</p>; })()}
              <p style={{ margin: "6px 0" }}><b>Processing time:</b> {(r.params.ms / 1000).toFixed(1)} s ({r.params.billing === "paid" ? "Photoroom, paid" : "Photoroom sandbox"})</p>
              <p style={{ margin: "6px 0" }}><b>Vehicle pixels vs original:</b> {pres ? `${(pres.changedShare * 100).toFixed(2)}% changed, mean difference ${pres.meanDiff.toFixed(1)} of 255 (outline: ${pres.outline})` : "not measured (no local vehicle outline yet)"}</p>
              {warn.map((f) => <p key={f.code} className="ds-note bad" style={{ margin: "6px 0" }}>{f.label}</p>)}
              <p className="muted" style={{ margin: "6px 0" }}>Indicators help you look; they never decide that a photo is acceptable.</p>
            </details>
          </div>
          <form action={reviewTest} className="sw-box" style={{ alignSelf: "start" }}>
            <input type="hidden" name="version" value={r.id} /><input type="hidden" name="back" value={back} /><input type="hidden" name="anchor" value={anchor} />
            <input type="hidden" name="opened_at" value={Date.now()} />
            <h3 style={{ marginTop: 0 }}>Your review</h3>
            <div className="ds-seg" style={{ display: "grid", gap: 6, marginBottom: 10 }}>
              {[["acceptable", "Approve the look"], ["needs_correction", "Needs correction"], ["unacceptable", "Reject"]].map(([v, l]) =>
                <label key={v} className="small" style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="radio" name="verdict" value={v} defaultChecked={r.verdict === v} required /> {l}</label>)}
            </div>
            <p className="small muted" style={{ margin: "0 0 6px" }}>What is wrong (tick all that apply)</p>
            <div style={{ display: "grid", gap: 4 }}>
              {CRITERIA.map(([code, label]) => <label key={code} className="small" style={{ display: "flex", gap: 6, alignItems: "flex-start" }}>
                <input type="checkbox" name="flaw" value={code} defaultChecked={(r.flaws ?? []).includes(code)} /> <span>{label}<span className="muted"> — {flawName[code]}</span></span></label>)}
            </div>
            <textarea name="note" rows={3} defaultValue={r.note ?? ""} placeholder="Specific feedback or a preference (for example: floor too glossy, prefer warmer light)" style={{ width: "100%", marginTop: 10 }} />
            <button className="primary" style={{ marginTop: 8, width: "100%" }}>Save review</button>
            <p className="small muted" style={{ margin: "8px 0 0" }}>Approval records your judgement of visual quality for this test. It is never a delivery approval.</p>
          </form>
        </div>
      </div>);
  };

  return (
    <>
      <div className="ds-head"><div><h1>Collection tests</h1>
        <p className="sub">Free sandbox renders of the six signature collections, organised by {byVehicle ? "vehicle" : "collection"}. Nothing here is deliverable or approved automatically.</p></div></div>
      <details className="ds-panel" style={{ marginBottom: 16 }}>
        <summary className="ds-panel-head"><strong>Commercial readiness</strong> <span className="muted small">— {rm.reviewed} of {rm.renders} test renders reviewed by you{rm.reviewed < 30 ? " (too few for firm conclusions)" : ""}</span></summary>
        <div className="small" style={{ padding: 16, display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: 10 }}>
          <div>Acceptance rate: <b>{rm.acceptanceRate == null ? "—" : `${Math.round(rm.acceptanceRate * 100)}%`}</b> ({rm.accepted} approved)</div>
          <div>Automatic rejections confirmed by you: <b>{rm.rejectionAccuracy == null ? "—" : `${rm.correctRejections} of ${rm.autoRejected}`}</b></div>
          <div>False rejections: <b>{rm.falseRejections}</b></div>
          <div>Missed defects (you rejected for an object the checks should find): <b>{rm.missedDefects}</b></div>
          <div>Rejected by you after passing the checks: <b>{rm.rejectedByYouAfterPassing}</b></div>
          <div>Regeneration rate: <b>{rm.regenerationRate == null ? "—" : `${Math.round(rm.regenerationRate * 100)}%`}</b> of photo/collection pairs rendered more than once</div>
          <div>Paid credits used: <b>{rm.paidCredits}</b> (${rm.paidUsd.toFixed(2)})</div>
          <div>Cost per approved photo: <b>{rm.costPerAccepted == null ? "—" : `$${rm.costPerAccepted.toFixed(2)}`}</b></div>
          <div>Median review time: <b>{rm.medianReviewSeconds == null ? "—" : `${rm.medianReviewSeconds} s`}</b></div>
        </div>
      </details>
      {scenes.length > 0 && <details className="ds-panel" style={{ marginBottom: 16 }} open>
        <summary className="ds-panel-head"><strong>AutoScene</strong> <span className="muted small">— one environment per vehicle gallery</span></summary>
        <div className="small" style={{ padding: 16, display: "grid", gap: 8 }}>{scenes.map((sc) => (
          <div key={sc.id}><b>{sc.vehicle}</b>: {sc.status === "flagged" ? <span className="ds-note bad" style={{ display: "inline" }}>flagged — {sc.analysis.choice?.flagged.join("; ")}</span>
            : <>{COLLECTIONS.find((c) => c.key === sc.collection)?.name} – {vname(sc.collection as CollectionKey, sc.variant)}{sc.weather ? ` (${sc.weather})` : ""} <span className="muted">(lowest match across the gallery: {sc.analysis.choice?.minScore})</span></>}
            {(sc.analysis.choice?.excluded.length ?? 0) > 0 && <span className="muted"> · left out: {sc.analysis.choice!.excluded.map((e) => `${nice(photoName.get(e.photoId) ?? e.photoId)} (${e.why})`).join("; ")}</span>}
          </div>))}</div>
      </details>}
      {auth && <p className="small muted" style={{ margin: "0 0 12px" }}>Paid test credits: {Number(auth.used).toFixed(1)} of {auth.max} authorized used (from your existing Plus subscription; within the monthly limit).</p>}
      {sp.err ? <div className="ds-note bad">{sp.err}</div> : sp.msg ? <div className="ds-note ok">{sp.msg}</div> : null}
      <div className="ds-kpis three" style={{ marginBottom: 16 }}>
        {stages.map((s) => <div key={s.s} className="ds-kpi"><span className="ds-kpi-label">Stage {s.s}</span>
          <strong className="ds-kpi-value">{s.done} / {s.planned}</strong>
          <span className="ds-kpi-note">{s.reviewed} reviewed{s.waiting ? ` · ${s.waiting} waiting` : ""}{s.failed ? ` · ${s.failed} failed` : ""}</span></div>)}
      </div>
      <div className="row" style={{ gap: 12, flexWrap: "wrap", marginBottom: 12 }}>
        <div className="ds-seg">{[0, 1, 2, 3].map((s) => <Link key={s} href={q({ stage: s ? String(s) : undefined })} className={stage === s ? "on" : ""}>{s ? `Stage ${s}` : "All stages"}</Link>)}</div>
        <div className="ds-seg"><Link href={q({ collection: undefined })} className={!coll ? "on" : ""}>All collections</Link>
          {COLLECTIONS.map((c) => <Link key={c.key} href={q({ collection: c.key })} className={coll === c.key ? "on" : ""}>{c.name}</Link>)}</div>
        <div className="ds-seg"><Link href={q({ view: undefined })} className={!byVehicle ? "on" : ""}>By collection</Link><Link href={q({ view: "vehicle" })} className={byVehicle ? "on" : ""}>By vehicle</Link></div>
      </div>
      {learn.length > 0 && <details className="ds-panel" style={{ marginBottom: 16 }} open>
        <summary className="ds-panel-head"><strong>AutoLearn: what you approved and why you rejected</strong></summary>
        <div style={{ padding: 16, display: "grid", gap: 14 }}>{learn.map((x) => (
          <div key={x.c.key}><b>{x.c.name}</b> <span className="muted small">— {x.ok} of {x.n} approved</span>
            <ul className="small" style={{ margin: "4px 0" }}>{x.configs.map(([k, v]) => <li key={k}>{k}: {v.ok} approved, {v.fix} to correct, {v.bad} rejected</li>)}</ul>
            {x.reasons.length > 0 && <p className="small" style={{ margin: "4px 0" }}>Most common reasons: {x.reasons.map(([f, n]) => `${flawName[f] ?? f} (${n})`).join(" · ")}</p>}
            {x.notes.slice(0, 5).map((n, i) => <p key={i} className="small muted" style={{ margin: "2px 0" }}>“{n.note}” — {n.photo}</p>)}
          </div>))}</div>
      </details>}
      {!shown.length && <div className="ds-panel" style={{ padding: 16 }}><p className="muted" style={{ margin: 0 }}>No results yet for this selection. Renders appear here as soon as the free sandbox returns them.</p></div>}
      {[...groups.entries()].map(([g, list]) => (
        <section key={g} style={{ marginBottom: 24 }}>
          <h2 style={{ fontSize: 18, margin: "8px 0 12px" }}>{g} <span className="muted small">({list.length})</span></h2>
          {!byVehicle && (() => {
            // gallery consistency: per stage, same collection and variation, different photos of one vehicle
            const sets = new Map<string, Row[]>();
            for (const r of list) { const k = `${r.params.stage}|${r.params.variant}|${(photoName.get(r.photo_id) ?? "").replace(/\s*\(\d+\)\.\w+$/, "")}`; sets.set(k, [...(sets.get(k) ?? []), r]); }
            return [...sets.entries()].filter(([, v]) => new Set(v.map((x) => x.photo_id)).size >= 3).map(([k, v]) => {
              const c = galleryConsistency(v.filter((x) => x.checks.qc?.stats).map((x) => ({ id: x.params.testId, ...(x.checks.qc!.stats as object) })));
              return <div key={k} className={`ds-note ${c.consistent ? "ok" : "bad"}`} style={{ marginBottom: 12 }}>
                Gallery consistency ({v.length} photos, one environment): {c.consistent ? "floor and wall colours agree across the gallery" : c.rows.filter((x: { flags: string[] }) => x.flags.length).map((x: { id: string; flags: string[] }) => `${x.id}: ${x.flags.join(", ")}`).join("; ")}.
                <span className="muted"> Colour indicator only; architecture and materials are judged by you.</span></div>;
            });
          })()}
          {byVehicle && list.length > 1 && <div className="sw-bulk" style={{ marginBottom: 12, gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))" }}>
            {list.map((r) => <a key={r.id} href={`#t-${r.params.testId}`} className="small" style={{ display: "block" }}>
              <img loading="lazy" decoding="async" src={img(r.path, 360)} alt="" style={{ width: "100%", borderRadius: 6 }} />{r.params.collectionName}</a>)}</div>}
          {list.map((r) => <Card key={r.id} r={r} />)}
        </section>))}
      <section id="stopped" style={{ marginTop: 24 }}>
        <h2 style={{ fontSize: 18 }}>Stopped before rendering</h2>
        {(() => { const stopped = [...analysis.entries()].filter(([, a]) => a.suitability && a.suitability.decision.verdict !== "ok");
          return stopped.length ? <div className="ds-panel" style={{ padding: 16, display: "grid", gap: 10 }}>{stopped.map(([pid, a]) => (
            <div key={pid} className="small"><b>{nice(photoName.get(pid) ?? pid)}</b>: {a.suitability!.decision.verdict === "block" ? "unsuitable" : "needs your check"} — {[...a.suitability!.decision.reasons, ...a.suitability!.decision.review].join("; ")}.
              {a.suitability!.decision.verdict === "review" && (a.suitOverride ? <span className="muted"> Allowed by you.</span> :
                <form action={allowPhoto} style={{ display: "inline", marginLeft: 8 }}><input type="hidden" name="photo" value={pid} /><input type="hidden" name="back" value={back} /><button className="small">Allow after my check</button></form>)}
            </div>))}</div> : <p className="muted small">No test photo has been stopped yet (or the originals have not been analysed).</p>; })()}
      </section>
      <section id="failures" style={{ marginTop: 24 }}>
        <h2 style={{ fontSize: 18 }}>Failure log <span className="muted small">(AutoQuality: automatic findings, your reviews and written reviews)</span></h2>
        {failures.length ? <div className="ds-panel" style={{ padding: 0, overflowX: "auto" }}><table className="list small"><thead><tr><th>When</th><th>Found by</th><th>Test</th><th>Photo</th><th>Failure</th><th>Cause</th><th>Settings</th><th>Corrective action</th></tr></thead><tbody>
          {failures.map((f) => <tr key={f.id}><td>{new Date(f.created_at).toLocaleString()}</td><td>{f.source === "auto" ? "automatic check" : f.source === "owner" ? "you" : "written review"}</td><td>{f.test_id}</td><td>{f.original_name ? nice(f.original_name) : ""}</td>
            <td>{flawName[f.code] ?? f.code}</td><td>{f.cause}</td><td>{f.settings.collection ? `${f.settings.collection}/${f.settings.variant} ${f.settings.wording ?? ""} r${f.settings.promptRevision ?? 1}` : ""}</td><td>{f.corrective_action}</td></tr>)}
        </tbody></table></div> : <p className="muted small">No failures recorded yet.</p>}
      </section>
      <section id="rules" style={{ marginTop: 24 }}>
        <h2 style={{ fontSize: 18 }}>Learned rules <span className="muted small">(AutoLearn: each can be undone; only tested rules are enabled, and only for tests)</span></h2>
        <div style={{ display: "grid", gap: 10 }}>{rules.map((u) => (
          <div key={u.id} className="ds-panel" style={{ padding: 14 }}>
            <div className="row" style={{ justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
              <b>{u.title}</b>
              <span className={`badge ${u.status === "enabled" ? "ok" : u.status === "disabled" ? "bad" : "warn"}`}>{u.status}</span>
            </div>
            <p className="small" style={{ margin: "6px 0" }}>{u.description}</p>
            <p className="small muted" style={{ margin: "6px 0" }}>Evidence: {Object.entries(u.evidence).map(([k, v]) => `${k.replace(/_/g, " ")}: ${v}`).join(" · ")}</p>
            <form action={setRule} className="row" style={{ gap: 6 }}>
              <input type="hidden" name="rule" value={u.id} /><input type="hidden" name="back" value={back} />
              <input name="reason" placeholder="Reason (kept in the history)" className="small" style={{ flex: 1, minWidth: 160 }} />
              {u.status !== "disabled" && <button name="status" value="disabled" className="small">Disable (undo)</button>}
              {u.status !== "enabled" && <button name="status" value="enabled" className="small">Enable</button>}
            </form>
            <details className="small muted"><summary>History</summary>{u.history.map((h, i) => <div key={i}>{new Date(h.at).toLocaleString()}: {h.status} by {h.by}{h.reason ? ` — ${h.reason}` : ""}</div>)}</details>
          </div>))}</div>
      </section>
    </>
  );
}
