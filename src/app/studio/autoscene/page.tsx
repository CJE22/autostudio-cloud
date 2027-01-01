// Studio > AutoScene galleries. AutoScene suggests ONE environment per vehicle gallery from the originals' light and
// reflections; you confirm it (or pick another) with one click, and decide on the photos it was unsure about. Then the
// results are shown gallery by gallery next to the originals for your review. Nothing renders before you confirm and
// nothing is delivered before you approve it.
import { db } from "@/lib/db";
import { COLLECTIONS, isLaunch } from "@/lib/photo/collections";
import { SCENE_CARDS } from "@/lib/photo/autoscene";
import { FLAWS } from "@/lib/photo/flaws";
import { approveDemonstration, confirmGallery, previewGallery, releaseGallery, reviewSceneResult, runDemonstration, saveDemonstrationFollowUp } from "./actions";
import { demoAuth, demoRows, galleryDealer, OUTCOMES } from "@/lib/demos";
import { autosceneMetrics } from "@/lib/photo/metrics";

export const dynamic = "force-dynamic";

type Scene = { id: string; vehicle: string; photo_ids: string[]; collection: string; variant: string; weather: string | null; status: string;
  analysis: { choice?: { flagged: string[]; usable: string[]; review?: { photoId: string; why: string }[]; excluded?: { photoId: string; why: string }[]; suggestion?: { reasons: string[] } }; hold?: { at: string; reasons: string[]; payload: { paid?: boolean; others: string[] } };
    photos?: { photoId: string; place: string | null }[]; confirmation?: { corrected: boolean; photos: string[]; by: string; seconds: number | null; at: string; suggested: { collection: string; variant: string } } } };
type Version = { id: string; photo_id: string; path: string; sandbox: boolean; params: { sceneId: string; expId: string; collection: string; variant: string; billing?: string; credits?: number; ms?: number; guidance?: unknown };
  checks: { autoVerdict?: string; preservation?: { changedShare: number; meanDiff: number } | null; flags?: { code: string; severity: string; label: string; boxes?: number[][] }[]; gallery?: { wallDE: number | null } };
  created_at: string; verdict: string | null };
const img = (p: string, w: number) => `/api/files/${p}?w=${w}`;
const envName = (c: string, v: string) => { const k = COLLECTIONS.find((x) => x.key === c); return `${k?.name ?? c} – ${k?.variants.find((x) => x.key === v)?.name ?? v}`; };
const nice = (n: string) => n.replace(/\.\w+$/, "");

