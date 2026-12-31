// Studio workspace (new interface): one vehicle gallery at a time, one large photograph, a filmstrip, the
// environment versions of that photo, quality findings and review actions. Thumbnails are cached small images; the
// full-resolution file is only loaded when you open it.
import Link from "next/link";
import { db } from "@/lib/db";
import { simpleGallery } from "@/lib/photo/simple";
import { SIMPLE_BACKGROUNDS } from "@/lib/jobs/photo-handlers";
import { ENV } from "@/lib/photo/environments";
import { composeSixForGallery } from "../../environment-actions";
import { reviewMany, reviewOne } from "./actions";
import { Keys, StripFocus, View } from "./client";
import { FLAWS } from "@/lib/photo/flaws";
import { nextPendingGallery, reviewQueue } from "@/lib/review-queue";

export const dynamic = "force-dynamic";

type Flag = { code?: string; severity?: string; label?: string; boxes?: number[][] };
const img = (p: string, w: number) => `/api/files/${p}?w=${w}`;
/** "2018 Honda City Hybrid (12).jpg" -> "Photo 12": the gallery name is already the page title */
const short = (n: string) => { const m = n.match(/\((\d+)\)\.\w+$/); return m ? `Photo ${m[1]}` : n.replace(/\.\w+$/, ""); };
const bgName = (bg: string | null, provider: string) => {
  if (provider === "original-unchanged") return "Original (unchanged)";
  if (bg && ENV[bg]) return ENV[bg].name;
  if (bg && SIMPLE_BACKGROUNDS[bg]) return SIMPLE_BACKGROUNDS[bg].name;
  return (bg ?? provider).replace(/^env:/, "").replace(/[-_]/g, " ").replace(/^\w/, (c) => c.toUpperCase());
};

