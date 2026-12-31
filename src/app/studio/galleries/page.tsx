import Link from "next/link";
import { db } from "@/lib/db";
import { checkGallery, galleries, galleryInteriors, galleryItems } from "@/lib/photo/gallery";
import { CONFIDENT, SHOT_LABELS, SHOT_TYPES } from "@/lib/photo/classify";
import { Badge, Card, Empty, Page, Pager, pageOf } from "../../ui";
import { applyReviewedLabels, harmonizeGallery, prepareExteriorValidation, prepareGalleryTest, prepareInteriorBatch, renderInteriors, setConsistentEnvironment, setShotTypes, triageAll } from "../actions";
import { TRIAGE_LABEL, type TriageDecision } from "@/lib/photo/triage";

export const dynamic = "force-dynamic";

const STUDIOS = ["soft-gray-booth", "bright-white-studio", "charcoal-studio", "warm-concrete-loft"];

/** Complete vehicle sets: every angle of one vehicle side by side in one studio, with the consistency check. */
export default async function Galleries({ searchParams }: { searchParams: Promise<{ studio?: string; v?: string; page?: string; q?: string; tools?: string }> }) {
  const sp = await searchParams;
  if (!sp.tools && (await (await import("@/lib/ui-mode")).isV2())) return <Completed />;
  const studio = STUDIOS.includes(sp.studio ?? "") ? sp.studio! : "soft-gray-booth";
  const version = sp.v ? Number(sp.v) : null;
  const d = await db();
  const allTags = await galleries(d);
  // Long libraries are shown a page at a time (each set renders every photo), with a name filter to find one vehicle.
  const q = (sp.q ?? "").trim().toLowerCase();
  const matching = q ? allTags.filter((t) => t.slice(8).replace(/-/g, " ").includes(q)) : allTags;
  const SIZE = 8;
  const pages = Math.max(1, Math.ceil(matching.length / SIZE));
  const page = pageOf(sp.page, pages);
  const tags = matching.slice((page - 1) * SIZE, page * SIZE);
  const base = (p: number) => `?studio=${studio}${version ? `&v=${version}` : ""}${q ? `&q=${encodeURIComponent(q)}` : ""}&page=${p}`;
  const consistent = (await d.query<{ value: { consistent_environment?: boolean } }>("SELECT value FROM app_settings WHERE key = 'triage'"))[0]?.value.consistent_environment !== false;
  const tri = await d.query<{ decision: string | null; n: number }>("SELECT triage->>'decision' decision, count(*)::int n FROM photos GROUP BY 1 ORDER BY 2 DESC");
  return (
    <Page title="Complete vehicle sets" sub="Every exterior angle and interior view of the same vehicle in one studio. Exteriors keep the floor, horizon, camera-height impression, framing and shadow consistent; interiors keep every vehicle pixel and only show the same studio through the glass and openings.">
      <Card title="Inventory triage: what each photo needs ($0, local)">
        <p className="small">{tri.map((t) => `${t.decision ? TRIAGE_LABEL[t.decision as TriageDecision] : "Not triaged yet"}: ${t.n}`).join(" · ")}</p>
        <p className="small muted">Photos marked "already suitable", "no outside background" or "new photo needed" are never put in an editing batch. Uncertain photos go to a person.</p>
        <p className="small">One consistent environment for the whole inventory: <b>{consistent ? "on" : "off"}</b> {consistent ? "(photos that already have a good studio background are still re-done in the selected studio)" : "(photos that already have a suitable studio background are left as they are)"}</p>
        <form action={setConsistentEnvironment} style={{ display: "inline" }}><input type="hidden" name="on" value={consistent ? "no" : "yes"} /><button>{consistent ? "Turn off: keep suitable backgrounds" : "Turn on: one environment for all"}</button></form>{" "}
        <form action={triageAll} style={{ display: "inline" }}><button>Triage all photos again ($0)</button></form>
      </Card>
      <Card title="Independent exterior validation set">
        <p className="small">100 standard exteriors of 27 different vehicles, never used for tuning (at most 10 per vehicle). Preparing applies the by-eye photo types and makes batches that wait for your approval; nothing is sent until you approve.</p>
        <form action={prepareExteriorValidation}><button>Prepare exterior validation batches (approval needed)</button></form>
        <p className="small" style={{ marginTop: 8 }}>Outdoor used-car set: 97 exteriors of 64 everyday vehicles on streets and parking lots (sun, shade, other cars), never used for tuning.</p>
        <form action={prepareExteriorValidation}><input type="hidden" name="set" value="outdoor" /><button>Prepare outdoor validation batches (approval needed)</button></form>
      </Card>
      <p className="small">Studio: {STUDIOS.map((s) => <Link key={s} href={`?studio=${s}${version ? `&v=${version}` : ""}`} style={{ marginRight: 10, fontWeight: s === studio ? 700 : 400 }}>{s}</Link>)}
        {" · "}Version: <Link href={`?studio=${studio}`}>newest</Link>{[5, 6].map((v) => <Link key={v} href={`?studio=${studio}&v=${v}`} style={{ marginLeft: 8 }}>v{v}</Link>)}</p>
      <form className="row small" style={{ gap: 8, margin: "8px 0" }}>
        <input type="hidden" name="studio" value={studio} />{version ? <input type="hidden" name="v" value={version} /> : null}
        <input name="q" defaultValue={sp.q ?? ""} placeholder="Find a vehicle set" aria-label="Find a vehicle set" />
        <button>Find</button>{q && <Link href={`?studio=${studio}${version ? `&v=${version}` : ""}`}>Clear</Link>}
      </form>
      <Pager page={page} pages={pages} total={matching.length} size={SIZE} href={base} noun="vehicle sets" />
      {!tags.length && <Empty>{q ? "No vehicle set matches that name." : "No complete sets in the library yet."}</Empty>}
      {await Promise.all(tags.map(async (t) => {
        const items = await galleryItems(d, t, studio, version);
        const checks = checkGallery(items);
        const inter = await galleryInteriors(d, t, studio);
        const unconfirmed = inter.filter((i) => i.source !== "manual");
        const ready = inter.filter((i) => i.source === "manual" && i.shotType && i.shotType !== "exterior");
        return (
          <Card key={t} title={`${t.replace("gallery:", "")} · ${items.length} angle(s)`}>
            <form action={harmonizeGallery} className="small" style={{ marginBottom: 6 }}><input type="hidden" name="tag" value={t} /><input type="hidden" name="studio" value={studio} />
              <button title="Local, $0: same studio horizon height for every angle (75% toward the set's median; part of each camera's own height is kept)">Harmonize this set in {studio} ($0)</button></form>
            {unconfirmed.length + items.filter((i) => (i as { source?: string }).source !== "manual").length > 0 && <form action={applyReviewedLabels} className="small" style={{ marginBottom: 6 }}><input type="hidden" name="gallery" value={t.replace("gallery:", "")} />
              <button title="Uses the photo types reviewed by eye for the test library (fixtures/holdout-sets.json); unlabelled photos stay for you">Apply reviewed photo types (test galleries)</button></form>}
            <form action={prepareGalleryTest} className="small" style={{ marginBottom: 6 }}><input type="hidden" name="gallery" value={t.replace("gallery:", "")} />
              <button title="Two batches waiting for your approval: exterior + mixed views (full pipeline) and interior views that can show outside surroundings. Close-ups are never sent.">Prepare complete-gallery test batches</button></form>
            <ul className="small">{checks.map((c) => <li key={c.code}><Badge tone={c.severity === "warning" ? "warn" : "ok"}>{c.severity}</Badge> {c.text}</li>)}</ul>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", gap: 8 }}>
              {items.map((i) => (
                <div key={i.photoId} className="small">
                  {i.path ? <a href={`/api/files/${i.path}`}><img loading="lazy" decoding="async" src={`/api/files/${i.path}?w=520`} alt={i.angle} style={{ width: "100%" }} /></a>
                    : <div className="muted" style={{ aspectRatio: "4/3", display: "grid", placeItems: "center", background: "#eee" }}>not rendered yet</div>}
                  <div><Link href={`/studio/photos/${i.photoId}`}>{i.angle}</Link>{i.sandbox && " · sandbox"}{i.shadowStyle && ` · ${i.shadowStyle}`}</div>
                  {i.m && <div className="muted">width {Math.round(i.m.width * 100)}% · height {Math.round(i.m.height * 100)}% · floor at {Math.round(i.m.ground * 100)}% · horizon {Math.round(i.m.horizon * 100)}%</div>}
                </div>))}
            </div>
            {inter.length > 0 && (<>
              <h3 style={{ marginTop: 14 }}>Interior, engine, cargo and details · {inter.length} photo(s)</h3>
              {unconfirmed.length > 0 && (
                <form action={setShotTypes} className="small" style={{ margin: "6px 0" }}>
                  <input type="hidden" name="tag" value={t} />
                  <p>{unconfirmed.length} photo type(s) are AutoStudio's suggestions. Nothing is processed until you confirm them (a wrong type could send an interior through the exterior process).</p>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", gap: 8 }}>
                    {unconfirmed.map((i) => (
                      <label key={i.photoId} className="small" style={{ display: "block" }}>
                        <img loading="lazy" decoding="async" src={`/api/files/${i.originalPath}?w=360`} alt="" style={{ width: "100%" }} />
                        <Link href={`/studio/photos/${i.photoId}`}>{i.name.slice(0, 48)}</Link><br />
                        <select name={`type:${i.photoId}`} defaultValue={i.shotType ?? "exterior"}>{SHOT_TYPES.map((x) => <option key={x} value={x}>{SHOT_LABELS[x]}</option>)}</select>
                        <span className="muted"> {Math.round((i.confidence ?? 0) * 100)}%{(i.confidence ?? 0) < CONFIDENT ? " · check" : ""}</span>
                      </label>))}
                  </div>
                  <button style={{ marginTop: 6 }}>Confirm these photo types</button>
                </form>)}
              {ready.length > 0 && (
                <div className="row small" style={{ gap: 8, flexWrap: "wrap", margin: "6px 0" }}>
                  <form action={prepareInteriorBatch}>{ready.map((i) => <input key={i.photoId} type="hidden" name="photo" value={i.photoId} />)}
                    <button title="Creates a batch that waits for your approval: two outlines per interior photo (Photoroom sandbox, free). Close-ups are included but never edited.">Prepare interior outline batch for approval</button></form>
                  <form action={renderInteriors}><input type="hidden" name="tag" value={t} /><input type="hidden" name="studio" value={studio} />
                    <button title="Local, $0: uses outlines already received">Render interiors in {studio} ($0)</button></form>
                </div>)}
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", gap: 8 }}>
                {inter.filter((i) => i.source === "manual").map((i) => (
                  <div key={i.photoId} className="small">
                    {i.path ? <a href={`/api/files/${i.path}`}><img loading="lazy" decoding="async" src={`/api/files/${i.path}?w=520`} alt={i.name} style={{ width: "100%" }} /></a>
                      : <img loading="lazy" decoding="async" src={`/api/files/${i.originalPath}?w=520`} alt={i.name} style={{ width: "100%", opacity: 0.6 }} title="Original (no interior result yet)" />}
                    <div><Link href={`/studio/photos/${i.photoId}`}>{SHOT_LABELS[i.shotType as keyof typeof SHOT_LABELS] ?? i.shotType}</Link>
                      {i.verdict && <> · <Badge tone={i.verdict === "unchanged" ? "ok" : i.verdict === "failed_preservation" ? "bad" : "warn"}>{i.verdict}</Badge></>}</div>
                    {i.outsideShare !== null && <div className="muted">replaced {Math.round(i.outsideShare * 1000) / 10}% (surroundings only){i.flags.length ? ` · ${i.flags.join(", ")}` : ""}</div>}
                  </div>))}
              </div>
            </>)}
          </Card>);
      }))}
      <Pager page={page} pages={pages} total={matching.length} size={SIZE} href={base} noun="vehicle sets" />
    </Page>);
}

