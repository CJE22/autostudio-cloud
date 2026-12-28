import Link from "next/link";
import { db } from "@/lib/db";
import { BASES } from "@/lib/photo/library";
import { simpleGallery } from "@/lib/photo/simple";
import { SIMPLE_BACKGROUNDS } from "@/lib/jobs/photo-handlers";
import { prepareSimpleBatch, reviewVersion, setShotType, simpleApplyCorrections, simpleUseOriginal } from "../actions";
import { typeSettled as settledType } from "@/lib/photo/classify";
import { Compare } from "../compare";
import { Badge, Card, Empty, Page } from "../../ui";

export const dynamic = "force-dynamic";

const BASIS_TEXT: Record<string, string> = { own_photos: "My own photos", dealer_written_permission: "Dealer gave written permission",
  dealer_provided_folder: "Dealer provided the folder", test_image: "Licensed test image" };
// Photoroom: 0-0.3 confident, 0.6-1 unsure. On our 31 reviewed exteriors 0.15 separated real outline problems best
// (5 of 9 found, 1 of 22 false); provisional until confirmed on the independent validation batches.
const UNSURE = 0.15;

/** Simple Production Mode: import a gallery, choose a background, process with Photoroom, review, download. */
export default async function SimplePage({ searchParams }: { searchParams: Promise<{ tag?: string; library?: string }> }) {
  const sp = await searchParams;
  const tag = sp.tag ?? "";
  const d = await db();
  const clients = await d.query<{ id: string; name: string }>("SELECT c.id, x.name FROM clients c JOIN dealerships x ON x.id = c.dealership_id WHERE c.status <> 'ended' ORDER BY x.name");
  // your galleries (client or own photos) first; the licensed validation library only on request
  const tags = await d.query<{ t: string; n: number; client: string | null }>(
    `SELECT t, count(*)::int n, max(x.name) client FROM (SELECT unnest(tags) t, client_id, authorization_basis, created_at FROM photos) p
       LEFT JOIN clients c ON c.id = p.client_id LEFT JOIN dealerships x ON x.id = c.dealership_id
     WHERE t LIKE 'gallery:%' GROUP BY t HAVING $1 OR bool_or(p.client_id IS NOT NULL OR p.authorization_basis <> 'test_image') OR $2 = t ORDER BY max(p.created_at) DESC`,
    [sp.library === "1", tag]);
  const rows = /^gallery:[a-z0-9-]+$/.test(tag) ? await simpleGallery(d, tag) : [];
  const ext = rows.filter((r) => r.shot_type === "exterior"), other = rows.filter((r) => r.shot_type !== "exterior");
  const done = rows.filter((r) => r.path), approved = rows.filter((r) => r.verdict === "acceptable");
  const pending = tag ? (await d.query<{ n: number }>(`SELECT count(*)::int n FROM jobs WHERE status IN ('queued','running') AND payload->>'photoId' = ANY($1::text[])`, [rows.map((r) => r.id)]))[0]?.n ?? 0 : 0;
  const back = tag ? `/studio/simple?tag=${encodeURIComponent(tag)}` : "/studio/simple";
  return (
    <Page title="Studio" sub="Import a vehicle gallery, choose a background, process with Photoroom, review and download.">
      <p className="small"><Link href="/studio">Advanced photography tools →</Link></p>
      <div className="grid two">
        <Card title="1. Import a gallery">
          <form action="/api/studio/upload" method="post" encType="multipart/form-data">
            <input type="hidden" name="return" value="/studio/simple" />
            <p className="small">Dealership: <select name="client_id" defaultValue=""><option value="">None (my own or test photos)</option>{clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></p>
            <p className="small">Vehicle (gallery name), e.g. 2019 Honda Accord silver</p>
            <input type="text" name="gallery_name" required placeholder="Gallery name" style={{ width: "100%" }} />
            <p className="small" style={{ marginTop: 6 }}>Photos (JPEG/PNG, several at once, or a ZIP file):</p>
            <input type="file" name="files" multiple accept="image/*,.zip" />
            <p className="small" style={{ marginTop: 6 }}>Or a whole folder: <input type="file" name="files" multiple {...{ webkitdirectory: "" }} /></p>
            <p className="small" style={{ marginTop: 6 }}>Permission: <select name="basis" required defaultValue="">{[<option key="" value="" disabled>choose…</option>, ...BASES.map((b) => <option key={b} value={b}>{BASIS_TEXT[b] ?? b}</option>)]}</select></p>
            <button className="primary" style={{ marginTop: 8 }}>Import</button>
          </form>
        </Card>
        <Card title="2. Choose a gallery">
          <form method="get" className="row" style={{ flexWrap: "wrap" }}>
            <select name="tag" defaultValue={tag}>{[<option key="" value="">choose…</option>, ...tags.map((t) => <option key={t.t} value={t.t}>{t.client ? `${t.client} · ` : ""}{t.t.slice(8).replace(/-/g, " ")} ({t.n})</option>)]}</select>
            <button>Open</button>
          </form>
            <p className="small muted">{sp.library === "1" ? <a href="/studio/simple">Show only my galleries</a> : <a href="/studio/simple?library=1">Also show the licensed test library</a>}</p>
          {tag && <p className="small">{rows.length} photos: {ext.length} exterior, {other.length} interior, detail or not yet classified (returned unchanged unless you decide otherwise). <Link href="/studio/classify">Check photo types →</Link></p>}
        </Card>
      </div>

      {tag && <>
        <Card title="3. Background and processing">
          <form action={prepareSimpleBatch} className="row" style={{ flexWrap: "wrap", gap: 12 }}>
            <input type="hidden" name="tag" value={tag} />
            <label className="small">Background <select name="background" defaultValue="light_gray">{Object.entries(SIMPLE_BACKGROUNDS).map(([k, b]) => <option key={k} value={k}>{b.name}</option>)}</select></label>
            <label className="small"><input type="radio" name="mode" value="native" defaultChecked /> Photoroom (1 request per photo)</label>
            <label className="small"><input type="radio" name="mode" value="advanced" /> Photoroom + AutoStudio corrections (2 requests per photo)</label>
            <button className="primary">Prepare ({ext.length} exterior photo{ext.length === 1 ? "" : "s"}: {ext.length} or {ext.length * 2} requests)</button>
          </form>
          <p className="small muted">Nothing is sent until you approve the batch on the next page (free sandbox: results are watermarked tests). Only exterior photos are sent; interiors and details are never sent through the exterior process.</p>
          <p className="small">Progress: {done.length} of {rows.length} photos have a result{pending ? `, ${pending} step(s) still running` : ""}; {approved.length} approved.</p>
        </Card>

        <Card title="4. Review" right={<span className="small"><a href={`/api/studio/gallery-zip?tag=${encodeURIComponent(tag)}`}>Download approved gallery (ZIP)</a> · <a href={`/api/studio/gallery-zip?tag=${encodeURIComponent(tag)}&which=latest`}>Download latest results incl. tests</a></span>}>
          {rows.length === 0 ? <Empty>No photos in this gallery.</Empty> : rows.map((r) => {
            const unc = r.uncertainty !== null ? Number(r.uncertainty) : null;
            const warn = [
              ...(r.sandbox ? ["test result (watermarked): judge it, it can never be delivered"] : []),
              ...(unc !== null && unc >= 0 && unc > UNSURE ? [`Photoroom was unsure of the outline (${unc.toFixed(2)})`] : []),
              ...((r.rf_flags ?? []).length ? ["the independent outline check disagrees with Photoroom"] : []),
              ...((r.checks?.flags ?? []).filter((f) => f.severity === "critical" && f.code !== "sandbox_watermark").map((f) => f.label ?? f.code)),
            ];
            return (
              <div key={r.id} style={{ borderTop: "1px solid var(--line, #ddd)", padding: "12px 0" }}>
                <div className="row small" style={{ flexWrap: "wrap", gap: 8 }}><b>{r.name}</b><Badge>{r.shot_type ?? "type not set"}</Badge>
                  {r.provider && (r.provider === "simulated" ? <Badge tone="warn">SIMULATED TEST</Badge> : <Badge tone="info">{r.provider === "photoroom-native" ? "Photoroom" : r.provider === "original-unchanged" ? "original (unchanged)" : "AutoStudio"}</Badge>)}
                  {!settledType({ shot_type: r.shot_type, shot_type_source: r.shot_type_source, shot_type_confidence: r.shot_type_confidence }) && (
                    <span className="row small"><Badge tone="warn">confirm type</Badge> Looks like {r.shot_type ?? "unknown"}{r.shot_type_confidence ? ` (${Math.round(r.shot_type_confidence * 100)}%)` : ""}. This photo is:
                      {(["exterior", "seats_front", "detail"] as const).map((t) => <form key={t} action={setShotType}><input type="hidden" name="photo" value={r.id} /><input type="hidden" name="shot_type" value={t} /><button className="link">{t === "seats_front" ? "interior" : t === "detail" ? "close-up" : t}</button></form>)}</span>)}
                  {r.verdict && <Badge tone={r.verdict === "acceptable" ? "ok" : r.verdict === "unacceptable" ? "bad" : "warn"}>{r.verdict === "acceptable" ? "approved" : r.verdict.replace("_", " ")}</Badge>}
                  <Link href={`/studio/photos/${r.id}`}>details and manual mask correction →</Link></div>
                <div style={{ maxWidth: 900, marginTop: 6 }}>
                  {r.path && r.checks?.frame ? <Compare original={`/api/files/${r.original_path}?w=1400`} result={`/api/files/${r.path}?w=1400`} frame={r.checks.frame} ow={r.width} oh={r.height} />
                    : <img loading="lazy" decoding="async" src={`/api/files/${r.path ?? r.original_path}?w=900`} alt={r.name} style={{ width: "100%", borderRadius: 8 }} />}
                </div>
                {warn.length > 0 && <ul className="small">{warn.map((w, i) => <li key={i}><Badge tone="warn">check</Badge> {w}</li>)}</ul>}
                <div className="row" style={{ flexWrap: "wrap", gap: 6, marginTop: 6 }}>
                  {r.version_id && r.provider !== "original-unchanged" && <form action={reviewVersion} className="row" style={{ gap: 6 }}>
                    <input type="hidden" name="version" value={r.version_id} /><input type="hidden" name="back" value={back} />
                    <button name="verdict" value="acceptable" className="primary">{r.sandbox ? "Looks right (test)" : "Approve"}</button>
                    <button name="verdict" value="needs_correction">Needs correction</button>
                    <button name="verdict" value="unacceptable">Reject</button></form>}
                  {r.shot_type === "exterior" && r.provider === "photoroom-native" && <form action={simpleApplyCorrections}><input type="hidden" name="photo" value={r.id} /><input type="hidden" name="tag" value={tag} /><button title="Uses the stored Photoroom result: no new request">Apply AutoStudio corrections ($0)</button></form>}
                  {r.provider !== "original-unchanged" && <form action={simpleUseOriginal}><input type="hidden" name="photo" value={r.id} /><input type="hidden" name="tag" value={tag} /><button>Deliver the original unchanged</button></form>}
                </div>
              </div>);
          })}
        </Card>
      </>}
    </Page>
  );
}