export default async function Workspace({ searchParams }: { searchParams: Promise<{ tag?: string; photo?: string; v?: string; bulk?: string; msg?: string; err?: string; library?: string }> }) {
  const sp = await searchParams;
  const d = await db();
  const galleries = await d.query<{ t: string; n: number; client: string | null; last: string }>(
    `SELECT t, count(*)::int n, max(x.name) client, max(p.created_at) last FROM (SELECT unnest(tags) t, client_id, authorization_basis, created_at FROM photos) p
       LEFT JOIN clients c ON c.id = p.client_id LEFT JOIN dealerships x ON x.id = c.dealership_id
     WHERE t LIKE 'gallery:%' GROUP BY t HAVING $1 OR bool_or(p.client_id IS NOT NULL OR p.authorization_basis <> 'test_image') OR $2 = t
     ORDER BY max(p.created_at) DESC LIMIT 200`, [sp.library === "1", sp.tag ?? ""]);
  const tag = /^gallery:[a-z0-9-]+$/.test(sp.tag ?? "") ? sp.tag! : galleries[0]?.t ?? "";
  const rows = tag ? await simpleGallery(d, tag) : [];
  const busy = new Set((tag ? await d.query<{ id: string }>(`SELECT DISTINCT payload->>'photoId' id FROM jobs WHERE status IN ('queued', 'running') AND payload->>'photoId' = ANY($1::text[])`,
    [rows.map((r) => r.id)]) : []).map((r) => r.id));
  const state = (r: (typeof rows)[number]) => r.verdict === "acceptable" ? "ok" : r.verdict === "unacceptable" ? "bad" : r.verdict === "needs_correction" ? "warn" : busy.has(r.id) ? "run" : r.path ? "" : "none";
  const label = (s: string) => ({ ok: "approved", bad: "rejected", warn: "needs correction", run: "processing", "": "awaiting review", none: "not processed" } as Record<string, string>)[s];
  const counts = rows.reduce((a, r) => { const s = state(r); a[s] = (a[s] ?? 0) + 1; return a; }, {} as Record<string, number>);
  const q = (extra: Record<string, string | undefined>) => "/studio/workspace?" + new URLSearchParams(Object.entries({ tag, ...extra }).filter(([, v]) => v) as [string, string][]).toString();
  const note = sp.err ? <div className="ds-note bad">{sp.err}</div> : sp.msg ? <div className="ds-note ok">{sp.msg}</div> : null;
  const gname = tag ? tag.slice(8).replace(/-/g, " ") : "";
  const clientRow = tag ? (await d.query<{ id: string; name: string }>(
    "SELECT c.id, x.name FROM photos p JOIN clients c ON c.id = p.client_id JOIN dealerships x ON x.id = c.dealership_id WHERE $1 = ANY(p.tags) LIMIT 1", [tag]))[0] : undefined;

  const GalleryList = (
    <div className="sw-box">
      <h3>Vehicle galleries</h3>
      <ul className="sw-galleries">{galleries.map((g) => (
        <li key={g.t}><Link href={`/studio/workspace?tag=${encodeURIComponent(g.t)}${sp.library === "1" ? "&library=1" : ""}`} className={g.t === tag ? "on" : ""}>
          <span>{g.client ? `${g.client} · ` : ""}{g.t.slice(8).replace(/-/g, " ")}</span><span className="muted">{g.n}</span></Link></li>))}</ul>
      <p className="small" style={{ margin: "10px 0 0" }}>{sp.library === "1" ? <Link href="/studio/workspace">Only my galleries</Link> : <Link href="/studio/workspace?library=1">Include licensed test library</Link>}
        {" · "}<Link href="/studio/simple">Import a gallery</Link></p>
    </div>);

  if (!tag) return (<><div className="ds-head"><div><h1>Studio</h1><p>Import a vehicle gallery to start.</p></div><div className="ds-actions"><Link className="btn primary" href="/studio/simple">Import a gallery</Link></div></div>{GalleryList}</>);

  // ------------------------------------------------------------------ bulk review
  if (sp.bulk === "1") {
    const reviewable = rows.filter((r) => r.version_id && r.path && r.provider !== "original-unchanged");
    return (
      <>
        <div className="ds-head"><div><h1 style={{ textTransform: "capitalize" }}>{gname}</h1><p>Bulk review: select the photographs you have checked, then decide once. Every approval rule still applies to each photo.</p></div>
          <div className="ds-actions"><Link className="btn" href={q({})}>Back to workspace</Link></div></div>
        {note}
        <form action={reviewMany}>
          <input type="hidden" name="tag" value={tag} />
          <div className="sw-bulk">{reviewable.map((r) => (
            <label key={r.id}><input type="checkbox" name="version" value={r.version_id!} defaultChecked={!r.verdict && !r.sandbox} />
              <img src={img(r.path!, 360)} alt={r.name} loading="lazy" decoding="async" />
              <span><i className={`sw-st ${state(r)}`} style={{ display: "inline-block", width: 8, height: 8, borderRadius: "50%", marginRight: 6, background: "var(--faint)" }} />{short(r.name)} · {label(state(r))}{r.sandbox ? " · test" : ""}</span></label>))}</div>
          {reviewable.length === 0 && <div className="empty">No processed photographs in this gallery yet.</div>}
          <div className="ds-panel sw-bulkbar">
            <label className="small"><input type="checkbox" name="components_present" value="yes" /> I checked every selected photograph: all vehicle parts are present and unchanged</label>
            <span style={{ flex: 1 }} />
            <button name="verdict" value="needs_correction">Request correction</button>
            <button name="verdict" value="unacceptable" className="danger">Reject</button>
            <button name="verdict" value="acceptable" className="primary">Approve selected</button>
          </div>
          <p className="small muted">Watermarked sandbox tests can be judged but are never approved for delivery.</p>
        </form>
      </>);
  }

  // ------------------------------------------------------------------ single photo
  const firstOpen = rows.find((r) => r.path && !r.verdict) ?? rows[0];
  const cur = rows.find((r) => r.id === sp.photo) ?? firstOpen;
  const i = rows.findIndex((r) => r.id === cur?.id);
  const prev = i > 0 ? q({ photo: rows[i - 1].id }) : undefined, next = i >= 0 && i < rows.length - 1 ? q({ photo: rows[i + 1].id }) : undefined;
  const nextOpen = rows.slice(i + 1).find((r) => r.path && !r.verdict)?.id;
  const versions = cur ? await d.query<{ id: string; path: string; provider: string; sandbox: boolean; review: string; bg: string | null; checks: { frame?: { ox: number; oy: number; W: number; H: number }; flags?: Flag[]; verdict?: string } | null; created_at: string }>(
    `SELECT DISTINCT ON (COALESCE(params->>'background', provider)) id, path, provider, sandbox, review, params->>'background' bg, checks, created_at
       FROM photo_versions WHERE photo_id = $1 AND path IS NOT NULL AND (path LIKE '%.jpg' OR path LIKE '%.jpeg')
       ORDER BY COALESCE(params->>'background', provider), sandbox, created_at DESC`, [cur.id]) : [];
  const shown = versions.find((v) => v.id === sp.v) ?? versions.find((v) => v.id === cur?.version_id) ?? null;
  const flags = ((shown?.checks?.flags ?? []) as Flag[]).filter((f) => f.code !== "sandbox_watermark" && (f.severity === "critical" || f.severity === "warning"));
  const unc = cur?.uncertainty != null ? Number(cur.uncertainty) : null;
  const findings = [
    ...(shown?.sandbox ? ["Watermarked sandbox test: judge it, it can never be delivered."] : []),
    ...(unc !== null && unc > 0.15 ? [`Photoroom was unsure of the vehicle outline (${unc.toFixed(2)}).`] : []),
    ...((cur?.rf_flags ?? []).length ? ["The independent outline check disagrees with Photoroom."] : []),
    ...flags.map((f) => f.label ?? f.code ?? "check"),
  ];
  const envVersions = versions.filter((v) => v.provider !== "original-unchanged");
  const boxes = ((shown?.checks?.flags ?? []) as Flag[]).flatMap((f) => f.boxes ?? []);
  const critical = ((shown?.checks?.flags ?? []) as Flag[]).some((f) => f.severity === "critical" && f.code !== "sandbox_watermark");
  const nextTag = !nextOpen ? await nextPendingGallery(d, tag) : null;
  const inv = clientRow ? (await reviewQueue(d)).filter((r) => r.dealer === clientRow.name) : [];
  return (
    <>
      <Keys prev={prev} next={next} full={shown ? `/api/files/${shown.path}` : undefined} /><StripFocus />
      <div className="ds-head">
        <div><h1 style={{ textTransform: "capitalize" }}>{gname}</h1>
          <div className="sw-legend" style={{ marginTop: 6 }}>
            <span>{rows.length} photos</span>
            <span><i style={{ background: "var(--ok)" }} />{counts.ok ?? 0} approved</span>
            <span><i />{counts[""] ?? 0} awaiting review</span>
            <span><i style={{ background: "var(--warn)" }} />{counts.warn ?? 0} correction</span>
            <span><i style={{ background: "var(--bad)" }} />{counts.bad ?? 0} rejected</span>
            {(counts.run ?? 0) > 0 && <span><i style={{ background: "var(--info)" }} />{counts.run} processing</span>}
          </div></div>
        <div className="ds-actions">
          <Link className="btn" href={q({ bulk: "1" })}>Bulk review</Link>
          <a className="btn" href={`/api/studio/gallery-zip?tag=${encodeURIComponent(tag)}`}>Download approved</a>
          <Link className="btn primary" href={`/studio/simple?tag=${encodeURIComponent(tag)}`}>Process gallery</Link>
        </div>
      </div>
      {note}
      <div className="sw">
        <div>
          <section className="sw-stage">
            <div className="sw-bar">
              <span className="sw-title">{cur ? short(cur.name) : "No photograph"} <span className="muted small">· {cur?.shot_type ?? "type not set"} · {i + 1} of {rows.length}</span></span>
              {cur && <span className={`badge ${state(cur) === "ok" ? "ok" : state(cur) === "bad" ? "bad" : state(cur) === "warn" ? "warn" : ""}`}>{label(state(cur))}</span>}
              {prev && <Link className="btn" href={prev} aria-label="Previous photo">←</Link>}
              {next && <Link className="btn" href={next} aria-label="Next photo">→</Link>}
              {shown && <a className="btn" href={`/api/files/${shown.path}`} target="_blank" rel="noreferrer">Full resolution</a>}
            </div>
            {cur && <View original={img(cur.original_path, 1600)} edited={shown ? img(shown.path, 1600) : null} aligned={!!shown?.checks?.frame} frame={shown?.checks?.frame ?? null} ow={cur.width} oh={cur.height} boxes={boxes} />}
            <nav className="sw-strip" aria-label="Gallery">{rows.map((r) => (
              <Link key={r.id} href={q({ photo: r.id })} className={r.id === cur?.id ? "on" : ""} title={`${short(r.name)} · ${label(state(r))}`}>
                <img src={img(r.path ?? r.original_path, 240)} alt={r.name} loading="lazy" decoding="async" /><span className={`sw-st ${state(r)}`} /></Link>))}</nav>
          </section>
          <p className="small muted" style={{ marginTop: 8 }}><span className="ds-kbd">A</span> approve · <span className="ds-kbd">C</span> correction · <span className="ds-kbd">R</span> reject · <span className="ds-kbd">←</span> <span className="ds-kbd">→</span> move · <span className="ds-kbd">F</span> full resolution. After each decision the next photograph that needs you opens{nextTag ? ", then the next vehicle" : ""}.</p>
          {inv.length > 1 && <p className="small muted">{clientRow!.name}: {inv.filter((r) => r.pending === 0).length} of {inv.length} vehicles fully reviewed · <Link href="/studio/review">all vehicles</Link></p>}
        </div>

        <aside className="sw-side">
          {cur && shown && shown.provider !== "original-unchanged" && (
            <div className="sw-box">
              <h3>Review</h3>
              <form action={reviewOne} id="sw-review">
                <input type="hidden" name="tag" value={tag} /><input type="hidden" name="photo" value={cur.id} /><input type="hidden" name="version" value={shown.id} />
                <input type="hidden" name="next_photo" value={nextOpen ?? ""} /><input type="hidden" name="opened_at" value={Date.now()} />
                {nextTag && <input type="hidden" name="next_tag" value={nextTag} />}
                <label className="small" style={{ display: "block", marginBottom: 6 }}><input type="checkbox" name="components_present" value="yes" /> All vehicle parts are present and unchanged</label>
                {critical && <label className="small" style={{ display: "block", marginBottom: 10 }}><input type="checkbox" name="flags_checked" value="yes" /> I checked the area marked in red</label>}
                <div className="sw-actions">
                  <button name="verdict" value="acceptable" className="primary">{shown.sandbox ? "Looks right (test)" : "Approve"}</button>
                  <button name="verdict" value="needs_correction">Correction</button>
                  <button name="verdict" value="unacceptable" className="danger">Reject</button>
                </div>
                <details style={{ marginTop: 10 }}><summary className="small">What is wrong? (optional)</summary>
                  <div className="sw-chips">{FLAWS.map(([k, l]) => <label key={k} title={l}><input type="checkbox" name="flaw" value={k} />{l.split(" (")[0]}</label>)}</div>
                  <textarea name="note" rows={2} style={{ width: "100%", marginTop: 8 }} placeholder="Anything else?" /></details>
              </form>
            </div>)}

          <div className="sw-box">
            <h3>Environment</h3>
            {envVersions.length ? <div className="sw-env">{envVersions.map((v) => (
              <Link key={v.id} href={q({ photo: cur!.id, v: v.id })} className={v.id === shown?.id ? "on" : ""} title={bgName(v.bg, v.provider)}>
                <img src={img(v.path, 240)} alt={bgName(v.bg, v.provider)} loading="lazy" decoding="async" />{bgName(v.bg, v.provider)}{v.sandbox ? " · test" : ""}</Link>))}</div>
              : <p className="small muted" style={{ margin: 0 }}>No processed versions of this photograph yet.</p>}
            <form action={composeSixForGallery} style={{ marginTop: 10 }}><input type="hidden" name="gallery" value={tag} /><button style={{ width: "100%" }}>Make all six environments ($0)</button></form>
          </div>

          <div className="sw-box">
            <h3>Quality</h3>
            {findings.length ? <ul className="plain small">{findings.map((f, k) => <li key={k}><span className="badge warn">check</span> {f}</li>)}</ul>
              : <p className="small muted" style={{ margin: 0 }}>{shown ? "No automatic findings on this version." : "Nothing to check yet."}</p>}
            <details style={{ marginTop: 10 }}><summary className="small">Technical details</summary>
              <dl className="sw-kv">
                <dt>Original</dt><dd>{cur?.width} × {cur?.height}</dd>
                {shown && <><dt>Version</dt><dd>{bgName(shown.bg, shown.provider)}</dd><dt>Made by</dt><dd>{shown.provider}</dd>
                  <dt>Created</dt><dd>{new Date(shown.created_at).toLocaleString()}</dd><dt>Status</dt><dd>{shown.review}</dd></>}
                {unc !== null && <><dt>Outline uncertainty</dt><dd>{unc.toFixed(2)}</dd></>}
              </dl>
              {cur && <p className="small" style={{ marginBottom: 0 }}><Link href={`/studio/photos/${cur.id}`}>Photo details and manual outline correction →</Link></p>}
            </details>
          </div>

          <div className="sw-box">
            <h3>Branding</h3>
            {clientRow ? <p className="small" style={{ margin: 0 }}>{clientRow.name}&apos;s logo is added to delivered copies only, never over the vehicle. <Link href={`/clients/${clientRow.id}#branding`}>Brand settings →</Link></p>
              : <p className="small muted" style={{ margin: 0 }}>Not linked to a dealership. <Link href="/portfolio">See branding examples →</Link></p>}
          </div>
          {GalleryList}
        </aside>
      </div>
    </>
  );
}
