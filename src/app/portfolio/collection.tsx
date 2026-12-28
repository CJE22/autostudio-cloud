// Background Collection: the six signature environments, their status, and one real vehicle shown in all six.
import fs from "node:fs";
import Link from "next/link";
import { db } from "@/lib/db";
import { ENVIRONMENTS, envState, platePath, plateReady } from "@/lib/photo/environments";
import { isSet } from "@/lib/env";
import { composeSixForGallery, generatePlate, previewPlate, saveClientEnvironment, setPlateHorizon, validateEnvironment } from "../environment-actions";
import { Badge, Card } from "../ui";

const img = (p: string, w = 600) => `/api/files/${p}?w=${w}`;

export async function BackgroundCollection({ gallery, msg }: { gallery?: string; msg?: string }) {
  const d = await db();
  const s = await envState(d);
  const prodKey = isSet("PHOTOROOM_PRODUCTION_KEY");
  const galleries = await d.query<{ tag: string; paid: boolean }>(`SELECT t tag, bool_or(NOT v.sandbox) paid FROM photos p CROSS JOIN unnest(p.tags) t
     JOIN photo_versions v ON v.photo_id = p.id AND v.provider LIKE 'photoroom-%hd-shadow-padded'
     WHERE t LIKE 'gallery:%' AND p.shot_type IN ('exterior', 'mixed') GROUP BY t ORDER BY bool_or(NOT v.sandbox) DESC, t LIMIT 200`);
  const tag = gallery && galleries.some((g) => g.tag === gallery) ? gallery : galleries[0]?.tag;
  const photos = tag ? await d.query<{ id: string; name: string; original_path: string; shot_type: string }>(
    "SELECT id, original_name name, original_path, shot_type FROM photos WHERE $1 = ANY(tags) ORDER BY (shot_type = 'exterior') DESC, original_name", [tag]) : [];
  const hero = photos.find((p) => p.shot_type === "exterior");
  const results = tag ? await d.query<{ id: string; photo_id: string; path: string; background: string; sandbox: boolean; verdict: string | null }>(
    `SELECT DISTINCT ON (v.photo_id, v.params->>'background') v.id, v.photo_id, v.path, v.params->>'background' background, v.sandbox,
       (SELECT r.verdict FROM version_reviews r WHERE r.version_id = v.id ORDER BY r.created_at DESC LIMIT 1) verdict
     FROM photo_versions v JOIN photos p ON p.id = v.photo_id WHERE $1 = ANY(p.tags) AND v.provider = 'environment'
     ORDER BY v.photo_id, v.params->>'background', v.sandbox, v.created_at DESC`, [tag]) : [];
  const clients = await d.query<{ id: string; name: string }>("SELECT c.id, x.name FROM clients c JOIN dealerships x ON x.id = c.dealership_id WHERE NOT x.is_test ORDER BY x.name");
  const approved = Object.fromEntries((await d.query<{ bg: string; n: number }>(`SELECT v.params->>'background' bg, count(*)::int n FROM photo_versions v WHERE v.provider = 'environment' AND NOT v.sandbox
      AND EXISTS (SELECT 1 FROM version_reviews r WHERE r.version_id = v.id AND r.verdict = 'acceptable') GROUP BY 1`)).map((r) => [r.bg, r.n]));
  return (
    <Card title="Background Collection" id="collection">
      <p className="small muted">AutoStudio&apos;s six signature environments. Each is one fixed template used for every vehicle and angle. The vehicle is cut out by Photoroom once and placed into all six here, on this PC, at no extra cost. Only environments you have validated on real, unwatermarked results are offered to customers.</p>
      {msg && <p className="small"><Badge tone="info">note</Badge> {msg}</p>}
      <table className="list small"><thead><tr><th>Environment</th><th>Scene</th><th>Customers</th><th></th></tr></thead><tbody>
        {ENVIRONMENTS.map((e) => {
          const preview = e.kind === "plate" && fs.existsSync(platePath(e.key).replace(/\.png$/, "-sandbox-preview.png"));
          return (<tr key={e.key}>
            <td><b>{e.name}</b><div className="muted">{e.desc}</div></td>
            <td>{e.kind === "studio" ? <Badge tone="ok">drawn on this PC</Badge> : plateReady(e.key) ? <><Badge tone="ok">scene ready</Badge> <a href={`/api/environments/plate?env=${e.key}&w=1600`} target="_blank" rel="noreferrer">view</a></> : <Badge tone="warn">scene not generated</Badge>}
              {preview && <> · <a href={`/api/environments/plate?env=${e.key}&preview=1&w=1600`} target="_blank" rel="noreferrer">sandbox preview</a></>}
              {e.kind === "plate" && plateReady(e.key) && <form action={setPlateHorizon} className="row" style={{ marginTop: 4 }}><input type="hidden" name="env" value={e.key} />
                <label>Horizon <input type="number" name="horizon" min={0.2} max={0.8} step={0.01} defaultValue={s.plateHorizon[e.key] ?? e.plateHorizon ?? 0.5} style={{ width: 70 }} /></label><button className="link">Save</button></form>}</td>
            <td>{s.validated[e.key] ? <Badge tone="ok">validated</Badge> : <Badge>not validated</Badge>}<div className="muted">{approved[e.key] ?? 0} approved real results</div></td>
            <td>
              {e.kind === "plate" && <details><summary>Generate scene</summary>
                <form action={previewPlate} className="small"><input type="hidden" name="env" value={e.key} /><label className="row"><input type="checkbox" name="confirm" required /> I approve one free sandbox preview (watermarked; no photo is sent)</label><button>Free preview</button></form>
                <form action={generatePlate} className="small" style={{ marginTop: 6 }}><input type="hidden" name="env" value={e.key} /><label className="row"><input type="checkbox" name="confirm" required /> I approve ONE paid Photoroom call to generate this empty scene (reused for every vehicle)</label><button disabled={!prodKey}>Generate (1 paid call)</button>{!prodKey && <span className="muted"> needs your paid key</span>}</form>
                <p className="muted">Prompt: {e.prompt}</p></details>}
              <form action={validateEnvironment}><input type="hidden" name="env" value={e.key} />{s.validated[e.key] ? <><input type="hidden" name="undo" value="1" /><button className="link">Hide from customers</button></> : <button className="link" disabled={(approved[e.key] ?? 0) < 3}>Mark validated</button>}</form>
            </td></tr>);
        })}
      </tbody></table>

      <h3 style={{ marginTop: 16 }}>One vehicle, six environments</h3>
      {galleries.length ? (<>
        <form method="get" className="row small"><input type="hidden" name="collection" value="1" />
          <select name="gallery" defaultValue={tag}>{galleries.map((g) => <option key={g.tag} value={g.tag}>{g.tag.slice(8).replace(/-/g, " ")}{g.paid ? "" : " (sandbox test only)"}</option>)}</select><button>Show</button></form>
        <form action={composeSixForGallery} className="row small" style={{ marginTop: 6 }}><input type="hidden" name="gallery" value={tag} /><button>Make all six for this vehicle ($0, on this PC)</button>
          <span className="muted">Uses the cutouts it already has. Sandbox cutouts give watermarked TEST results that are never offered to customers.</span></form>
        {hero && <div className="present-options" style={{ marginTop: 10 }}>
          <figure style={{ margin: 0 }}><a href={`/api/files/${hero.original_path}`} target="_blank" rel="noreferrer"><img loading="lazy" decoding="async" src={img(hero.original_path)} alt="Original" /></a><figcaption className="small">Original photograph</figcaption></figure>
          {ENVIRONMENTS.map((e) => { const r = results.find((x) => x.photo_id === hero.id && x.background === e.key); return (
            <figure key={e.key} style={{ margin: 0 }}>{r ? <a href={`/api/files/${r.path}`} target="_blank" rel="noreferrer"><img loading="lazy" decoding="async" src={img(r.path)} alt={e.name} /></a> : <div className="muted small" style={{ aspectRatio: "4/3", display: "grid", placeItems: "center", background: "#f2f4f7" }}>not made yet</div>}
              <figcaption className="small">{e.name} {r?.sandbox && <Badge tone="warn">TEST (watermarked)</Badge>} {r?.verdict === "acceptable" && <Badge tone="ok">approved</Badge>} {!s.validated[e.key] && <Badge>not validated</Badge>}
                {r && <> · <a href={`/api/environments/brand?version=${r.id}&style=wall`} target="_blank" rel="noreferrer">branding preview</a></>}</figcaption></figure>); })}
        </div>}
        {photos.length > 1 && <details style={{ marginTop: 10 }}><summary className="small">Whole gallery in each environment</summary>
          {ENVIRONMENTS.map((e) => { const rs = results.filter((x) => x.background === e.key); return rs.length ? (
            <div key={e.key} style={{ marginTop: 8 }}><b className="small">{e.name}</b><div className="present-gallery">{rs.map((r) => <a key={r.id} href={`/api/files/${r.path}`} target="_blank" rel="noreferrer"><img loading="lazy" decoding="async" src={img(r.path, 400)} alt="" /></a>)}</div></div>) : null; })}
        </details>}
        <p className="small muted">Review these results in <Link href={`/studio/simple?tag=${encodeURIComponent(tag ?? "")}`}>Studio</Link> to approve them.</p>
      </>) : <p className="small muted">No vehicle has a Photoroom cutout yet. After your first paid batch, every vehicle in it is shown here in all six environments.</p>}

      {clients.length > 0 && <form action={saveClientEnvironment} className="row small" style={{ marginTop: 10 }}>
        <span>Save a customer&apos;s choice:</span>
        <select name="client">{clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        <select name="env">{ENVIRONMENTS.map((e) => <option key={e.key} value={e.key} disabled={!s.validated[e.key]}>{e.name}{s.validated[e.key] ? "" : " (not validated)"}</option>)}</select>
        <button>Save</button><span className="muted">Their new vehicles use it automatically; branding is set on the client page.</span></form>}
    </Card>);
}
