import Link from "next/link";
import { db } from "@/lib/db";
import { stats } from "@/lib/jobs/queue";
import { isSet, photoroomIsSandbox } from "@/lib/env";
import { freeCallsToday } from "@/lib/spend";
import { importDealerLotLibrary, importTestPhotos, prepareBatch, prepareLiveTrialBatch, prepareProductionBatch, prepareSandboxTestBatch, prepareShadowStyleBatch, rescreenAll, setShadowStyle } from "./actions";
import { ENVIRONMENTS } from "@/lib/providers/photoroom";
import { SHADOW_STYLES } from "@/lib/providers/photoroom";
import { SIMPLE_BACKGROUNDS } from "@/lib/jobs/photo-handlers";
import { SelectAll } from "./select-all";
import { SCREEN_TEXT, type Screening } from "@/lib/photo/screening";
import { Badge, Card, Empty, Page } from "../ui";
import { isV2 } from "@/lib/ui-mode";

const JOB_NAMES: Record<string, string> = { "photo.scene_render": "Free preview render", "photo.scene_render_paid": "Full-resolution render", "photo.scene_qc": "Quality checks",
  "scene.analyse": "Gallery analysis", "scene.run_gallery": "Gallery start", "scene.finish_gallery": "Gallery: remaining angles", "scene.check_gallery": "Gallery consistency check",
  "photo.production": "Full-resolution processing", "photo.screen": "Free photo check", "photo.segment": "Vehicle outline", "photo.triage": "Photo sorting" };

const BASIS: Record<string, string> = {
  own_photos: "My own photos", test_image: "Licensed test photo", dealer_written_permission: "Dealer gave written permission",
  dealer_provided_folder: "Dealer provided the files",
};

