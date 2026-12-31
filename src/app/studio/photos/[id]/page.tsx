import Link from "next/link";
import path from "node:path";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { FLAWS } from "@/lib/photo/flaws";
import { rebuildWithoutCorrection, reviewVersion, setPhotoCategory, setShotType } from "../../actions";
import { CONFIDENT, SHOT_LABELS, SHOT_TYPES } from "@/lib/photo/classify";
import { Compare } from "../../compare";
import { Badge, Card, Empty, Page } from "../../../ui";
import { SCREEN_TEXT, type Screening } from "@/lib/photo/screening";

type Flag = { code: string; severity: string; label: string; detail?: string };
type Report = { frame?: { ox: number; oy: number; W: number; H: number }; flags?: Flag[]; verdict?: string; ms?: number;
  preservation?: Record<string, number | boolean | string>; output?: { w: number; h: number }; crops?: { name: string; file: string }[];
  halo?: { score: number }; feet?: { x: number; y: number; tyreLike: boolean }[]; glassShare?: number; holeShare?: number };

export default async function PhotoPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ queue?: string }> }) {
  const { id } = await params; const queue = (await searchParams).queue === "1";
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const d = await db();
  const p = (await d.query<{ id: string; original_name: string; original_path: string; width: number; height: number; tags: string[];
    attribution: string | null; authorization_basis: string; status: string; screening: Screening | null; category: string | null; screening_feedback: string | null;
    shot_type: string | null; shot_type_source: string | null; shot_type_confidence: number | null; shot_type_reason: string | null }>("SELECT * FROM photos WHERE id = $1", [id]))[0];
  if (!p) notFound();
  const missing = await d.query<{ component: string; note: string | null; source: string }>(
    "SELECT component, note, source FROM missing_components WHERE photo_id = $1 AND resolved_at IS NULL ORDER BY created_at", [id]);
  const [masks, versions, reviews] = await Promise.all([
    d.query<{ provider: string; path: string; sandbox: boolean; uncertainty: string | null }>("SELECT provider, path, sandbox, uncertainty FROM masks WHERE photo_id = $1 ORDER BY created_at", [id]),
    d.query<{ id: string; path: string; provider: string; sandbox: boolean; params: { background?: string; backgroundName?: string; maskProvider?: string; engine?: string; batchId?: string; padId?: string; corrections?: { glass?: boolean; ground?: boolean } }; checks: Report; review: string; created_at: string }>(
      "SELECT id, path, provider, sandbox, params, checks, review, created_at FROM photo_versions WHERE photo_id = $1 ORDER BY created_at DESC", [id]),
    d.query<{ version_id: string; reviewer: string; verdict: string; flaws: string[]; note: string | null; created_at: string }>(
      "SELECT r.* FROM version_reviews r JOIN photo_versions v ON v.id = r.version_id WHERE v.photo_id = $1 ORDER BY r.created_at DESC", [id]),
  ]);
  const flawLabel = Object.fromEntries(FLAWS);
  const checks = await d.query<{ model: string; flags: string[]; extra_share: string; missing_share: string; regions: RegionFinding[] | null }>(
    "SELECT model, flags, extra_share, missing_share, regions FROM outline_checks WHERE photo_id = $1 ORDER BY model DESC", [id]);
  const openedAt = Date.now();
  return (
    <Page title={p.original_name} sub={`${p.width}×${p.height} · ${p.tags.join(", ") || "no tags"}`}>
      <p className="small"><Link href="/studio">← Studio</Link>{p.attribution && <span className="muted"> · {p.attribution}</span>}</p>
      {missing.length > 0 && <div className="card" style={{ borderColor: "#c33", marginBottom: 12 }}><p className="small"><Badge tone="bad">approval blocked</Badge> Known missing component{missing.length > 1 ? "s" : ""}: {missing.map((m) => `${m.component}${m.note ? ` (${m.note})` : ""}`).join("; ")}. No result of this photo can be approved until it is rebuilt from a corrected or new outline (made after this defect was recorded) and you have checked that the component is present.</p></div>}
      <SimpleView p={p} best={pickBest(versions)} reviews={reviews} versions={versions} checks={checks} openedAt={openedAt} queue={queue} />

      <details style={{ marginTop: 18 }}>
        <summary className="small"><b>Technical details</b> (all results, outlines, automatic inspections, close-ups)</summary>
      <div className="grid two">
        <Card title="Original (never modified)">
          <img loading="lazy" decoding="async" src={`/api/files/${p.original_path}?w=1200`} alt="Original" style={{ width: "100%", borderRadius: 8 }} />
          <p className="small"><a href={`/api/files/${p.original_path}?download=1`}>Download original</a></p>
        </Card>
        <Card title="Vehicle masks">
          {masks.length ? masks.map((m) => (
            <div key={m.path} style={{ marginBottom: 10 }}>
              <img loading="lazy" decoding="async" src={`/api/files/${m.path}?w=600`} alt="mask" style={{ width: "100%", background: "#000", borderRadius: 6 }} />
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
              {v.provider === "hybrid-photoroom-shadow" && (v.params.engine === "v4" || v.params.engine === "v5.1") && (
                <div className="row small">
                  <span>Glass fix: <b>{v.params.corrections?.glass ? "applied" : "not applied"}</b> · Ground fix: <b>{v.params.corrections?.ground ? "applied" : "not applied"}</b></span>
                  {v.params.corrections?.glass && <form action={rebuildWithoutCorrection}><input type="hidden" name="photo" value={id} /><input type="hidden" name="batch" value={v.params.batchId} /><input type="hidden" name="which" value="glass" />{v.params.padId && <input type="hidden" name="pad" value={v.params.padId} />}<button>Rebuild without glass fix</button></form>}
                  {v.params.corrections?.ground && <form action={rebuildWithoutCorrection}><input type="hidden" name="photo" value={id} /><input type="hidden" name="batch" value={v.params.batchId} /><input type="hidden" name="which" value="fringe" />{v.params.padId && <input type="hidden" name="pad" value={v.params.padId} />}<button>Rebuild without ground fix</button></form>}
                  {v.params.corrections?.ground && v.params.engine === "v5.1" && <form action={rebuildWithoutCorrection}><input type="hidden" name="photo" value={id} /><input type="hidden" name="batch" value={v.params.batchId} /><input type="hidden" name="which" value="ground_v51" />{v.params.padId && <input type="hidden" name="pad" value={v.params.padId} />}<button>Rebuild with the earlier (v4) ground shadow</button></form>}
                </div>)}
              <div className="row">{v.sandbox && <Badge tone="warn">sandbox · not deliverable</Badge>}
                <Badge tone={r.verdict === "flagged_critical" ? "bad" : flags.length ? "warn" : "ok"}>{r.verdict === "flagged_critical" ? "critical findings" : flags.length ? "findings" : "no automatic findings"}</Badge></div>
            </div>
            <div className="grid two">
              <div>
                {r.frame ? <Compare original={`/api/files/${p.original_path}?w=1600`} result={`/api/files/${v.path}?w=1600`} frame={r.frame} ow={p.width} oh={p.height} />
                  : <img loading="lazy" decoding="async" src={`/api/files/${v.path}?w=1600`} alt="result" style={{ width: "100%", borderRadius: 8 }} />}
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
                  <input type="hidden" name="version" value={v.id} /><input type="hidden" name="opened_at" value={openedAt} />
                  <div className="flaws">{FLAWS.map(([k, label]) => <label key={k} className="small"><input type="checkbox" name="flaw" value={k} /> {label}</label>)}</div>
                  <input type="text" name="note" placeholder="Note (optional)" style={{ width: "100%", marginTop: 6 }} />
                  {missing.length > 0 && <label className="small" style={{ display: "block", marginTop: 6 }}><input type="checkbox" name="components_present" value="yes" /> I checked this result: {missing.map((m) => m.component).join(", ")} present</label>}
                  {flags.some((f) => f.severity === "critical") && <label className="small" style={{ display: "block", marginTop: 6 }}><input type="checkbox" name="flags_checked" value="yes" /> I checked the flagged area</label>}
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
      </details>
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

type RegionFinding = { region: string; code: string; severity: string; share: number; box: [number, number, number, number] | null };
const REGION_TEXT: Record<string, string> = { background_kept: "background may be kept", foreign_object_in_outline: "another object (vehicle, person, sign) inside the outline",
  roof_area_missing: "roof area may be missing (antenna, rails, roof box?)", wheel_area_missing: "part of a wheel or tyre may be missing", end_area_missing: "bumper, mirror or light area may be missing",
  body_area_missing: "body area may be missing", thin_part_review: "thin part (antenna, rail) may be missing" };
const REGION_NAME: Record<string, string> = { roof: "roof", wheels: "wheels", end_left: "left end", end_right: "right end", body: "body", surroundings: "surroundings" };
type V = { id: string; path: string; provider: string; sandbox: boolean; params: { background?: string; backgroundName?: string }; checks: Report; review: string; created_at: string };
/** The result a customer would get: the newest deliverable (not sandbox) hybrid on showroom gray, else the newest deliverable result. */
function pickBest(vs: V[]): V | null {
  const real = vs.filter((v) => !v.sandbox);
  return real.find((v) => v.provider === "hybrid-photoroom-shadow" && /gray/i.test(v.params.backgroundName ?? v.params.background ?? ""))
    ?? real.find((v) => v.provider === "hybrid-photoroom-shadow") ?? real[0]
    // no deliverable yet: the newest TEST result (sandbox, watermarked) can still be judged visually, never approved for delivery
    ?? vs.find((v) => v.provider === "hybrid-photoroom-shadow") ?? null;
}

function SimpleView({ p, best, reviews, versions, checks, openedAt, queue }: { versions: V[]; openedAt: number; queue: boolean;
  checks: { model: string; flags: string[]; extra_share: string; missing_share: string; regions: RegionFinding[] | null }[]; p: { id: string; original_path: string; width: number; height: number; screening: Screening | null; category: string | null; screening_feedback: string | null;
  shot_type: string | null; shot_type_source: string | null; shot_type_confidence: number | null; shot_type_reason: string | null };
  best: V | null; reviews: { version_id: string; verdict: string; created_at: string }[] }) {
  const s = p.screening;
  const photoIssues = s?.issues ?? [];
  const all = [...(best?.checks.flags ?? []), ...((best?.checks as { analysis?: { flags?: Flag[] } } | undefined)?.analysis?.flags ?? [])];
  // editing findings only: problems of the original photo are reported in the photo check, not here
  const PHOTO_CODES = new Set(["vehicle_cut_off", "second_vehicle", "low_resolution", "vehicle_small", "sandbox_watermark", "edge_halo"]); // edge_halo: not calibrated yet, technical view only
  const editIssues = all.filter((f, i) => !PHOTO_CODES.has(f.code) && all.findIndex((g) => g.label === f.label) === i);
  const last = best ? reviews.find((r) => r.version_id === best.id) : undefined;
  const rf = checks.find((c) => c.model === "rfdetr-seg-medium");
  const regions = (rf?.regions ?? []).filter((f) => f.box && f.code !== "thin_part_review");
  const boxes = regions.map((f) => ({ box: f.box!, label: `${REGION_NAME[f.region] ?? f.region}: ${REGION_TEXT[f.code] ?? f.code}`, tone: (f.severity === "critical" ? "bad" : "warn") as "bad" | "warn" }));
  return (
    <div className="grid two">
      <Card title="Photo check (the original photo)">
        {s ? <p><Badge tone={s.verdict === "suitable" ? "ok" : s.verdict === "review" ? "warn" : "bad"}>{SCREEN_TEXT[s.verdict]}</Badge></p>
          : <p><Badge>Not checked yet</Badge> <span className="small muted">Select it in Studio and choose “Check selected photos (free)”.</span></p>}
        {photoIssues.length > 0 && <ul className="small">{photoIssues.map((i, k) => <li key={k}><Badge tone={i.severity === "retake" ? "bad" : "warn"}>{i.severity === "retake" ? "retake" : "check"}</Badge> {i.label}</li>)}</ul>}
        {s?.verdict === "retake" && <p className="small">This is a problem with the original photo, not with editing: it cannot be fixed without inventing parts of the vehicle. Please retake the photo.</p>}
        <img loading="lazy" decoding="async" src={`/api/files/${p.original_path}?w=1200`} alt="Original" style={{ width: "100%", borderRadius: 8, marginTop: 6 }} />
        <form action={setShotType} className="row small" style={{ marginTop: 6, flexWrap: "wrap" }}>
          <input type="hidden" name="photo" value={p.id} />
          <span>Photo type:</span>
          <select name="shot_type" defaultValue={p.shot_type ?? ""}>
            <option value="" disabled>not set</option>
            {SHOT_TYPES.map((t) => <option key={t} value={t}>{SHOT_LABELS[t]}</option>)}</select>
          <button>{p.shot_type_source === "manual" ? "Save" : "Confirm"}</button>
          <span className="muted">{p.shot_type_source === "manual" ? "set by you" : p.shot_type ? `automatic suggestion (${Math.round((p.shot_type_confidence ?? 0) * 100)}%${(p.shot_type_confidence ?? 0) < CONFIDENT ? ", needs your confirmation before processing" : ""}): ${p.shot_type_reason ?? ""}` : "not classified yet"}</span>
        </form>
        {p.shot_type && p.shot_type !== "exterior" && <p className="small">Interior photo: only the surroundings seen through windows, the windshield, sunroof or open doors may be replaced; every vehicle pixel stays as photographed. The exterior extraction is never applied.</p>}
        <form action={setPhotoCategory} className="row small" style={{ marginTop: 6, flexWrap: "wrap" }}>
          <input type="hidden" name="photo" value={p.id} />
          <span>Category:</span>
          <select name="category" defaultValue={p.category ?? "auto"}>
            <option value="auto">automatic (from the photo check)</option><option value="standard">standard</option>
            <option value="challenging">challenging</option><option value="unsuitable">unsuitable original</option></select>
          {s && <><span>Was the photo check right?</span>
            <select name="screening_feedback" defaultValue={p.screening_feedback ?? "clear"}>
              <option value="clear">not answered</option><option value="correct">yes</option><option value="wrong">no</option></select></>}
          <button>Save</button>
        </form>
      </Card>
      {p.shot_type && p.shot_type !== "exterior" && (
        <Card title="Interior results (background only)">
          {versions.filter((v) => v.provider === "interior-background").length ? versions.filter((v) => v.provider === "interior-background").map((v) => {
            const r = v.checks as unknown as { verdict: string; flags: string[]; outsideShare: number; disputedShare: number; regions: { decision: string; reason: string; share: number }[]; preservation: { vehiclePixels: number; preserved: number; changed: number }; files: { overlay?: string; unchanged?: boolean } };
            return (<div key={v.id} style={{ marginBottom: 14 }}>
              <div className="row small" style={{ flexWrap: "wrap" }}><Badge tone={r.verdict === "failed_preservation" ? "bad" : r.verdict === "unchanged" ? "ok" : "warn"}>{r.verdict}</Badge>
                <span>{v.params.background}</span>{v.sandbox && <Badge tone="warn">sandbox outline: test only</Badge>}
                <span>replaced {Math.round((r.outsideShare ?? 0) * 1000) / 10}% of the photo · vehicle pixels identical: {r.preservation?.preserved}/{r.preservation?.vehiclePixels}</span></div>
              {r.files?.unchanged ? <p className="small">No external surroundings could be confirmed: the original file is returned unchanged.</p> : (
                <div className="grid two" style={{ marginTop: 6 }}>
                  <img loading="lazy" decoding="async" src={`/api/files/${v.path}?w=1200`} alt="Result" style={{ width: "100%", borderRadius: 8 }} />
                  <img loading="lazy" decoding="async" src={`/api/files/${v.path.replace(/result\.jpg$/, "changed-area.jpg")}?w=1200`} alt="Changed area" title="Blue: replaced. Orange: the two outlines disagree, kept as photographed." style={{ width: "100%", borderRadius: 8 }} />
                </div>)}
              <ul className="small">{(r.flags ?? []).map((f) => <li key={f}>{f}</li>)}{(r.regions ?? []).filter((g) => g.decision === "kept" && g.share > 0.003).map((g, i) => <li key={i}>kept as photographed: {g.reason} ({Math.round(g.share * 1000) / 10}%)</li>)}</ul>
            </div>);
          }) : <Empty>No interior result yet. It needs two outlines from Photoroom (an approved interior batch).</Empty>}
        </Card>)}
      <Card title="Studio result">
        {best ? (<>
          {best.sandbox && <p className="small"><Badge tone="warn">test result</Badge> Made from a free sandbox call (watermarked): judge how it looks; it can never be approved for delivery.</p>}
          {best.checks.frame ? <Compare original={`/api/files/${p.original_path}?w=1600`} result={`/api/files/${best.path}?w=1600`} frame={best.checks.frame} ow={p.width} oh={p.height} boxes={boxes} />
            : <img loading="lazy" decoding="async" src={`/api/files/${best.path}?w=1600`} alt="result" style={{ width: "100%", borderRadius: 8 }} />}
          <p className="small"><a href={`/api/files/${best.path}`} target="_blank">Full resolution</a> · <a href={`/api/files/${best.path}?download=1`}>Download</a></p>
          {editIssues.length > 0 ? <><p className="small"><b>Editing check</b> (things to look at in the result):</p>
            <ul className="small">{editIssues.map((f, k) => <li key={k}><Badge tone={f.severity === "critical" ? "bad" : "warn"}>{f.severity === "critical" ? "problem" : "check"}</Badge> {f.label}</li>)}</ul>
            {(best.checks as { analysis?: { missingPartsPath?: string } }).analysis?.missingPartsPath && (
              <a href={`/api/files/${(best.checks as { analysis?: { missingPartsPath?: string } }).analysis!.missingPartsPath}`} target="_blank">
                <img loading="lazy" decoding="async" src={`/api/files/${(best.checks as { analysis?: { missingPartsPath?: string } }).analysis!.missingPartsPath}?w=900`} alt="possibly missing parts in red" style={{ width: "100%", borderRadius: 6 }} /></a>)}</>
            : <p className="small">No automatic findings. Still look closely: automatic checks cannot see everything.</p>}
          {checks.length > 0 && <><p className="small"><b>Independent outline check</b> ({checks.map((c) => `${c.model}: ${c.flags.length ? "disagrees" : "agrees"}`).join(" · ")}). Agreement does not prove the photo is right.</p>
            {boxes.length > 0 && <ol className="small">{boxes.map((b, i) => <li key={i}><Badge tone={b.tone}>{b.tone === "bad" ? "look" : "check"}</Badge> {b.label}</li>)}</ol>}</>}
          {last && <p className="small">Your last decision: <Badge tone={last.verdict === "acceptable" ? "ok" : last.verdict === "unacceptable" ? "bad" : "warn"}>{last.verdict === "acceptable" ? "approved" : last.verdict.replace("_", " ")}</Badge></p>}
          <form action={reviewVersion} className="row" style={{ marginTop: 6 }}>
            <input type="hidden" name="version" value={best.id} /><input type="hidden" name="opened_at" value={openedAt} />
            {queue && <input type="hidden" name="next" value="1" />}
            <button name="verdict" value="acceptable" className="primary">{best.sandbox ? "Looks right (test)" : "Approve for delivery"}</button>
            <button name="verdict" value="needs_correction">Needs correction</button>
            <button name="verdict" value="unacceptable">Reject</button>
          </form>
        </>) : <Empty>No finished studio photo yet.{s?.verdict === "retake" ? " This photo should be retaken first." : ""}</Empty>}
      </Card>
    </div>);
}
