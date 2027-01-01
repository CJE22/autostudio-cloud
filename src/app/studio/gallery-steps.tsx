// The guided steps for one vehicle gallery, shared by the dealership demonstration (from a prospect's page) and by
// normal photography jobs (Studio → Jobs): choose the style, free preview, check the preview, full resolution within an
// approved allowance, then review and download. Every safeguard stays where the work is done: nothing renders before you
// choose the style, paid work only runs within an allowance you approved, and nothing is delivered before you approve it.
import Link from "next/link";
import { db } from "@/lib/db";
import { COLLECTIONS, isLaunch } from "@/lib/photo/collections";
import { demoAuth, demoRows, OUTCOMES } from "@/lib/demos";
import { clientAllowance } from "@/lib/client-allowance";
import { approveDemonstration, confirmGallery, previewAny, releaseGallery, runClientJob, runDemonstration, saveDemonstrationFollowUp } from "./autoscene/actions";

type Scene = { id: string; vehicle: string; photo_ids: string[]; collection: string; variant: string; status: string;
  analysis: { preferred?: string; choice?: { flagged: string[]; usable: string[]; review?: { photoId: string; why: string }[]; excluded?: { photoId: string; why: string }[]; suggestion?: { reasons: string[] } };
    hold?: { reasons: string[]; payload: { paid?: boolean; others: string[] } }; confirmation?: { photos: string[]; at: string } } };
type Version = { id: string; photo_id: string; path: string; sandbox: boolean; created_at: string; params: { expId: string; collection: string; variant: string };
  checks: { autoVerdict?: string; flags?: { code: string; severity: string; label: string; boxes?: number[][] }[] }; verdict: string | null };

const LAUNCH = COLLECTIONS.filter((c) => isLaunch(c.key));
const styleName = (c: string, v: string) => { const k = COLLECTIONS.find((x) => x.key === c); return `${k?.name ?? c}${k ? ` · ${k.variants.find((x) => x.key === v)?.name ?? v}` : ""}`; };
const img = (p: string, w: number) => `/api/files/${p}?w=${w}`;
/** The automatic check's reasons, in plain words. */
const plainWhy = (w: string) => w.split(/;\s*/).map((x) => x.replace(/\s*\([^)]*\)/g, "")
  .replace(/^another vehicle behind it.*$/i, "another car is partly behind this one")
  .replace(/^other objects joined to the vehicle.*$/i, "something touches the car and would stay in the photo")
  .replace(/^tight framing.*$/i, "the car is very close to the edge of the photo")).filter(Boolean).join("; ").replace(/^./, (c) => c.toUpperCase());
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

export type Mode = "demo" | "client" | "own";

function Step({ n, title, state, children }: { n: number; title: string; state: "done" | "on" | "later"; children?: React.ReactNode }) {
  return (
    <section className={`ds-panel gs-step ${state}`} style={{ padding: "14px 18px", opacity: state === "later" ? 0.6 : 1 }}>
      <h2 style={{ display: "flex", gap: 10, alignItems: "center", margin: 0 }}>
        <span className={`ds-pill ${state === "done" ? "ok" : state === "on" ? "info" : ""}`}>{state === "done" ? "✓" : n}</span>{title}</h2>
      {state !== "later" && children ? <div style={{ marginTop: 12, display: "grid", gap: 10 }}>{children}</div> : null}
    </section>
  );
}

function Progress({ done, total, label }: { done: number; total: number; label: string }) {
  const pct = total ? Math.round((done / total) * 100) : 0;
  return <div className="small"><div className="ds-progress"><span style={{ width: `${pct}%` }} /></div><span className="muted">{label}: {done} of {total}</span></div>;
}

