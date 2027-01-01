// Showroom concept test: the same original photos in each of the six concepts, next to the earlier AutoStudio result.
// Free sandbox experiments (watermarked): never deliverable and never shown as finished work. Your verdicts are
// recorded with the result (and, for problems, in the failure library AutoLearn reads).
import Link from "next/link";
import { db } from "@/lib/db";
import { CONCEPTS } from "@/lib/photo/concepts";
import { FLAWS } from "@/lib/photo/flaws";
import { reviewSceneResult } from "../autoscene/actions";

export const dynamic = "force-dynamic";
type V = { id: string; photo_id: string; path: string; sandbox: boolean; created_at: string; exp: string; collection: string; variant: string; auto: string | null;
  flags: { code: string; severity: string; label: string; boxes?: number[][] }[] | null; changed: number | null; verdict: string | null };
const img = (p: string, w?: number) => `/api/files/${p}${w ? `?w=${w}` : ""}`;

export default async function Concepts({ searchParams }: { searchParams: Promise<{ round?: string; compare?: string; msg?: string; err?: string }> }) {
  const sp = await searchParams;
  const round = (sp.round ?? "r1").replace(/[^a-z0-9]/gi, "");
  const d = await db();
  const vs = await d.query<V>(`SELECT v.id, v.photo_id, v.path, v.sandbox, v.created_at::text, v.params->>'expId' exp, v.params->>'collection' collection, v.params->>'variant' variant,
      v.checks->>'autoVerdict' auto, v.checks->'flags' flags, (v.checks->'preservation'->>'changedShare')::float changed, r.verdict
    FROM photo_versions v LEFT JOIN LATERAL (SELECT verdict FROM version_reviews WHERE version_id = v.id ORDER BY created_at DESC LIMIT 1) r ON true
    WHERE v.provider = 'autoscene' AND v.params->>'expId' LIKE $1 ORDER BY v.created_at`, [`concept-${round}-%`]);
  const photoIds = [...new Set(vs.map((v) => v.photo_id))];
  const queued = await d.query<{ photo: string; exp: string; status: string; err: string | null }>(
    `SELECT payload->>'photoId' photo, payload->>'expId' exp, status, last_error err FROM jobs WHERE kind = 'photo.scene_render' AND payload->>'expId' LIKE $1 AND status IN ('queued', 'running', 'failed')`, [`concept-${round}-%`]);
  for (const q of queued) if (!photoIds.includes(q.photo)) photoIds.push(q.photo);
  const photos = new Map((await d.query<{ id: string; original_name: string; original_path: string }>("SELECT id, original_name, original_path FROM photos WHERE id = ANY($1::uuid[])", [photoIds])).map((p) => [p.id, p]));
  const prev = new Map((await d.query<{ photo_id: string; path: string; collection: string; variant: string; sandbox: boolean; verdict: string | null }>(
    `SELECT DISTINCT ON (v.photo_id) v.photo_id, v.path, v.params->>'collection' collection, v.params->>'variant' variant, v.sandbox, r.verdict FROM photo_versions v
     LEFT JOIN LATERAL (SELECT verdict FROM version_reviews WHERE version_id = v.id ORDER BY created_at DESC LIMIT 1) r ON true
     WHERE v.provider = 'autoscene' AND v.photo_id = ANY($1::uuid[]) AND v.params->>'collection' IN ('showroom', 'charcoal') AND COALESCE(v.params->>'expId', '') NOT LIKE 'concept-%'
     ORDER BY v.photo_id, (r.verdict = 'acceptable') DESC NULLS LAST, v.sandbox, v.created_at DESC`, [photoIds])).map((p) => [p.photo_id, p]));
  const back = `/studio/concepts?round=${round}`;
  const cmp = sp.compare ? vs.find((v) => v.id === sp.compare) : undefined;
  const flagsOf = (v: V) => (v.flags ?? []).filter((f) => f.code !== "sandbox_watermark" && f.code !== "needs_owner_approval");
  const done = vs.length, total = photoIds.length * CONCEPTS.length;
  const pending = queued.filter((q) => q.status !== "failed").length, failed = queued.filter((q) => q.status === "failed");

  if (cmp) {
    const p = photos.get(cmp.photo_id)!; const c = CONCEPTS.find((x) => cmp.exp.endsWith(`-${x.key}`));
    const pv = prev.get(cmp.photo_id);
    return (<>
      <p className="small"><Link href={back}>← All concept results</Link></p>
      <div className="ds-head"><div><h1>{c?.name ?? cmp.exp}</h1><p>{p.original_name.replace(/\.\w+$/, "")} · free sandbox test (watermarked) · vehicle pixels changed {cmp.changed == null ? "—" : `${(cmp.changed * 100).toFixed(1)}%`}</p></div></div>
      <div style={{ display: "grid", gap: 14 }}>
        {[["Original photograph", p.original_path], ["New concept result", cmp.path], ...(pv ? [[`Earlier AutoStudio result (${pv.collection} · ${pv.variant}${pv.sandbox ? ", sandbox" : ""})`, pv.path]] : [])].map(([t, path]) => (
          <figure key={t} style={{ margin: 0 }}><figcaption className="small" style={{ marginBottom: 6 }}><b>{t}</b> · <a href={img(path)} target="_blank">open at full resolution</a></figcaption>
            <a href={img(path)} target="_blank"><img src={img(path, 2400)} alt={t} style={{ width: "100%", borderRadius: 8, display: "block" }} /></a></figure>))}
      </div>
    </>);
  }

  return (<>
    <p className="small"><Link href="/studio/testing">← Studio testing tools</Link></p>
    <div className="ds-head"><div><h1>Showroom concept test</h1><p>The same original photographs in each of the six approved concepts, next to the earlier AutoStudio result. Free sandbox tests: watermarked, never delivered. Click any image for the full-resolution comparison.</p></div></div>
    {sp.err ? <div className="ds-note bad">{sp.err}</div> : sp.msg ? <div className="ds-note ok">{sp.msg}</div> : null}
    <div className="small" style={{ margin: "8px 0 14px" }}><div className="ds-progress"><span style={{ width: `${total ? Math.round(done / total * 100) : 0}%` }} /></div>
      {done} of {total} results ready{pending ? ` · ${pending} still being made (the page updates by itself)` : ""}{failed.length ? ` · ${failed.length} stopped: ${failed[0].err ?? ""}` : ""}</div>
    {pending > 0 && <meta httpEquiv="refresh" content="20" />}
    {photoIds.map((pid) => {
      const p = photos.get(pid); if (!p) return null; const pv = prev.get(pid);
      return (<section key={pid} className="ds-panel" style={{ padding: 16, marginBottom: 16 }}>
        <h2 style={{ margin: "0 0 10px" }}>{p.original_name.replace(/\.\w+$/, "")}</h2>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: 12 }}>
          <figure style={{ margin: 0 }}><a href={img(p.original_path)} target="_blank"><img loading="lazy" decoding="async" src={img(p.original_path, 640)} alt="original" style={{ width: "100%", borderRadius: 6 }} /></a>
            <figcaption className="small"><b>Original</b></figcaption></figure>
          <figure style={{ margin: 0 }}>{pv ? <a href={img(pv.path)} target="_blank"><img loading="lazy" decoding="async" src={img(pv.path, 640)} alt="earlier result" style={{ width: "100%", borderRadius: 6 }} /></a> : <div className="ds-empty" style={{ aspectRatio: "4 / 3" }}>No earlier result</div>}
            <figcaption className="small"><b>Earlier AutoStudio</b>{pv ? ` · ${pv.collection === "charcoal" ? "Charcoal" : "Showroom"} ${pv.variant}${pv.sandbox ? " (sandbox)" : ""}` : ""}</figcaption></figure>
          {CONCEPTS.map((c) => {
            const v = [...vs].reverse().find((x) => x.photo_id === pid && x.exp === `concept-${round}-${c.key}`);
            const fl = v ? flagsOf(v) : [];
            return (<figure key={c.key} style={{ margin: 0, display: "grid", gap: 4, alignContent: "start" }}>
              {v ? <Link href={`${back}&compare=${v.id}`} style={{ position: "relative", display: "block" }}><img loading="lazy" decoding="async" src={img(v.path, 640)} alt={c.name} style={{ width: "100%", borderRadius: 6, display: "block" }} />
                {fl.flatMap((f) => f.boxes ?? []).map((b, i) => <span key={i} style={{ position: "absolute", left: `${b[0] * 100}%`, top: `${b[1] * 100}%`, width: `${(b[2] - b[0]) * 100}%`, height: `${(b[3] - b[1]) * 100}%`, border: "2px solid #e5484d", borderRadius: 3 }} />)}</Link>
                : <div className="ds-empty" style={{ aspectRatio: "4 / 3", display: "grid", placeItems: "center" }}>being made…</div>}
              <figcaption className="small"><b>{c.key.toUpperCase()} {c.name}</b>{v?.changed != null ? ` · car pixels changed ${(v.changed * 100).toFixed(1)}%` : ""}</figcaption>
              {v?.auto === "auto_rejected" && <span className="ds-pill bad" style={{ justifySelf: "start" }}>failed the automatic check</span>}
              {fl.map((f, i) => <span key={i} className={`ds-pill ${f.severity === "critical" ? "bad" : "warn"}`} style={{ justifySelf: "start" }}>{f.label}</span>)}
              {v && (v.verdict ? <span className={`ds-pill ${v.verdict === "acceptable" ? "ok" : "bad"}`} style={{ justifySelf: "start" }}>Your verdict: {v.verdict === "acceptable" ? "natural" : v.verdict === "needs_correction" ? "close, needs work" : "not right"}</span>
                : <form action={reviewSceneResult} style={{ display: "grid", gap: 4 }}>
                  <input type="hidden" name="version" value={v.id} /><input type="hidden" name="back" value={back} /><input type="hidden" name="opened_at" value={Date.now()} />
                  <details><summary className="small muted">What is wrong (optional)</summary>{FLAWS.map(([k, label]) => <label key={k} className="small" style={{ display: "block" }}><input type="checkbox" name="flaw" value={k} /> {label}</label>)}<input name="note" placeholder="Note" style={{ width: "100%" }} /></details>
                  <div className="row" style={{ gap: 4, flexWrap: "wrap" }}><button name="verdict" value="acceptable">Natural</button><button name="verdict" value="needs_correction">Close</button><button name="verdict" value="unacceptable">Not right</button></div>
                </form>)}
            </figure>);
          })}
        </div>
      </section>);
    })}
    {!photoIds.length && <div className="ds-panel" style={{ padding: 18 }}>No concept test has been run yet.</div>}
  </>);
}