/** New interface: finished vehicles (every result decided, at least one approved), ready to export or deliver. */
async function Completed() {
  const { reviewQueue } = await import("@/lib/review-queue");
  const rows = (await reviewQueue(await db())).filter((r) => r.pending === 0 && r.approved > 0);
  const groups = new Map<string, typeof rows>();
  for (const r of rows) { const k = r.dealer ?? "Sample and test photography"; groups.set(k, [...(groups.get(k) ?? []), r]); }
  return (
    <>
      <div className="ds-head"><div><h1>Completed jobs</h1><p>Vehicles you have fully reviewed. Downloads contain approved, unwatermarked photographs only.</p></div></div>
      {rows.length === 0 && <div className="ds-panel"><ul className="ds-rows"><li className="ds-empty">No completed vehicles yet. Finish reviewing a vehicle and it appears here.</li></ul></div>}
      {[...groups.entries()].map(([dealer, list]) => (
        <section key={dealer} className="ds-panel">
          <div className="ds-panel-head"><h2>{dealer}</h2>{list[0].clientId ? <a className="small" href={`/api/clients/${list[0].clientId}/inventory-zip`}>Download whole inventory</a> : <span />}</div>
          <table className="ds-table"><thead><tr><th>Vehicle</th><th>Approved</th><th>Rejected</th><th /></tr></thead><tbody>{list.map((r) => (
            <tr key={r.tag}><td style={{ textTransform: "capitalize" }}><Link href={`/studio/workspace?tag=${encodeURIComponent(r.tag)}`}>{r.vehicle}</Link></td><td>{r.approved} of {r.processed}</td><td>{r.rejected || "—"}</td>
              <td style={{ textAlign: "right" }}><a className="btn" href={`/api/studio/gallery-zip?tag=${encodeURIComponent(r.tag)}&which=approved`}>Download approved</a></td></tr>))}</tbody></table>
        </section>))}
      <p className="small muted"><Link href="/studio/galleries?tools=1">Complete vehicle sets and inventory triage (testing tools)</Link></p>
    </>
  );
}
