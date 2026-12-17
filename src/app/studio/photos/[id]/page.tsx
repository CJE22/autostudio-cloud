import Link from "next/link";
import path from "node:path";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { FLAWS } from "@/lib/photo/flaws";
import { rebuildWithoutCorrection, reviewVersion } from "../../actions";
import { Compare } from "../../compare";
import { Badge, Card, Empty, Page } from "../../../ui";

type Flag = { code: string; severity: string; label: string; detail?: string };
type Report = { frame?: { ox: number; oy: number; W: number; H: number }; flags?: Flag[]; verdict?: string; ms?: number;
  preservation?: Record<string, number | boolean | string>; output?: { w: number; h: number }; crops?: { name: string; file: string }[];
  halo?: { score: number }; feet?: { x: number; y: number; tyreLike: boolean }[]; glassShare?: number; holeShare?: number };

export default async function PhotoPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const d = await db();
  const p = (await d.query<{ id: string; original_name: string; original_path: string; width: number; height: number; tags: string[];
    attribution: string | null; authorization_basis: string; status: string }>("SELECT * FROM photos WHERE id = $1", [id]))[0];
  if (!p) notFound();
  const [masks, versions, reviews] = await Promise.all([
    d.query<{ provider: string; path: string; sandbox: boolean; uncertainty: string | null }>("SELECT provider, path, sandbox, uncertainty FROM masks WHERE photo_id = $1 ORDER BY created_at", [id]),
    d.query<{ id: string; path: string; provider: string; sandbox: boolean; params: { background?: string; backgroundName?: string; maskProvider?: string; engine?: string; batchId?: string; corrections?: { glass?: boolean; ground?: boolean } }; checks: Report; review: string; created_at: string }>(
      "SELECT id, path, provider, sandbox, params, checks, review, created_at FROM photo_versions WHERE photo_id = $1 ORDER BY created_at DESC", [id]),
    d.query<{ version_id: string; reviewer: string; verdict: string; flaws: string[]; note: string | null; created_at: string }>(
      "SELECT r.* FROM version_reviews r JOIN photo_versions v ON v.id = r.version_id WHERE v.photo_id = $1 ORDER BY r.created_at DESC", [id]),
  ]);
  const flawLabel = Object.fromEntries(FLAWS);
  return (
    <Page title={p.original_name} sub={`${p.width}×${p.height} · ${p.tags.join(", ") || "no tags"}`}>
      <p className="small"><Link href="/studio">← Studio</Link>{p.attribution && <span className="muted"> · {p.attribution}</span>}</p>
      <div className="grid two">
        <Card title="Original (never modified)">
          <img src={`/api/files/${p.original_path}?w=1200`} alt="Original" style={{ width: "100%", borderRadius: 8 }} />
          <p className="small"><a href={`/api/files/${p.original_path}?download=1`}>Download original</a></p>
        </Card>
        <Card title="Vehicle masks">
          {masks.length ? masks.map((m) => (
            <div key={m.path} style={{ marginBottom: 10 }}>
              <img src={`/api/files/${m.path}?w=600`} alt="mask" style={{ width: "100%", background: "#000", borderRadius: 6 }} />
              <div className="small">{m.provider}{m.sandbox && <> <Badge tone="warn">sandbox</Badge></>}{m.uncertainty !== null && <> · uncertainty {Number(m.uncertainty).toFixed(2)}</>}
                {" · "}<a href={`/api/files/${m.path}?download=1`}>Download mask</a></div>
            </div>)) : <Empty>No mask yet. Select this photo in Studio and approve a Photoroom test batch.</Empty>}
          <form action="/api/studio/mask" method="post" encType="multipart/form-data" style={{ marginTop: 8 }}>
            <input type="hidden" name="photo" value={p.id} />
            <div className="small"><b>Manual correction</b> (optional, e.g. in Photoshop): download the mask, paint white where the vehicle is and black
              where it is not, keep the size {p.width}×{p.height}, then upload. The studio photo is rebuilt from the original pixels.</div>
            <div className="row" style={{ marginTop: 6 }}><input type="file" name="mask" accept="image/png,image/jpeg,image/tiff" required /><button>Upload corrected mask</button></div>
          </form>
        </Card>
      </div>

      <h2 style={{ marginTop: 22 }}>Results ({versions.length})</h2>
      {versions.length === 0 && <Empty>No results yet.</Empty>}
      {versions.map((v) => {
        const r = v.checks ?? {};
        const flags = r.flags ?? [];
        const vr = reviews.filter((x) => x.version_id === v.id);
        return (
          <section key={v.id} className="card" style={{ marginBottom: 16 }}>
            <div className="spread">
              <h2 data-provider={v.provider}>{versionTitle(v)}
                <span className="muted small"> · mask: {v.params.maskProvider ?? "photoroom"}</span></h2>
              {v.provider === "hybrid-photoroom-shadow" && v.params.engine === "v4" && (
                <div className="row small">
                  <span>Glass fix: <b>{v.params.corrections?.glass ? "applied" : "not applied"}</b> · Ground fix: <b>{v.params.corrections?.ground ? "applied" : "not applied"}</b></span>
                  {v.params.corrections?.glass && <form action={rebuildWithoutCorrection}><input type="hidden" name="photo" value={id} /><input type="hidden" name="batch" value={v.params.batchId} /><input type="hidden" name="which" value="glass" /><button>Rebuild without glass fix</button></form>}
                  {v.params.corrections?.ground && <form action={rebuildWithoutCorrection}><input type="hidden" name="photo" value={id} /><input type="hidden" name="batch" value={v.params.batchId} /><input type="hidden" name="which" value="fringe" /><button>Rebuild without ground fix</button></form>}
                </div>)}
              <div className="row">{v.sandbox && <Badge tone="warn">sandbox · not deliverable</Badge>}
                <Badge tone={r.verdict === "flagged_critical" ? "bad" : flags.length ? "warn" : "ok"}>{r.verdict === "flagged_critical" ? "critical findings" : flags.length ? "findings" : "no automatic findings"}</Badge></div>
            </div>
            <div className="grid two">
              <div>
                {r.frame ? <Compare original={`/api/files/${p.original_path}?w=1600`} result={`/api/files/${v.path}?w=1600`} frame={r.frame} ow={p.width} oh={p.height} />
                  : <img src={`/api/files/${v.path}?w=1600`} alt="result" style={{ width: "100%", borderRadius: 8 }} />}
                <p className="small"><a href={`/api/files/${v.path}`} target="_blank">Full resolution</a> · <a href={`/api/files/${v.path}?download=1`}>Download</a>
                  {r.output && <> · {r.output.w}×{r.output.h}</>}{r.ms && <> · {(r.ms / 1000).toFixed(1)} s</>}</p>
              </div>
              <div>
                <h2>Automatic inspection</h2>
                {r.preservation && (r.preservation.inFrame !== undefined
                  ? <p className="small">Vehicle pixels identical to the original: <b>{Number(r.preservation.preserved).toLocaleString()}</b> of {Number(r.preservation.inFrame).toLocaleString()} {Number(r.preservation.changed) === 0 ? <Badge tone="ok">100%</Badge> : <Badge tone="bad">{r.preservation.changed} changed</Badge>}</p>
                  : <p className="small">Vehicle pixels changed by more than 3/255: <b>{(Number(r.preservation.changedShare ?? 0) * 100).toFixed(2)}%</b> (mean difference {Number(r.preservation.meanDiff ?? 0).toFixed(2)}, max {String(r.preservation.maxDiff ?? "-")})</p>)}
                {flags.length ? <ul className="small">{flags.map((f, i) => <li key={i}><Badge tone={f.severity === "critical" ? "bad" : "warn"}>{f.severity}</Badge> {f.label}{f.detail && <span className="muted"> ({f.detail})</span>}</li>)}</ul>
                  : <p className="small">No automatic findings. Still check visually: automatic checks cannot see everything.</p>}
                {r.feet && <p className="small muted">Ground contacts: {r.feet.length} ({r.feet.filter((f) => f.tyreLike).length} tyre-like) · edge halo score {r.halo?.score ?? "-"} · semi-transparent glass {((r.glassShare ?? 0) * 100).toFixed(1)}%</p>}
                <h2>Your review</h2>
                {vr.map((x, i) => <p key={i} className="small"><Badge tone={x.verdict === "acceptable" ? "ok" : x.verdict === "unacceptable" ? "bad" : "warn"}>{x.verdict.replace("_", " ")}</Badge> {x.reviewer}: {x.flaws.map((f) => flawLabel[f] ?? f).join("; ")}{x.note && ` - ${x.note}`}</p>)}
                <form action={reviewVersion}>
                  <input type="hidden" name="version" value={v.id} />
                  <div className="flaws">{FLAWS.map(([k, label]) => <label key={k} className="small"><input type="checkbox" name="flaw" value={k} /> {label}</label>)}</div>
                  <input type="text" name="note" placeholder="Note (optional)" style={{ width: "100%", marginTop: 6 }} />
                  <div className="row" style={{ marginTop: 6 }}>
                    <select name="verdict" required defaultValue=""><option value="" disabled>Verdict…</option><option value="acceptable">Acceptable</option><option value="needs_correction">Needs correction</option><option value="unacceptable">Unacceptable</option></select>
                    <button>Save review</button>
                  </div>
                </form>
              </div>
            </div>
            {r.crops && r.crops.length > 0 && (<>
              <h2 style={{ marginTop: 12 }}>Close-ups (left: original, right: result)</h2>
              <div className="crops">{r.crops.map((c) => {
                const cp = path.posix.join(path.posix.dirname(v.path), "crops", c.file);
                return <figure key={c.name}><a href={`/api/files/${cp}`} target="_blank"><img src={`/api/files/${cp}`} alt={c.name} loading="lazy" /></a><figcaption className="small muted">{c.name.replace(/-/g, " ")}</figcaption></figure>;
              })}</div></>)}
          </section>);
      })}
    </Page>
  );
}