export default async function Studio({ searchParams }: { searchParams: Promise<{ tag?: string; check?: string; cat?: string; tools?: string; msg?: string; err?: string }> }) {
  const sp = await searchParams;
  if (!sp.tools && (await isV2())) return <Jobs msg={sp.msg} err={sp.err} />;
  (await import("@/lib/secrets-store")).reloadEnvValue("PHOTOROOM_API_KEY");
  (await import("@/lib/secrets-store")).reloadEnvValue("PHOTOROOM_LIVE_TRIAL_KEY");
  const d = await db();
  const [photos, batches, jobs, used, versions] = await Promise.all([
    d.query<{ id: string; original_name: string; original_path: string; tags: string[]; status: string; authorization_basis: string;
      masked: boolean; versions: number; deliverable: number; approved: number; screening: Screening | null; category: string | null }>(
      `SELECT p.id, p.original_name, p.original_path, p.tags, p.status, p.authorization_basis, p.screening, p.category,
         EXISTS (SELECT 1 FROM masks m WHERE m.photo_id = p.id) masked,
         (SELECT count(*)::int FROM photo_versions v WHERE v.photo_id = p.id) versions,
         (SELECT count(*)::int FROM photo_versions v WHERE v.photo_id = p.id AND NOT v.sandbox) deliverable,
         (SELECT count(*)::int FROM version_reviews r JOIN photo_versions v ON v.id = r.version_id WHERE v.photo_id = p.id AND r.verdict = 'acceptable' AND NOT v.sandbox) approved
       FROM photos p ORDER BY p.created_at DESC LIMIT 300`),
    d.query<{ id: string; status: string; photo_ids: string[]; calls_planned: number; created_at: string }>(
      "SELECT id, status, photo_ids, calls_planned, created_at FROM photo_batches ORDER BY created_at DESC LIMIT 8"),
    stats(d), freeCallsToday(d, "photoroom"),
    d.query<{ n: number }>("SELECT count(*)::int n FROM photo_versions"),
  ]);
  const prReady = isSet("PHOTOROOM_API_KEY") && photoroomIsSandbox();
  const liveReady = isSet("PHOTOROOM_LIVE_TRIAL_KEY");
  const styleRow = await d.query<{ value: string }>("SELECT value FROM app_settings WHERE key = 'shadow_style'");
  const style = typeof styleRow[0]?.value === "string" ? styleRow[0].value : "auto";
  const count = (v: string) => photos.filter((p) => (p.screening?.verdict ?? "unchecked") === v).length;
  // organise the library: filter by tag (vehicle type, colour, angle, resolution, source) and by photo-check result
  const tagCounts = new Map<string, number>();
  for (const p of photos) for (const t of p.tags) tagCounts.set(t, (tagCounts.get(t) ?? 0) + 1);
  const GROUPS: [string, string[]][] = [
    ["Source", ["dealer lot"]], ["Type", ["sedan", "suv", "SUV", "pickup", "truck", "coupe", "wagon", "luxury"]],
    ["Colour", ["black", "dark", "white", "silver", "grey", "red", "blue", "green"]],
    ["Angle", ["front left", "front right", "rear left", "rear right", "multi-angle set"]],
    ["Resolution", ["5000px+", "3000-4999px", "under 3000px"]]];
  const catOf = (p: { category: string | null; screening: Screening | null }) => p.category
    ?? (p.screening ? ({ retake: "unsuitable", review: "challenging", suitable: "standard" } as const)[p.screening.verdict] : "unsorted");
  const catCount = (c: string) => photos.filter((p) => catOf(p) === c).length;
  const shown = photos.filter((p) => (!sp.tag || p.tags.includes(sp.tag)) && (!sp.check || (p.screening?.verdict ?? "unchecked") === sp.check)
    && (!sp.cat || catOf(p) === sp.cat));
  const link = (q: { tag?: string; check?: string; cat?: string }) => {
    const u = new URLSearchParams(); const t = "tag" in q ? q.tag : sp.tag, c = "check" in q ? q.check : sp.check, k = "cat" in q ? q.cat : sp.cat;
    if (t) u.set("tag", t); if (c) u.set("check", c); if (k) u.set("cat", k);
    return `/studio${u.size ? `?${u}` : ""}`;
  };
  const v2 = await isV2();
  const live = v2 ? await d.query<{ kind: string; status: string; n: number; next: string | null; err: string | null }>(
    `SELECT kind, status, count(*)::int n, min(run_after)::text next, max(last_error) err FROM jobs WHERE status IN ('queued', 'running') AND (kind LIKE 'photo.%' OR kind LIKE 'scene.%') GROUP BY 1, 2 ORDER BY status DESC, 1`) : [];
  return (
    <Page title={v2 ? "Photo library and batches" : "Studio"} sub={v2 ? "Technical view: the photo library, free photo checks and Photoroom batches. Everyday work is under Studio → Jobs." : "Add vehicle photos, check them for free, then review the finished studio photos before anything goes to a customer."}>
      {v2 && <section className="ds-panel">
        <div className="ds-panel-head"><h2>Running and waiting</h2><Link href="/studio/review">Review photographs</Link></div>
        {live.length ? <table className="ds-table"><thead><tr><th>Work</th><th>Status</th><th>Photos or steps</th><th>Note</th></tr></thead><tbody>{live.map((j) => (
          <tr key={j.kind + j.status}><td>{JOB_NAMES[j.kind] ?? j.kind}</td><td><span className={`ds-pill ${j.status === "running" ? "info" : ""}`}>{j.status === "running" ? "running" : j.next && new Date(j.next).getTime() > Date.now() + 60_000 ? `waiting until ${new Date(j.next).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : "waiting"}</span></td>
            <td>{j.n}</td><td className="small muted">{j.err && /limit|quota|100/i.test(j.err) ? "free daily preview allowance reached; continues automatically" : j.err && /waiting for/.test(j.err) ? "waiting for the previous step" : ""}</td></tr>))}</tbody></table>
          : <ul className="ds-rows"><li className="ds-empty">Nothing is running. <Link href="/studio/new">Create a job</Link></li></ul>}
      </section>}
      {v2 && <section className="ds-panel">
        <div className="ds-panel-head"><h2>Batches</h2><span className="small muted">nothing is sent until you approve a batch</span></div>
        <ul className="ds-rows">{batches.length ? batches.map((b) => (
          <li key={b.id}><Link className="ds-row-main" href={`/studio/batches/${b.id}`}><b>{b.photo_ids.length} photo{b.photo_ids.length === 1 ? "" : "s"}</b><span className="ds-row-sub">{b.calls_planned} call{b.calls_planned === 1 ? "" : "s"} planned · {new Date(b.created_at).toLocaleDateString()}</span></Link>
            <span className={`ds-pill ${b.status === "awaiting_approval" ? "warn" : b.status === "done" ? "ok" : ""}`}>{b.status === "awaiting_approval" ? "waiting for your approval" : b.status.replace(/_/g, " ")}</span></li>))
          : <li className="ds-empty">No batches yet.</li>}</ul>
      </section>}
      <>
      {batches.some((b) => b.status === "awaiting_approval") && (
        <div style={{ marginBottom: 12 }}><Card title="Waiting for your approval">
          <ul className="plain">{batches.filter((b) => b.status === "awaiting_approval").map((b) => (
            <li key={b.id}><Link href={`/studio/batches/${b.id}`}>{b.photo_ids.length} photo(s), {b.calls_planned} call(s) — review and approve</Link></li>))}</ul>
          <p className="small muted">Nothing is sent until you approve each batch on its page.</p>
        </Card></div>)}
      <div className="grid">
        <Card title="1. Add photos">
          <form action="/api/studio/upload" method="post" encType="multipart/form-data">
            <input type="file" name="files" accept="image/jpeg,image/png,image/webp,image/heic" multiple required />
            <div className="row" style={{ marginTop: 8 }}>
              <select name="basis" required defaultValue="">
                <option value="" disabled>How are they authorized?</option>
                {Object.entries(BASIS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
              <input type="text" name="tags" placeholder="tags, e.g. truck, dark" style={{ width: 170 }} />
            </div>
            <button className="primary" style={{ marginTop: 8 }}>Upload</button>
          </form>
        </Card>
        <Card title="2. Free photo check">
          <p className="small">Select photos below and choose <b>Check selected photos</b>. Each photo gets a free outline (Photoroom sandbox, after your
            approval) and is checked here for problems that editing cannot fix honestly: cut-off vehicles, a second vehicle, something in front of it,
            too little resolution. Photos marked <b>Retake</b> are never sent for paid processing.</p>
          <p className="small"><Badge tone="ok">{count("suitable")} suitable</Badge> <Badge tone="warn">{count("review")} to check</Badge> <Badge tone="bad">{count("retake")} retake</Badge> <Badge>{count("unchecked")} not checked yet</Badge></p>
        </Card>
        <Card title="3. Review results">
          <p className="small">Open a photo to compare the original with the studio result and approve it. Nothing is delivered to a customer without your approval.</p>
          <p className="small muted">{jobs.running + jobs.queued > 0 ? `Working: ${jobs.running + jobs.queued} step(s) in progress.` : "Nothing in progress."}</p>
        </Card>
      </div>

      <div style={{ marginTop: 16 }}>
        <Card title={`Photos (${shown.length}${shown.length !== photos.length ? ` of ${photos.length}` : ""})`}>
          <div className="small" style={{ marginBottom: 10 }}>
            {GROUPS.map(([g, tags]) => {
              const present = tags.filter((t) => tagCounts.has(t));
              return present.length ? <div key={g}><b>{g}:</b> {present.map((t) => <Link key={t} href={link({ tag: sp.tag === t ? undefined : t })} style={{ marginRight: 8, fontWeight: sp.tag === t ? 700 : 400 }}>{t} ({tagCounts.get(t)})</Link>)}</div> : null;
            })}
            <div><b>Category:</b> {(["standard", "challenging", "unsuitable", "unsorted"] as const).map((c) => (
              <Link key={c} href={link({ cat: sp.cat === c ? undefined : c })} style={{ marginRight: 8, fontWeight: sp.cat === c ? 700 : 400 }}>{c === "unsuitable" ? "unsuitable original" : c} ({catCount(c)})</Link>))}</div>
            <div><b>Photo check:</b> {(["suitable", "review", "retake", "unchecked"] as const).map((c) => (
              <Link key={c} href={link({ check: sp.check === c ? undefined : c })} style={{ marginRight: 8, fontWeight: sp.check === c ? 700 : 400 }}>
                {c === "unchecked" ? "not checked" : c === "review" ? "to check" : c} ({count(c)})</Link>))}
              {(sp.tag || sp.check || sp.cat) && <Link href="/studio">show all</Link>}</div>
          </div>
          {photos.length ? (
            <form action={prepareBatch}>
              <div className="thumbs">
                {shown.map((p) => (
                  <label key={p.id} className="thumb">
                    <input type="checkbox" name="photo" value={p.id} disabled={!prReady && !liveReady} />
                    <Link href={`/studio/photos/${p.id}`}><img src={`/api/files/${p.original_path}?w=320`} alt={p.original_name} loading="lazy" /></Link>
                    <div className="small"><StatusChip p={p} /></div>
                    <div className="small muted">{p.tags.slice(0, 3).join(" · ")}</div>
                  </label>))}
              </div>
              <div className="row" style={{ marginTop: 12 }}>
                <SelectAll />
                <button className="primary" disabled={!prReady}>Check selected photos (free)…</button>
                {!prReady && <span className="small muted">Needs the Photoroom sandbox key in Settings.</span>}
              </div>
              <p className="small muted">The next page shows exactly what would be sent. Nothing leaves this computer until you approve it there.</p>
              <div className="row" style={{ marginTop: 8 }}>
                <input type="hidden" name="purpose" value="portfolio_test" />
                <select name="background" defaultValue="light_gray">{Object.entries(SIMPLE_BACKGROUNDS).map(([k, b]) => <option key={k} value={k}>{b.name}</option>)}</select>
                <button formAction={prepareProductionBatch}>Prepare PAID production test (at most 30 calls)…</button>
                <span className="small muted">Exteriors get one paid call each; interiors are kept unchanged. Nothing is sent until you approve.</span>
              </div>

              <details style={{ marginTop: 16 }}>
                <summary className="small"><b>Testing tools</b> (technical: comparisons, live trial, shadow styles)</summary>
                <div style={{ marginTop: 10 }}>
                  <label className="row small"><input type="checkbox" name="ai_shadow" /> With the check, also try Photoroom&apos;s older AI soft shadow on our gray studio (1 extra free call per photo)</label>
                  <div style={{ marginTop: 8 }}>
                    <label className="row small"><input type="checkbox" name="full_test" /> Full pipeline test (same request as live processing, watermarked)</label>
                    <div className="small">Photoroom AI environments: {Object.entries(ENVIRONMENTS).map(([k, e]) => (
                      <label key={k} style={{ marginRight: 10, whiteSpace: "nowrap" }}><input type="checkbox" name="environment" value={k} /> {e.label}</label>))}</div>
                    <button formAction={prepareSandboxTestBatch} disabled={!prReady} style={{ marginTop: 6 }}>Prepare free sandbox test of the selected photos…</button>
                  </div>
                  <div className="row" style={{ marginTop: 8 }}>
                    <button formAction={prepareShadowStyleBatch} disabled={!prReady}>Compare Photoroom shadow styles on selected photos (free, {Object.keys(SHADOW_STYLES).length} per photo)…</button>
                  </div>
                  <div className="row" style={{ marginTop: 8 }}>
                    <select name="live_test" defaultValue="padded" disabled={!liveReady}>
                      <option value="compare">Comparison: cutout + native (2 free images per photo)</option>
                      <option value="padded">Padded shadow test (1 free image per photo, up to 4 photos)</option>
                    </select>
                    <button formAction={prepareLiveTrialBatch} disabled={!liveReady}
                      title="At most 4 free images; nothing is sent until you approve on the next page">Prepare LIVE free-trial test…</button>
                    <span className="small muted">Only photos that passed the free photo check can be used.</span>
                  </div>
                </div>
              </details>
            </form>
          ) : <Empty>No photos yet. Upload your own, or add a test library below.</Empty>}
        </Card>
      </div>

      <details style={{ marginTop: 16 }}>
        <summary className="small"><b>Settings and test libraries</b> (technical)</summary>
        <div className="grid" style={{ marginTop: 10 }}>
          <Card title="Shadow style for live processing">
            <form action={setShadowStyle} className="row">
              <select name="style" defaultValue={style}>{Object.entries(SHADOW_STYLES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select>
              <button>Save</button>
            </form>
            <p className="small muted">Photoroom&apos;s documented shadow settings (softness, strength, length, direction). Used by batches prepared after saving; shown on each approval page.</p>
          </Card>
          <Card title="Test libraries">
            <form action={importTestPhotos}><button>Copy the 35 challenge test photos from AutoStudio</button></form>
            <p className="small muted">Read-only copy from the original AutoStudio, fingerprint-checked.</p>
            <form action={importDealerLotLibrary} style={{ marginTop: 8 }}><button>Download the 41-photo dealer-lot library (Wikimedia Commons)</button></form>
            <p className="small muted">Openly licensed (CC BY / CC BY-SA 4.0) photos of sedans, SUVs, pickups and luxury cars on lots, about 180 MB from upload.wikimedia.org.
              Each file is checked against its published fingerprint; credits are kept with each photo. Nothing is sent anywhere.</p>
          </Card>
          <Card title="Processing">
            <p className="small">{jobs.running} running · {jobs.queued} waiting · {jobs.failed} failed · <b>{versions[0].n}</b> results made</p>
            <p className="small">Free sandbox calls used today: <b>{used}</b> of 100{prReady ? "" : " (no sandbox key)"}.</p>
            <form action={rescreenAll}><button>Re-run the free photo check on all photos ($0)</button></form>
            <p className="small"><Link href="/studio/simple"><b>Simple Production Mode →</b></Link> · <Link href="/studio/report">Test report →</Link> · <Link href="/studio/profiles">Photography versions (AutoLearn) →</Link> · <Link href="/studio/galleries">Complete vehicle sets →</Link> · <Link href="/studio/classify">Photo-type recognition lab →</Link></p>
          </Card>
        </div>
        {batches.length > 0 && (
          <div style={{ marginTop: 16 }}>
            <Card title="Photoroom batches">
              <ul className="plain">{batches.map((b) => (
                <li key={b.id} className="spread"><Link href={`/studio/batches/${b.id}`}>{b.photo_ids.length} photo(s), {b.calls_planned} call(s)</Link>
                  <span className="small muted">{new Date(b.created_at).toLocaleString()} <Badge tone={b.status === "approved" ? "ok" : b.status === "declined" ? "bad" : "warn"}>{b.status.replace(/_/g, " ")}</Badge></span></li>))}</ul>
            </Card>
          </div>)}
      </details>
      </>
    </Page>
  );
}

function StatusChip({ p }: { p: { screening: Screening | null; deliverable: number; approved: number; status: string } }) {
  if (p.approved > 0) return <Badge tone="ok">Approved</Badge>;
  if (p.screening?.verdict === "retake") {
    const c = p.screening.issues.find((i) => i.severity === "retake")?.code ?? "";
    const short = c.startsWith("cut_off") ? "vehicle cut off" : c === "multiple_vehicles" ? "more than one vehicle" : c === "object_in_front" ? "something in front"
      : c === "low_resolution" ? "too small" : c === "no_vehicle" ? "no vehicle found" : "see details";
    return <Badge tone="bad">{SCREEN_TEXT.retake}: {short}</Badge>;
  }
  if (p.deliverable > 0) return <Badge tone="warn">Result ready for your review</Badge>;
  if (p.screening) return <Badge tone={p.screening.verdict === "suitable" ? "ok" : "warn"}>{SCREEN_TEXT[p.screening.verdict]}</Badge>;
  return <Badge>{p.status === "queued" || p.status === "processing" ? "Checking…" : "Not checked yet"}</Badge>;
}

type JobRow = { id: string; vehicle: string; status: string; updated: string; prev: number; paid: number; reviewed: number; photos: number;
  client_id: string | null; dealership_id: string | null; name: string | null; demo: boolean | null; test: boolean | null; tag: string | null };

/** Studio → Jobs: every vehicle in progress, with the one thing it needs from you next. */
async function Jobs({ msg, err }: { msg?: string; err?: string }) {
  const d = await db();
  const rows = await d.query<JobRow>(`
    SELECT s.id, s.vehicle, s.status, s.updated_at::text updated, COALESCE(jsonb_array_length(s.analysis->'confirmation'->'photos'), cardinality(s.photo_ids))::int photos,
      (SELECT count(*)::int FROM photo_versions v WHERE v.provider = 'autoscene' AND v.params->>'sceneId' = s.id AND v.photo_id = ANY(s.photo_ids) AND v.created_at >= COALESCE((s.analysis->'confirmation'->>'at')::timestamptz, '-infinity') AND v.sandbox) prev,
      (SELECT count(*)::int FROM photo_versions v WHERE v.provider = 'autoscene' AND v.params->>'sceneId' = s.id AND v.photo_id = ANY(s.photo_ids) AND v.created_at >= COALESCE((s.analysis->'confirmation'->>'at')::timestamptz, '-infinity') AND NOT v.sandbox) paid,
      (SELECT count(*)::int FROM photo_versions v WHERE v.provider = 'autoscene' AND v.params->>'sceneId' = s.id AND v.photo_id = ANY(s.photo_ids) AND v.created_at >= COALESCE((s.analysis->'confirmation'->>'at')::timestamptz, '-infinity') AND NOT v.sandbox AND EXISTS (SELECT 1 FROM version_reviews r WHERE r.version_id = v.id)) reviewed,
      o.client_id, o.dealership_id, o.name, o.demo, o.test, o.tag
    FROM scenes s LEFT JOIN LATERAL (SELECT c.id client_id, c.dealership_id, x.name, c.preferences ? 'demo_record' demo, x.is_test test, (SELECT t FROM unnest(p.tags) t WHERE t LIKE 'gallery:%' LIMIT 1) tag
      FROM photos p LEFT JOIN clients c ON c.id = p.client_id LEFT JOIN dealerships x ON x.id = c.dealership_id WHERE p.id = s.photo_ids[1]) o ON true
    WHERE s.status <> 'retired' AND s.id NOT LIKE 'concept-%' ORDER BY s.updated_at DESC LIMIT 200`);
  const running = await d.query<{ scene: string | null; kind: string; n: number; err: string | null }>(
    `SELECT COALESCE(payload->>'sceneId', regexp_replace(lower(payload->>'vehicle'), '[^a-z0-9]+', '-', 'g')) scene, kind, count(*)::int n, max(last_error) err
     FROM jobs WHERE status IN ('queued', 'running') AND (kind LIKE 'scene.%' OR kind LIKE 'photo.scene%') GROUP BY 1, 2`);
  const busy = new Map<string, { n: number; waiting: boolean; paid: boolean; render: boolean }>();
  for (const r of running) if (r.scene) { const b = busy.get(r.scene) ?? { n: 0, waiting: false, paid: false, render: false }; b.n += r.n; b.waiting ||= !!r.err && /limit|quota|429/i.test(r.err); b.paid ||= r.kind === "photo.scene_render_paid"; b.render ||= r.kind !== "scene.analyse"; busy.set(r.scene, b); }
  const newScenes = [...busy.keys()].filter((k) => !rows.some((r) => r.id === k));
  const href = (r: JobRow) => r.demo && r.dealership_id && r.tag ? `/prospects/${r.dealership_id}/demo?${new URLSearchParams({ tag: r.tag, scene: r.id })}` : `/studio/jobs/${r.id}`;
  const next = (r: JobRow): [string, string, boolean] => {
    const b = busy.get(r.id);
    if (b) return [b.waiting ? "Free preview waits for today's free allowance to reset" : b.paid ? "Making full-resolution photos…" : b.render ? "Making the free preview…" : "Checking photos…", "info", false];
    if (r.status !== "locked") return ["Choose the photography style", "warn", true];
    if (!r.prev && !r.paid) return ["Generate the free preview", "warn", true];
    if (!r.paid) return [r.demo ? "Check the preview, then make the paid demonstration" : r.client_id ? "Check the preview" : "Preview ready", "warn", true];
    if (r.reviewed < r.paid) return [`Review ${r.paid - r.reviewed} photo${r.paid - r.reviewed === 1 ? "" : "s"}`, "warn", true];
    return ["Finished", "ok", false];
  };
  const open = rows.filter((r) => next(r)[0] !== "Finished");
  const needs = open.filter((r) => next(r)[2]), working = open.filter((r) => !next(r)[2]);
  const who = (r: JobRow) => r.name ? `${r.name}${r.test ? " (test)" : r.demo ? " · demonstration" : ""}` : "Your own photos";
  const List = ({ list }: { list: JobRow[] }) => <ul className="ds-rows">{list.map((r) => { const [t, tone] = next(r); return (
    <li key={r.id}><Link className="ds-row-main" href={href(r)}><b>{r.vehicle.replace(/ – .*$/, "")}</b><span className="ds-row-sub">{who(r)} · {r.photos} photo{r.photos === 1 ? "" : "s"}</span></Link>
      <span className={`ds-pill ${tone}`}>{t}</span><Link className="btn" href={href(r)}>Open</Link></li>); })}</ul>;
  return (<>
    {busy.size ? <meta httpEquiv="refresh" content="15" /> : null}
    <div className="ds-head"><div><h1>Jobs</h1><p>Every vehicle being photographed, and what each one needs from you next. Finished vehicles move to Completed.</p></div>
      <Link className="btn primary" href="/studio/new">Create a job</Link></div>
    {err ? <div className="ds-note bad">{err}</div> : msg ? <div className="ds-note ok">{msg}</div> : null}
    <section className="ds-panel"><div className="ds-panel-head"><h2>Needs you ({needs.length})</h2></div>
      {needs.length ? <List list={needs} /> : <ul className="ds-rows"><li className="ds-empty">Nothing needs you right now.</li></ul>}</section>
    <section className="ds-panel"><div className="ds-panel-head"><h2>Working on it ({working.length + newScenes.length})</h2><span className="small muted">runs on this PC; the rest of AutoStudio stays usable</span></div>
      {working.length + newScenes.length ? <>{working.length > 0 && <List list={working} />}{newScenes.length > 0 && <ul className="ds-rows">{newScenes.map((s) => <li key={s}><span className="ds-row-main"><b>{s.replace(/-/g, " ")}</b><span className="ds-row-sub">checking photos (free)</span></span><span className="ds-pill info">Checking photos…</span></li>)}</ul>}</>
        : <ul className="ds-rows"><li className="ds-empty">Nothing is running.</li></ul>}</section>
    {rows.length === 0 && newScenes.length === 0 && <div className="ds-panel" style={{ padding: 18 }}><h2>No jobs yet</h2><p className="small">For a dealership that is not a client yet, open it under <Link href="/prospects">Prospects</Link> and click <b>Create demonstration</b>. For a client or your own photos, click <Link href="/studio/new">Create a job</Link>.</p></div>}
    <p className="small muted">The photo library, free photo checks and Photoroom batches are under Settings → Advanced settings → <Link href="/studio?tools=1">Photo library and batches</Link>.</p>
  </>);
}