export default async function AutoScenePage({ searchParams }: { searchParams: Promise<{ msg?: string; err?: string }> }) {
  const sp = await searchParams;
  const d = await db();
  const scenes = await d.query<Scene>("SELECT id, vehicle, photo_ids, collection, variant, weather, status, analysis FROM scenes WHERE status <> 'retired' ORDER BY vehicle");
  const ids = [...new Set(scenes.flatMap((s) => s.photo_ids))];
  const photos = new Map((await d.query<{ id: string; original_name: string; original_path: string }>("SELECT id, original_name, original_path FROM photos WHERE id = ANY($1::uuid[])", [ids])).map((p) => [p.id, p]));
  const versions = await d.query<Version>(
    `SELECT v.id, v.photo_id, v.path, v.sandbox, v.params, v.checks, v.created_at, r.verdict FROM photo_versions v
     LEFT JOIN LATERAL (SELECT verdict FROM version_reviews WHERE version_id = v.id ORDER BY created_at DESC LIMIT 1) r ON true
     WHERE v.provider = 'autoscene' ORDER BY v.created_at DESC`);
  const envs = Object.keys(SCENE_CARDS).map((k) => k.split("/")).sort((a, b) => Number(isLaunch(b[0])) - Number(isLaunch(a[0])));
  const now = Date.now();
  const m = await autosceneMetrics(d);
  const da = await demoAuth(d);
  const demos = await demoRows(d);
  const dealerOf = new Map<string, Awaited<ReturnType<typeof galleryDealer>>>();
  for (const sc of scenes) if (sc.status === "locked") dealerOf.set(sc.id, await galleryDealer(d, sc.id));
  const demoStarted = da ? Date.now() >= new Date(da.startsAt).getTime() : false;
  return (
    <div className="ds-page">
      <h1>All galleries (technical view)</h1><p className="small"><a href="/studio">Everyday work is under Studio → Jobs.</a></p>
      <p className="muted small" style={{ maxWidth: 820 }}>AutoScene suggests one environment for each vehicle from the light and reflections in the originals. Confirm it, or choose another, before anything is rendered.
        Photos it was unsure about (tight framing, a car behind) wait for your decision; photos with something fused to the car stay out. Offered for sale: Traditional Showroom and Luxury Charcoal Studio. Other collections are in development.</p>
      {sp.err ? <div className="ds-note bad">{sp.err}</div> : sp.msg ? <div className="ds-note ok">{sp.msg}</div> : null}
      <div className="ds-kpis three" style={{ margin: "12px 0 16px" }}>
        <div className="ds-kpi"><span className="ds-kpi-label">Galleries confirmed</span><strong className="ds-kpi-value">{m.galleriesConfirmed}</strong>
          <span className="ds-kpi-note">{m.corrected} with a different environment · median {m.medianConfirmSeconds ?? "—"} s · unsure photos: {m.uncertainIncluded} in, {m.uncertainLeftOut} out</span></div>
        <div className="ds-kpi"><span className="ds-kpi-label">Paid renders</span><strong className="ds-kpi-value">{m.paidRenders}</strong>
          <span className="ds-kpi-note">{m.paidCredits} credits · median {m.medianRenderSeconds?.toFixed(1) ?? "—"} s per call · {m.autoRejected} automatically rejected</span></div>
        <div className="ds-kpi"><span className="ds-kpi-label">Your review</span><strong className="ds-kpi-value">{m.reviewed} / {m.paidRenders}</strong>
          <span className="ds-kpi-note">{m.approved} approved · {m.needsCorrection} to correct · {m.rejected} rejected · median {m.medianReviewSeconds ?? "—"} s</span></div>
      </div>
      {da && <section id="demos" className="ds-panel" style={{ marginBottom: 18 }}>
        <div className="ds-panel-head"><strong>Dealership demonstrations</strong> <span className="muted small">paid allowance: {da.used} of {da.max} credits used · {Object.keys(da.caps).length} of {da.maxDealers} dealerships · {da.perDealer} credits each · {demoStarted ? "active" : "starts 1 January 2027"}</span></div>
        <div style={{ padding: 16, display: "grid", gap: 10 }}>
          <div className="muted small">Only for a dealership whose permission to send its photos to Photoroom is recorded. Run the free preview first where practical. Nothing goes to a dealership until you approve the demonstration here; you send it yourself.</div>
          {demos.length === 0 ? <div className="muted small">No demonstrations yet.</div> : <table className="ds-table small"><thead><tr><th>Dealership</th><th>Credits</th><th>Photos</th><th>Processing</th><th>Your review</th><th>Approved to send</th><th>Feedback and outcome</th></tr></thead><tbody>
            {demos.map((r) => <tr key={r.dealershipId}><td>{r.name}<div className="muted">since {new Date(r.startedAt).toLocaleDateString()}</div></td><td>{r.credits} / {r.cap} (≈ ${(r.credits * 0.1).toFixed(2)})</td>
              <td>{r.photos} · {r.approved} approved · {r.photos - r.reviewed} to review</td><td>{Math.round(r.processingS / 60)} min</td><td>{r.reviewS == null ? "—" : `${Math.round(r.reviewS / 60 * 10) / 10} min`}</td>
              <td>{r.approvedAt ? new Date(r.approvedAt).toLocaleString() : <form action={approveDemonstration} style={{ display: "grid", gap: 4 }}><input type="hidden" name="dealer" value={r.dealershipId} /><input name="note" placeholder="Note (optional)" /><button className="ds-btn">Approve demonstration</button></form>}</td>
              <td><form action={saveDemonstrationFollowUp} style={{ display: "grid", gap: 4 }}><input type="hidden" name="dealer" value={r.dealershipId} />
                <select name="outcome" defaultValue={r.outcome}>{OUTCOMES.map((o) => <option key={o} value={o}>{o}</option>)}</select>
                <textarea name="feedback" defaultValue={r.feedback} placeholder="What they said" rows={2} /><button className="ds-btn">Save</button></form></td></tr>)}
          </tbody></table>}
        </div>
      </section>}
      {scenes.map((sc) => {
        const ch = sc.analysis.choice, conf = sc.analysis.confirmation;
        const dl = dealerOf.get(sc.id);
        const vs = versions.filter((v) => v.params.sceneId === sc.id);
        const groups = [...new Set(vs.map((v) => v.params.expId.replace(/-(hero|prompt|guided)$/, "")))];
        return (
          <section key={sc.id} id={sc.id.replace(/[^\w-]/g, "")} className="ds-panel" style={{ marginBottom: 18 }}>
            <div className="ds-panel-head"><strong>{sc.vehicle}</strong>{" "}
              <span className={`ds-chip ${sc.status === "locked" ? "ok" : sc.status === "flagged" ? "bad" : ""}`}>{sc.status === "locked" ? "confirmed" : sc.status === "flagged" ? "needs your choice" : "suggested"}</span></div>
            <div style={{ padding: 16, display: "grid", gap: 10 }}>
              <div className="small">{sc.collection !== "none" ? <>Suggested: <b>{envName(conf?.suggested.collection ?? sc.collection, conf?.suggested.variant ?? sc.variant)}</b></> : "No suggestion"}
                {ch?.suggestion?.reasons?.length ? <span className="muted"> — {ch.suggestion.reasons.join("; ")}</span> : null}
                {(ch?.flagged.length ?? 0) > 0 && <div className="ds-note bad" style={{ marginTop: 6 }}>{ch!.flagged.join(" · ")}</div>}
                {sc.analysis.hold && <form action={releaseGallery} className="ds-note bad" style={{ marginTop: 6, display: "grid", gap: 6 }}>
                  <div><b>Gallery on hold.</b> The hero photo's result has: {sc.analysis.hold.reasons.join("; ")}. The other {sc.analysis.hold.payload.others.length} angle{sc.analysis.hold.payload.others.length === 1 ? "" : "s"} were not rendered, so the problem is not copied into them{sc.analysis.hold.payload.paid ? " and no credits were used for them" : ""}. Reject the hero below, or, if the finding is a false alarm, continue.</div>
                  <input type="hidden" name="scene" value={sc.id} />
                  <label><input type="checkbox" name="checked" value="yes" required /> I looked at the hero result and the finding is a false alarm{sc.analysis.hold.payload.paid ? ` (continuing uses up to ${sc.analysis.hold.payload.others.length} paid credit${sc.analysis.hold.payload.others.length === 1 ? "" : "s"})` : ""}</label>
                  <div><button className="ds-btn">Render the other angles</button></div>
                </form>}
                {dl && typeof dl !== "string" && <div className="ds-note" style={{ display: "grid", gap: 6 }}>
                  <div><b>{dl.name}</b> · {dl.photos.length} photos · {dl.permitted ? <>Photoroom permission recorded ({dl.evidence})</> : <b>no recorded permission to send these photos to Photoroom: record it on the prospect page first</b>}</div>
                  {dl.permitted && <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                    <form action={previewGallery}><input type="hidden" name="scene" value={sc.id} /><button className="ds-btn">Free preview (watermarked)</button></form>
                    {da && <form action={runDemonstration} className="row" style={{ gap: 6, alignItems: "center" }}><input type="hidden" name="scene" value={sc.id} />
                      <label className="small"><input type="checkbox" name="checked" value="yes" required /> preview checked</label>
                      <button className="ds-btn primary" disabled={!demoStarted}>Paid demonstration ({dl.photos.length} credits)</button></form>}
                  </div>}
                </div>}
                {conf && <div className="muted">Confirmed {conf.corrected ? <b>with a different environment</b> : "as suggested"}: {envName(sc.collection, sc.variant)}{sc.weather ? ` (${sc.weather})` : ""} · by {conf.by}{conf.seconds != null ? ` in ${conf.seconds} s` : ""} · {conf.photos.length} photos</div>}
              </div>
              <form action={confirmGallery} style={{ display: "grid", gap: 10 }}>
                <input type="hidden" name="scene" value={sc.id} /><input type="hidden" name="opened_at" value={now} />
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(170px, 1fr))", gap: 10 }}>
                  {sc.photo_ids.map((pid) => {
                    const p = photos.get(pid); const rv = ch?.review?.find((r) => r.photoId === pid), hard = ch?.excluded?.find((r) => r.photoId === pid);
                    const inConf = conf?.photos.includes(pid);
                    return (<div key={pid} className="small" style={{ opacity: hard ? 0.55 : 1 }}>
                      {p && <a href={img(p.original_path, 2400)} target="_blank"><img loading="lazy" decoding="async" src={img(p.original_path, 360)} alt="" style={{ width: "100%", borderRadius: 6 }} /></a>}
                      <div className="muted">{p ? nice(p.original_name).slice(0, 40) : pid}</div>
                      {hard ? <div className="ds-note bad">Left out: {hard.why}</div>
                        : rv ? <label className="ds-note"><input type="checkbox" name="include" value={pid} defaultChecked={!!inConf} /> Include — AutoScene was unsure: {rv.why}</label>
                        : <div className="muted">Included</div>}
                    </div>);
                  })}
                </div>
                <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                  <select name="env" defaultValue={(() => { const pref = (sc.analysis as { preferred?: string }).preferred; if (!pref || pref === sc.collection) return `${sc.collection}/${sc.variant}`; const v = envs.find(([c]) => c === pref); return v ? `${v[0]}/${v[1]}` : `${sc.collection}/${sc.variant}`; })()}>
                    {envs.map(([c, v]) => <option key={`${c}/${v}`} value={`${c}/${v}`}>{envName(c, v)}{isLaunch(c) ? "" : " (in development)"}</option>)}
                  </select>
                  <select name="weather" defaultValue={sc.weather ?? ""}><option value="">Weather (outdoor only)</option><option value="sun">Sun</option><option value="overcast">Overcast</option></select>
                  <button className="ds-btn primary" type="submit">{conf ? "Confirm again" : "Confirm environment"}</button>
                  <span className="muted small">Confirming renders nothing; it unlocks rendering for this gallery.</span>
                </div>
              </form>
              {groups.map((g) => {
                const gv = vs.filter((v) => v.params.expId === g || v.params.expId.startsWith(g + "-"));
                if (!gv.length) return null;
                const paid = gv.some((v) => !v.sandbox);
                return (<details key={g} open={paid}>
                  <summary className="small"><b>{paid ? "Full resolution (paid)" : "Sandbox test (watermarked)"}</b> · {envName(gv[0].params.collection, gv[0].params.variant)}{gv.some((v) => v.params.guidance) ? " · hero guidance" : ""} · {gv.length} photos <span className="muted">({g})</span></summary>
                  <div style={{ display: "grid", gap: 14, marginTop: 10 }}>{gv.map((v) => {
                    const p = photos.get(v.photo_id); const anchor = `v${v.id.slice(0, 8)}`;
                    const flags = (v.checks.flags ?? []).filter((f) => f.code !== "sandbox_watermark" && f.code !== "needs_owner_approval");
                    return (<div key={v.id} id={anchor} style={{ display: "grid", gridTemplateColumns: "1fr 1fr 260px", gap: 10, alignItems: "start" }}>
                      {p && <a href={img(p.original_path, 4000)} target="_blank"><img loading="lazy" decoding="async" src={img(p.original_path, 640)} alt="original" style={{ width: "100%", borderRadius: 6 }} /></a>}
                      <a href={img(v.path, 4000)} target="_blank" style={{ position: "relative", display: "block" }}><img loading="lazy" decoding="async" src={img(v.path, 640)} alt="result" style={{ width: "100%", borderRadius: 6, display: "block" }} />
                        {flags.flatMap((f) => f.boxes ?? []).map((b, i) => <span key={i} title="Marked by the automatic check" style={{ position: "absolute", left: `${b[0] * 100}%`, top: `${b[1] * 100}%`, width: `${(b[2] - b[0]) * 100}%`, height: `${(b[3] - b[1]) * 100}%`, border: "3px solid #e5484d", borderRadius: 4, boxShadow: "0 0 0 2px #fff" }} />)}</a>
                      <div className="small" style={{ display: "grid", gap: 6 }}>
                        <div>{p ? nice(p.original_name).slice(0, 48) : ""}</div>
                        <div className="muted">{v.sandbox ? "Sandbox" : `Paid · ${v.params.credits ?? 1} credit`} · {v.params.ms ? `${(v.params.ms / 1000).toFixed(1)} s` : ""}{v.checks.preservation ? ` · vehicle pixels changed ${(v.checks.preservation.changedShare * 100).toFixed(1)}%` : ""}</div>
                        {v.checks.autoVerdict === "auto_rejected" && <div className="ds-note bad">Automatically rejected</div>}
                        {flags.map((f, i) => <div key={i} className={`ds-note ${f.severity === "critical" ? "bad" : ""}`}>{f.label}</div>)}
                        {v.verdict ? <div className={`ds-chip ${v.verdict === "acceptable" ? "ok" : "bad"}`}>Your review: {v.verdict.replace("_", " ")}</div> :
                          <form action={reviewSceneResult} style={{ display: "grid", gap: 4 }}>
                            <input type="hidden" name="version" value={v.id} /><input type="hidden" name="opened_at" value={now} /><input type="hidden" name="anchor" value={anchor} />
                            <details><summary className="muted">What is wrong (if anything)</summary>{FLAWS.map(([k, label]) => <label key={k} style={{ display: "block" }}><input type="checkbox" name="flaw" value={k} /> {label}</label>)}</details>
                            <input name="note" placeholder="Note (optional)" />
                            {flags.some((f) => f.severity === "critical") && <label><input type="checkbox" name="flags_checked" value="yes" /> I checked the flagged area</label>}
                            <div className="row" style={{ gap: 4 }}>
                              <button className="ds-btn" name="verdict" value="acceptable">{v.sandbox ? "Looks right (test)" : "Approve"}</button>
                              <button className="ds-btn" name="verdict" value="needs_correction">Needs correction</button>
                              <button className="ds-btn" name="verdict" value="unacceptable">Reject</button>
                            </div>
                          </form>}
                      </div>
                    </div>);
                  })}</div>
                </details>);
              })}
            </div>
          </section>);
      })}
      {!scenes.length && <p className="muted">No vehicle galleries analysed yet.</p>}
    </div>
  );
}