/** Renders steps `first`…`first+4` for a gallery. `back` is this page's address (results come back here). */
export async function GallerySteps({ sceneId, mode, back, first, vehicle }: { sceneId: string; mode: Mode; back: string; first: number; vehicle?: string }) {
  const d = await db();
  const sc = (await d.query<Scene>("SELECT id, vehicle, photo_ids, collection, variant, status, analysis FROM scenes WHERE id = $1", [sceneId]))[0];
  const jobs = await d.query<{ kind: string; status: string; err: string | null; n: number }>(
    `SELECT kind, status, max(last_error) err, count(*)::int n FROM jobs WHERE status IN ('queued', 'running', 'failed') AND created_at > now() - interval '2 days'
       AND (payload->>'sceneId' = $1 OR (kind = 'scene.analyse' AND regexp_replace(lower(payload->>'vehicle'), '[^a-z0-9]+', '-', 'g') = $1)) GROUP BY 1, 2`, [sceneId]);
  const busy = jobs.filter((j) => j.status !== "failed");
  const failure = jobs.filter((j) => j.status === "failed" && j.kind !== "scene.analyse").map((j) => j.err).find(Boolean);
  const failNote = failure && !busy.length ? <div className="ds-note bad">The last run stopped: {failure.replace(/^Paid render [^:]+: /, "").replace(/ Not retried\.$/, "")} Nothing further was sent. Fix the cause, then try the step again.</div> : null;
  const waitingNote = busy.some((j) => j.err && /limit|quota|429/i.test(j.err)) ? " The free preview allowance for today is used up; it continues automatically when it resets." : "";
  const refresh = busy.length ? <meta httpEquiv="refresh" content="10" /> : null;
  const S = (i: number) => first + i;

  if (!sc) {
    const failed = jobs.find((j) => j.kind === "scene.analyse" && j.status === "failed");
    return <>{refresh}
      <Step n={S(0)} title="Choose photography style" state="on">
        {failed ? <div className="ds-note bad">The photo check could not finish: {failed.err ?? "unknown error"}. Go back a step and try again, or choose different photos.</div>
          : busy.length ? <><p className="small" style={{ margin: 0 }}>Checking {vehicle ? <b>{vehicle}</b> : "the photos"} on this PC (free). This usually takes under a minute; the page updates by itself.</p><div className="ds-progress"><span style={{ width: "40%" }} className="pulse" /></div></>
          : <p className="small muted" style={{ margin: 0 }}>The photos have not been checked yet. Go back a step and continue.</p>}
      </Step>
      {["Generate free preview", "Review preview", mode === "demo" ? "Generate paid demonstration" : "Full-resolution photos", "Review and download"].map((t, i) => <Step key={t} n={S(i + 1)} title={t} state="later" />)}
    </>;
  }

  const locked = sc.status === "locked" && !!sc.analysis.confirmation?.photos.length;
  const confPhotos = sc.analysis.confirmation?.photos ?? [];
  const versions = await d.query<Version>(
    `SELECT v.id, v.photo_id, v.path, v.sandbox, v.created_at, v.params, v.checks, r.verdict FROM photo_versions v
     LEFT JOIN LATERAL (SELECT verdict FROM version_reviews WHERE version_id = v.id ORDER BY created_at DESC LIMIT 1) r ON true
     WHERE v.provider = 'autoscene' AND v.params->>'sceneId' = $1 AND v.photo_id = ANY($2::uuid[]) ORDER BY v.created_at DESC`, [sceneId, sc.photo_ids]);
  const confirmedAt = sc.analysis.confirmation?.at ?? "";
  const fresh = versions.filter((v) => !confirmedAt || new Date(v.created_at).getTime() >= new Date(confirmedAt).getTime());
  const group = (sandbox: boolean) => { const v = fresh.find((x) => x.sandbox === sandbox); if (!v) return []; const g = v.params.expId.replace(/-(hero|prompt|guided)$/, ""); return fresh.filter((x) => x.sandbox === sandbox && (x.params.expId === g || x.params.expId.startsWith(g + "-"))); };
  const preview = group(true), paid = group(false);
  const ph = new Map((await d.query<{ id: string; original_name: string; original_path: string; tags: string[] }>("SELECT id, original_name, original_path, tags FROM photos WHERE id = ANY($1::uuid[])", [sc.photo_ids])).map((p) => [p.id, p]));
  const tag = [...ph.values()].flatMap((p) => p.tags).find((t) => t.startsWith("gallery:")) ?? "";
  const previewBusy = busy.some((j) => j.kind === "photo.scene_render" || (j.kind.startsWith("scene.") && j.kind !== "scene.analyse" && !paid.length));
  const paidBusy = busy.some((j) => j.kind === "photo.scene_render_paid") || (paid.length > 0 && busy.some((j) => j.kind.startsWith("scene.") && j.kind !== "scene.analyse"));
  const previewDone = preview.length > 0 && !previewBusy;
  const hold = sc.analysis.hold;
  const stage = paid.length ? 4 : previewDone ? 3 : preview.length || previewBusy ? 2 : locked ? 1 : 0;
  const st = (i: number) => (i < stage ? "done" : i === stage ? "on" : "later") as "done" | "on" | "later";
  const ch = sc.analysis.choice;
  const suggested = isLaunch(sc.collection) ? `${sc.collection}/${sc.variant}` : "";
  const preferred = sc.analysis.preferred ? LAUNCH.find((c) => c.key === sc.analysis.preferred) : undefined;
  const defaultEnv = locked ? `${sc.collection}/${sc.variant}` : preferred && preferred.key !== sc.collection ? `${preferred.key}/${preferred.variants[0].key}` : suggested || `${LAUNCH[0].key}/${LAUNCH[0].variants[0].key}`;
  const flagsOf = (v: Version) => (v.checks.flags ?? []).filter((f) => f.code !== "sandbox_watermark" && f.code !== "needs_owner_approval");

  // paid step details
  let paidBlock: React.ReactNode = null;
  if (mode === "demo") {
    const da = await demoAuth(d);
    const owner = (await d.query<{ dealership_id: string; name: string }>("SELECT c.dealership_id, x.name FROM photos p JOIN clients c ON c.id = p.client_id JOIN dealerships x ON x.id = c.dealership_id WHERE p.id = $1", [confPhotos[0] ?? sc.photo_ids[0]]))[0];
    const stg = owner ? `demo:${owner.dealership_id}` : "";
    const left = da ? Math.min(da.perDealer - (da.stageUsed[stg] ?? 0), da.max - da.used) : 0;
    const started = da ? Date.now() >= new Date(da.startsAt).getTime() : false;
    paidBlock = !da ? <p className="small">No demonstration allowance is recorded, so paid demonstrations are off.</p> : <>
      <p className="small" style={{ margin: 0 }}>Makes the full-resolution, unwatermarked photos for {owner?.name ?? "the dealership"}: <b>{plural(confPhotos.length, "credit")}</b> from your demonstration allowance ({left} of {da.perDealer} left for them, {da.max - da.used} of {da.max} in total). About {Math.max(1, Math.round(confPhotos.length * 1.15))} min on this PC.</p>
      {!started && <div className="ds-note">The demonstration allowance starts on 1 January 2027.</div>}
      {confPhotos.length > left && <div className="ds-note bad">This gallery has more photos than the credits left. Go back to “Choose photography style” and leave some out.</div>}
      <form action={runDemonstration} className="row" style={{ gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <input type="hidden" name="scene" value={sc.id} /><input type="hidden" name="back" value={back} />
        <label className="small"><input type="checkbox" name="checked" value="yes" required /> I looked at the free preview and want the paid version</label>
        <button className="primary" disabled={!started || confPhotos.length > left || !previewDone}>Generate paid demonstration ({plural(confPhotos.length, "credit")})</button>
      </form>
      {!previewDone && <p className="small muted" style={{ margin: 0 }}>Available once the free preview has finished.</p>}
    </>;
  } else if (mode === "client") {
    const cid = (await d.query<{ client_id: string | null }>("SELECT client_id FROM photos WHERE id = $1", [confPhotos[0] ?? sc.photo_ids[0]]))[0]?.client_id;
    const a = cid ? await clientAllowance(d, cid) : null;
    paidBlock = !a || !cid ? <p className="small">These photos have no client.</p> : a.active ? <>
      <p className="small" style={{ margin: 0 }}>Uses <b>{plural(confPhotos.length, "credit")}</b> of {a.name}&apos;s approved allowance ({a.left} left). About {Math.max(1, Math.round(confPhotos.length * 1.15))} min on this PC.</p>
      <form action={runClientJob} className="row" style={{ gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <input type="hidden" name="scene" value={sc.id} /><input type="hidden" name="back" value={back} />
        <label className="small"><input type="checkbox" name="checked" value="yes" required /> I looked at the free preview</label>
        <button className="primary" disabled={confPhotos.length > a.left || !previewDone}>Make full-resolution photos ({plural(confPhotos.length, "credit")})</button>
      </form></>
      : <div className="ds-note">Full-resolution photos for {a.name} need a production allowance that you approve. <Link href={`/clients/${cid}#allowance`}>Set it up on {a.name}&apos;s page →</Link></div>;
  } else {
    paidBlock = <p className="small muted" style={{ margin: 0 }}>Your own photos are previewed for free. Paid test runs of your own photos are under Settings → Advanced settings → Studio testing tools.</p>;
  }

  const paidDone = paid.length > 0 && !paidBusy;
  const reviewed = paid.filter((v) => v.verdict).length, approved = paid.filter((v) => v.verdict === "acceptable").length;
  const dealerId = mode === "demo" ? (await d.query<{ dealership_id: string }>("SELECT c.dealership_id FROM photos p JOIN clients c ON c.id = p.client_id WHERE p.id = $1", [sc.photo_ids[0]]))[0]?.dealership_id : undefined;
  const thisDemo = dealerId ? (await demoRows(d)).find((r) => r.dealershipId === dealerId) : undefined;

  return (<>
    {refresh}
    <Step n={S(0)} title="Choose photography style" state={st(0)}>
      {locked && stage > 0 ? <p className="small" style={{ margin: 0 }}>{styleName(sc.collection, sc.variant)} · {plural(confPhotos.length, "photo")}</p> : null}
      <Fold on={stage > 0}><form action={confirmGallery} style={{ display: "grid", gap: 12 }}>
        <input type="hidden" name="scene" value={sc.id} /><input type="hidden" name="back" value={back} /><input type="hidden" name="opened_at" value={Date.now()} />
        {!suggested && sc.collection !== "none" && <p className="small muted" style={{ margin: 0 }}>AutoStudio&apos;s first pick for these photos is a style still in development, so choose one of the two styles offered to dealerships.</p>}
        {(ch?.flagged.length ?? 0) > 0 && <div className="ds-note">AutoStudio is not fully sure one style suits every photo of this car, so look at the free preview carefully.</div>}
        <div className="ds-choice">{LAUNCH.flatMap((c) => c.variants.map((v) => {
          const key = `${c.key}/${v.key}`;
          return <label key={key}><input type="radio" name="env" value={key} defaultChecked={key === defaultEnv} style={{ marginRight: 8 }} required />
            <b style={{ display: "inline" }}>{c.name}</b> <span className="muted">· {v.name}</span>{key === suggested && <span className="ds-pill ok" style={{ marginLeft: 6 }}>suggested for these photos</span>}
            <span style={{ display: "block" }}>{c.key === "charcoal" ? "Dark premium studio. Best for black and luxury cars." : "Bright dealership showroom, matched to the light in the photos."}</span></label>;
        }))}</div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: 10 }}>
          {sc.photo_ids.map((pid) => {
            const p = ph.get(pid); const rv = ch?.review?.find((r) => r.photoId === pid), hard = ch?.excluded?.find((r) => r.photoId === pid);
            return <div key={pid} className="small" style={{ opacity: hard ? 0.5 : 1 }}>
              {p && <img loading="lazy" decoding="async" src={img(p.original_path, 320)} alt="" style={{ width: "100%", borderRadius: 6 }} />}
              {hard ? <div className="muted">Left out: {plainWhy(hard.why)}.</div> : rv ? <label><input type="checkbox" name="include" value={pid} defaultChecked={confPhotos.includes(pid)} /> Include this photo? {plainWhy(rv.why)}.</label> : <div className="muted">Included</div>}
            </div>;
          })}
        </div>
        <div className="row" style={{ gap: 10, alignItems: "center" }}><button className="primary">Use this style</button><span className="small muted">{stage > 0 ? "Changing the style starts the preview again. Results already made stay in Review." : "Nothing is processed yet."}</span></div>
      </form></Fold>
    </Step>

    <Step n={S(1)} title="Generate free preview" state={st(1)}>
      {stage === 1 && failNote}
      {stage === 1 ? <form action={previewAny} className="row" style={{ gap: 10, alignItems: "center" }}>
        <input type="hidden" name="scene" value={sc.id} /><input type="hidden" name="back" value={back} />
        <button className="primary">Generate free preview</button><span className="small muted">Watermarked, costs nothing, never sent to anyone. About {Math.max(1, Math.round(confPhotos.length * 0.5))} min.</span>
      </form> : <p className="small muted" style={{ margin: 0 }}>{preview.length || previewBusy ? "Started." : ""}</p>}
    </Step>

    <Step n={S(2)} title="Review preview" state={st(2)}>
      {stage === 2 && failNote}
      {previewBusy && <Progress done={preview.length} total={confPhotos.length} label={`Preview photos ready${waitingNote ? "" : " (updates by itself)"}`} />}
      {waitingNote && <div className="ds-note">{waitingNote.trim()}</div>}
      {hold && !hold.payload.paid && <HoldForm sceneId={sc.id} back={back} hold={hold} />}
      {preview.length > 0 && <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", gap: 12 }}>{preview.map((v) => {
        const p = ph.get(v.photo_id); const fl = flagsOf(v);
        return <div key={v.id} className="small" style={{ display: "grid", gap: 4, justifyItems: "start", alignContent: "start" }}>
          <a href={img(v.path, 3000)} target="_blank" style={{ position: "relative", display: "block" }}><img loading="lazy" decoding="async" src={img(v.path, 520)} alt="preview" style={{ width: "100%", borderRadius: 6, display: "block" }} />
            {fl.flatMap((f) => f.boxes ?? []).map((b, i) => <span key={i} style={{ position: "absolute", left: `${b[0] * 100}%`, top: `${b[1] * 100}%`, width: `${(b[2] - b[0]) * 100}%`, height: `${(b[3] - b[1]) * 100}%`, border: "3px solid #e5484d", borderRadius: 4 }} />)}</a>
          {p && <a className="muted" href={img(p.original_path, 3000)} target="_blank">Compare with the original</a>}
          {v.checks.autoVerdict === "auto_rejected" ? <span className="ds-pill bad">Would not be used: failed the automatic check</span> : fl.length ? fl.map((f, i) => <span key={i} className={`ds-pill ${f.severity === "critical" ? "bad" : "warn"}`}>Check: {f.label}</span>) : <span className="ds-pill ok">No problems found automatically</span>}
        </div>;
      })}</div>}
      {previewDone && <p className="small" style={{ margin: 0 }}>Look at each photo: the car must be unchanged and the room believable. If something is wrong, choose another style above, or leave that photo out.</p>}
    </Step>

    <Step n={S(3)} title={mode === "demo" ? "Generate paid demonstration" : "Full-resolution photos"} state={st(3)}>{paidBlock}</Step>

    <Step n={S(4)} title="Review and download" state={st(4)}>
      {stage === 4 && paid.length < confPhotos.length && failNote}
      {paidBusy && <Progress done={paid.length} total={confPhotos.length} label="Full-resolution photos ready (updates by itself)" />}
      {hold?.payload.paid && <HoldForm sceneId={sc.id} back={back} hold={hold} />}
      {paid.length > 0 && <>
        <Progress done={reviewed} total={paid.length} label={`Reviewed (${approved} approved)`} />
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          {tag && <Link className={`btn ${reviewed < paid.length ? "primary" : ""}`} href={`/studio/workspace?tag=${encodeURIComponent(tag)}`}>{reviewed < paid.length ? "Review photographs" : "Open the photographs"}</Link>}
          {tag && approved > 0 && <a className={`btn ${reviewed >= paid.length ? "primary" : ""}`} href={`/api/studio/gallery-zip?tag=${encodeURIComponent(tag)}&which=approved`}>Download approved photos ({approved})</a>}
        </div>
        <p className="small muted" style={{ margin: 0 }}>Only photos you approve are in the download. Keys in the review screen: A approve, C needs correction, R reject, F full size.</p>
      </>}
      {mode === "demo" && thisDemo && paidDone && <div className="ds-panel" style={{ padding: 14, display: "grid", gap: 10 }}>
        {thisDemo.approvedAt ? <p className="small" style={{ margin: 0 }}><span className="ds-pill ok">approved to send</span> {new Date(thisDemo.approvedAt).toLocaleString()}. Send the downloaded photos to the dealership yourself.</p>
          : <form action={approveDemonstration} className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <input type="hidden" name="dealer" value={thisDemo.dealershipId} /><input type="hidden" name="back" value={back} />
            <input name="note" placeholder="Note (optional)" /><button className="primary" disabled={thisDemo.reviewed < thisDemo.photos || !thisDemo.approved}>Approve the demonstration</button>
            <span className="small muted">{thisDemo.reviewed < thisDemo.photos ? `Review all ${thisDemo.photos} photos first.` : "Confirms it is ready to send. AutoStudio never sends it for you."}</span></form>}
        <form action={saveDemonstrationFollowUp} style={{ display: "grid", gap: 6, maxWidth: 520 }}>
          <input type="hidden" name="dealer" value={thisDemo.dealershipId} /><input type="hidden" name="back" value={back} />
          <label className="small">What happened after you sent it <select name="outcome" defaultValue={thisDemo.outcome}>{OUTCOMES.map((o) => <option key={o} value={o}>{o}</option>)}</select></label>
          <textarea name="feedback" defaultValue={thisDemo.feedback} rows={2} placeholder="What the dealership said" /><div><button>Save</button></div>
        </form>
        <p className="small muted" style={{ margin: 0 }}>{thisDemo.credits} credits used (≈ ${(thisDemo.credits * 0.1).toFixed(2)} of subscription value) · processing {Math.max(1, Math.round(thisDemo.processingS / 60))} min · your review {thisDemo.reviewS == null ? "—" : `${Math.max(1, Math.round(thisDemo.reviewS / 60))} min`}</p>
      </div>}
    </Step>
  </>);
}

function Fold({ on, children }: { on: boolean; children: React.ReactNode }) {
  return on ? <details><summary className="small">Change the style or the photos</summary><div style={{ marginTop: 10 }}>{children}</div></details> : <>{children}</>;
}

function HoldForm({ sceneId, back, hold }: { sceneId: string; back: string; hold: NonNullable<Scene["analysis"]["hold"]> }) {
  return <form action={releaseGallery} className="ds-note bad" style={{ display: "grid", gap: 6 }}>
    <div><b>Paused after the first photo.</b> The automatic check found: {hold.reasons.join("; ")}. The other {plural(hold.payload.others.length, "photo")} were not made{hold.payload.paid ? " and no credits were used for them" : ""}. Look at the first photo. If it is wrong, choose another style; if the finding is a false alarm, continue.</div>
    <input type="hidden" name="scene" value={sceneId} /><input type="hidden" name="back" value={back} />
    <label><input type="checkbox" name="checked" value="yes" required /> I looked at it and it is a false alarm{hold.payload.paid ? ` (uses up to ${plural(hold.payload.others.length, "credit")})` : ""}</label>
    <div><button>Continue with the other photos</button></div>
  </form>;
}