const LIVE_TITLES: Record<string, string> = {
  "photoroom-live-hd-shadow-transparent": "Photoroom LIVE: HD cutout + AI shadow (transparent file)",
  "photoroom-live-hd-shadow-on-white": "Photoroom LIVE: HD cutout + AI shadow (shown on white)",
  "photoroom-live-native-studio": "Photoroom LIVE: native studio (original size)",
  "photoroom-live-native-studio-4x3": "Photoroom LIVE: native studio (4:3, same flat colour extended)",
  "hybrid-photoroom-shadow": "Hybrid: original vehicle + Photoroom shadow",
  "photoroom-live-direct-on-gray": "Photoroom LIVE: direct output (padded) on flat gray",
  "photoroom-live-hd-shadow-padded": "Photoroom LIVE: padded HD cutout + AI shadow (transparent file)",
  "hybrid-photoroom-shadow-edges": "Hybrid: original vehicle + Photoroom shadow + Photoroom-refined edges",
};
function versionTitle(v: { provider: string; params: { background?: string; backgroundName?: string } }): string {
  if (v.provider === "photoroom-ai-shadow") return "Photoroom AI shadow (sandbox comparison)";
  const bg = v.params.backgroundName ?? v.params.background;
  if (LIVE_TITLES[v.provider]) return LIVE_TITLES[v.provider] + (bg ? ` · ${bg}` : "");
  return `Studio: ${bg}`;
}
