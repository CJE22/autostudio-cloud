import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { freeCallsToday } from "@/lib/spend";
import { approveBatch, approveLiveTrialBatch, approveProductionBatch, resumeProductionBatch, declineBatch, rerunLiveAnalysis, rerunStyleAnalysis, stopProductionBatch, prepareCorrection } from "../../actions";
import { liveState, plannedCalls } from "@/lib/photo/live-trial";
import { limits } from "@/lib/spend";
import { UNKNOWN_PLAN_EXCEPTION_BATCHES } from "@/lib/providers/photoroom-live";
import { Badge, Card, Page } from "../../../ui";
import { ENVIRONMENTS, SHADOW_STYLES } from "@/lib/providers/photoroom";

export default async function Batch({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string }> }) {
  const { id } = await params;
  const err = (await searchParams).error;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const d = await db();
  const b = (await d.query<{ id: string; status: string; photo_ids: string[]; operations: string[]; calls_planned: number; sandbox: boolean;
    approval_text: string | null; approved_at: string | null; mode: string; calls_used: number; calls_done: number; stop_reason: string | null;
    finished_at: string | null; attestation: string | null }>("SELECT * FROM photo_batches WHERE id = $1", [id]))[0];
  if (!b) notFound();
  if (b.mode === "live_trial") return <LiveBatch b={b} />;
  if (b.mode === "production") return <ProductionBatch id={b.id} err={err} />;
  const photos = await d.query<{ id: string; original_name: string; original_path: string; attribution: string | null; width: number; height: number; file_bytes: number }>(
    "SELECT id, original_name, original_path, attribution, width, height, file_bytes FROM photos WHERE id = ANY($1::uuid[])", [b.photo_ids]);
  const jobs = await d.query<{ status: string; n: number }>(
    "SELECT status, count(*)::int n FROM jobs WHERE payload->>'batchId' = $1 GROUP BY status", [id]);
  const used = await freeCallsToday(d, "photoroom");
  const mb = photos.reduce((s, p) => s + (p.file_bytes ?? 0), 0) / 1048576;
  return (
    <Page title="Photoroom test batch" sub="Review exactly what will be sent before approving.">
      {err && b.status === "awaiting_approval" && <div className="card" style={{ borderColor: "#c33", marginBottom: 12 }}><b>Not approved:</b> {err.slice(0, 300)}</div>}
      <div className="grid two">
        <Card title="What will be sent">
          <ul className="small">
            <li><b>{photos.length}</b> original photo(s), {mb.toFixed(1)} MB in total, sent as they are (full resolution).</li>
            <li>To: Photoroom (sdk.photoroom.com{b.operations.includes("edit_ai_shadow") ? " and image-api.photoroom.com" : ""}), <b>sandbox mode</b> (free, watermarked results).</li>
            <li>For: {b.operations.includes("primary_outline") ? "an outline of the main vehicle only (existing normal outlines are reused; a photo without one gets the normal outline first, counted below)" : b.operations.includes("interior_reflection") ? "reflection outlines only (the photos' existing outlines are reused, no call)" : b.operations.includes("segment") && (b.operations.includes("interior_outline") ? "Photoroom's default outline of each interior photo (one of two outlines; no exterior process runs on interior photos)" : "a vehicle mask (outline) and the free local photo check")}{b.operations.includes("edit_ai_shadow") && "; and Photoroom's AI soft shadow on our empty gray studio, for comparison (the empty studio image is sent too)"}
              {b.operations.some((o) => o.startsWith("shadow_style:")) && <>; and Photoroom&apos;s own AI shadow on flat gray in {b.operations.filter((o) => o.startsWith("shadow_style:")).length} documented styles per photo
                ({b.operations.filter((o) => o.startsWith("shadow_style:")).map((o) => SHADOW_STYLES[o.slice(13)]?.label ?? o).join(" / ")}), to compare shadow softness, strength and direction (image-api.photoroom.com, sandbox)</>}.</li>
            <li>Up to <b>{b.calls_planned}</b> call(s). Free calls used today: {used} of 100. Calls beyond today&apos;s free allowance wait for the next day&apos;s (nothing is sent before then, never paid).</li>
            {b.operations.some((o) => o.startsWith("style_test:")) && <li>Shadow-style test: for each photo, {b.operations.filter((o) => o.startsWith("style_test:")).length} requests
              (one per style: {b.operations.filter((o) => o.startsWith("style_test:")).map((o) => SHADOW_STYLES[o.slice(11)]?.label.split(":")[0] ?? o).join(" / ")}) for Photoroom HD background
              removal + Photoroom&apos;s own AI shadow with that documented setting, transparent, photo at 1:1 on a larger canvas (image-api.photoroom.com, sandbox). AutoStudio then builds
              every studio environment from each result locally. Watermarked: test only.</li>}
            {b.operations.includes("interior_reflection") && <li>Reflection test (research): Photoroom text-guided segmentation told to keep only reflections and glare on the glass, one call per photo. The default outline already exists, so it is reused (no call). Nothing is rendered from these masks until a local test shows reflections can be preserved without keeping the old scenery.</li>}
            {b.operations.includes("interior_outline") && <li>Interior outline: Photoroom text-guided segmentation (documented preview feature, image-api.photoroom.com, sandbox) told to keep the
              vehicle interior (dashboard, seats, pillars, headliner, screens, trunk...) and drop outside scenery, on the photo&apos;s own frame; 1 call per photo. No background, shadow,
              relight or any other AI operation is requested. AutoStudio replaces a pixel only where both outlines agree it is outside the vehicle; everything else stays as photographed.
              Results are watermarked tests and every replaced window needs your review.</li>}
            {b.operations.includes("full_test") && <li>Full pipeline test: the same request as live processing (HD background removal + Photoroom AI shadow,
              transparent, photo at 1:1 on a larger canvas), 1 call per photo; AutoStudio then builds its studio results from it locally. Watermarked: test only.</li>}
            {b.operations.some((o) => o.startsWith("environment:")) && <li>Photoroom AI Backgrounds (image-api.photoroom.com, sandbox): Photoroom generates an environment around the vehicle —{" "}
              {b.operations.filter((o) => o.startsWith("environment:")).map((o) => ENVIRONMENTS[o.slice(12)]?.label ?? o).join(" / ")} — 1 call per photo each.
              AutoStudio copies every vehicle pixel back from your original afterwards.</li>}
            <li>Not requested: relighting, beautify, upscaling, AI expansion{b.operations.some((o) => o.startsWith("environment:")) ? "" : ", AI backgrounds"} or any other change to the vehicle.</li>
            <li>Photoroom states that images sent through its API are not used to train its models.</li>
            <li>Cost: $0 (sandbox). A production key is refused by the app.</li>
          </ul>
        </Card>
        <Card title="Your decision">
          {b.status === "awaiting_approval" ? (<>
            <form action={approveBatch}>
              <input type="hidden" name="id" value={b.id} />
              <label className="row small" style={{ alignItems: "flex-start" }}><input type="checkbox" name="confirm" required />
                I approve sending these {photos.length} photograph(s) to Photoroom in sandbox mode for the purposes listed.</label>
              <button className="primary" style={{ marginTop: 10 }}>Approve and send</button>
            </form>
            <form action={declineBatch} style={{ marginTop: 8 }}><input type="hidden" name="id" value={b.id} /><button>Decline</button></form>
          </>) : (<>
            <p><Badge tone={b.status === "declined" ? "bad" : "ok"}>{b.status.replace(/_/g, " ")}</Badge></p>
            {b.approval_text && <p className="small">{b.approval_text}<br /><span className="muted">{b.approved_at && new Date(b.approved_at).toLocaleString()}</span></p>}
            <p className="small">Jobs: {jobs.map((j) => `${j.n} ${j.status}`).join(" · ") || "none"}</p>
          </>)}
          <p><Link href="/studio">← Studio</Link></p>
        </Card>
      </div>
      {b.operations.some((o) => o.startsWith("shadow_style:")) && <ShadowGrid batchId={b.id} photos={photos} styles={b.operations.filter((o) => o.startsWith("shadow_style:")).map((o) => o.slice(13))} />}
      {(b.operations.some((o) => o.startsWith("style_test:")) || b.operations.includes("sandbox_full") || b.operations.includes("full_test")) && !["pending", "declined"].includes(b.status) && <form action={rerunStyleAnalysis} style={{ margin: "12px 0" }}>
        <input type="hidden" name="id" value={b.id} />
        <button title="Uses the Photoroom results already saved; nothing is sent">Rebuild these results with the current engine ($0)</button>
        <span className="small muted"> Earlier results are kept; the grid shows the newest.</span></form>}
      {b.operations.some((o) => o.startsWith("style_test:")) && <StyleGrid batchId={b.id} photos={photos} styles={b.operations.filter((o) => o.startsWith("style_test:")).map((o) => o.slice(11))} />}
      <div style={{ marginTop: 16 }}>
        <Card title="Photos in this batch">
          <div className="thumbs">{photos.map((p) => (
            <Link key={p.id} href={`/studio/photos/${p.id}`} className="thumb">
              <img src={`/api/files/${p.original_path}?w=320`} alt={p.original_name} loading="lazy" />
              <div className="small muted">{p.width}×{p.height}</div>
              {p.attribution && <div className="small muted" title={p.attribution}>{p.attribution.split(",").slice(0, 2).join(",")}</div>}
            </Link>))}</div>
        </Card>
      </div>
    </Page>
  );
}

const STEP_LABEL: Record<string, string> = {
  hd_shadow_transparent: "Photoroom HD background removal + AI shadow, returned on a transparent background (same size as the photo)",
  native_studio: "Photoroom native studio: HD background removal + AI shadow on a flat light-gray studio (#EEEEEE), same size as the photo",
  hd_shadow_padded: "Photoroom HD background removal + AI shadow, transparent, on a larger canvas (photo at 1:1 in the middle, Photoroom padding around it) so the shadow is not cut off",
};

async function LiveBatch({ b }: { b: { id: string; status: string; photo_ids: string[]; operations: string[]; calls_planned: number; calls_used: number; calls_done: number;
  approval_text: string | null; approved_at: string | null; stop_reason: string | null; finished_at: string | null; attestation: string | null } }) {
  const d = await db();
  const photos = await d.query<{ id: string; original_name: string; original_path: string; attribution: string | null; width: number; height: number; file_bytes: number }>(
    "SELECT id, original_name, original_path, attribution, width, height, file_bytes FROM photos WHERE id = ANY($1::uuid[])", [b.photo_ids]);
  const name = (pid: string) => photos.find((p) => p.id === pid)?.original_name ?? pid;
  const calls = plannedCalls(b);
  const st = await liveState(d);
  const l = await limits(d, "photoroom");
  const acct = st?.last_account as null | { plan?: string; images?: { available?: number; subscription?: number }; evaluation?: { ok: boolean; reasons: string[] } };
  const mb = photos.reduce((s, p) => s + (p.file_bytes ?? 0), 0) / 1048576;
  return (
    <Page title="Photoroom LIVE free-trial batch" sub="Unwatermarked results from your free trial images. Review exactly what will be sent before approving.">
      <div className="grid two">
        <Card title="What will be sent">
          <ul className="small">
            <li><b>{photos.length}</b> original photo(s), {mb.toFixed(1)} MB, sent as they are, to image-api.photoroom.com with your <b>live-trial key</b>.</li>
            <li>Exactly <b>{calls.length}</b> call(s), in this order, each using 1 free trial image:
              <ol>{calls.map((c, i) => <li key={i}>{name(c.photoId)}: {STEP_LABEL[c.step]}</li>)}</ol></li>
            <li>Shadow style: <b>{SHADOW_STYLES[(b as { shadow_style?: string }).shadow_style ?? "auto"]?.label ?? "Photoroom automatic"}</b> (Photoroom&apos;s documented shadow settings only).</li>
            <li>Not requested (refused by the app even if asked): relighting, beautify, AI backgrounds, expansion, upscaling, text removal, Edit with AI, window tinting.
              The only generated element is the shadow.</li>
            <li>Before every call: the account must be on a free/trial plan of at most 10 images, with no money balance, enough free images left, and the same plan as at approval;
              Photoroom&apos;s monthly spending limit here must be $0 (now: ${l.monthly_limit_usd}).</li>
            <li>After every call: the free balance must have dropped by exactly 1, otherwise the batch stops.</li>
            <li>No retries. A failed or interrupted call stops the batch. Live processing switches off automatically when the batch ends.</li>
            <li>Results stay on this computer, flagged for your review; nothing is approved or delivered automatically.</li>
          </ul>
        </Card>
        <Card title="Your decision">
          {acct && <p className="small">Last balance check: plan <b>{acct.plan ?? "?"}</b>, <b>{acct.images?.available ?? "?"}</b> of {acct.images?.subscription ?? "?"} free images.{" "}
            {acct.evaluation?.ok ? <Badge tone="ok">rules met</Badge> : <Badge tone="bad">refused</Badge>}</p>}
          {b.status === "awaiting_approval" ? (<>
            <form action={approveLiveTrialBatch}>
              <input type="hidden" name="id" value={b.id} />
              <label className="row small" style={{ alignItems: "flex-start" }}><input type="checkbox" name="no_payment" required />
                I checked the Photoroom API dashboard: this account has no payment method and no paid plan.</label>
              <label className="row small" style={{ alignItems: "flex-start" }}><input type="checkbox" name="no_retry" required />
                I understand that a failed call is not retried and may still have used a free image.</label>
              {acct?.plan === "unknown" && UNKNOWN_PLAN_EXCEPTION_BATCHES.has(b.id) && (
                <label className="row small" style={{ alignItems: "flex-start" }}><input type="checkbox" name="unknown_plan" />
                  For THIS batch only: accept Photoroom&apos;s plan name &quot;unknown&quot;, provided the account has exactly 10 trial images, no money balance and no
                  unexpected billing information, re-checked before and after every call. The exception ends with this batch.</label>)}
              <label className="row small" style={{ alignItems: "flex-start" }}><input type="checkbox" name="confirm" required />
                I approve sending these {photos.length} photograph(s) to Photoroom with my live-trial key for exactly {calls.length} free image(s), as listed.</label>
              <button className="primary" style={{ marginTop: 10 }}>Approve live free-trial batch</button>
              <p className="small muted">The app re-checks your free balance and plan with Photoroom when you press this, and refuses if a rule is not met.</p>
            </form>
            <form action={declineBatch} style={{ marginTop: 8 }}><input type="hidden" name="id" value={b.id} /><button>Decline</button></form>
          </>) : (<>
            <p><Badge tone={b.status === "done" ? "ok" : b.status === "stopped" || b.status === "declined" ? "bad" : "warn"}>{b.status}</Badge>{" "}
              {st?.armed_batch_id === b.id ? <Badge tone="warn">live processing ON</Badge> : <Badge tone="ok">live processing OFF</Badge>}</p>
            {b.approval_text && <p className="small">{b.approval_text}<br /><span className="muted">{b.approved_at && new Date(b.approved_at).toLocaleString()}</span></p>}
            {b.attestation && <p className="small muted">{b.attestation}</p>}
            <p className="small">Calls: {b.calls_done} done of {b.calls_planned} approved (reserved: {b.calls_used}).</p>
            {b.status === "done" && <form action={rerunLiveAnalysis}><input type="hidden" name="id" value={b.id} />
              <button title="Uses the saved Photoroom results only; nothing is sent">Re-run local analysis ($0)</button></form>}
            {b.stop_reason && <p className="small">{b.stop_reason}{b.finished_at && <span className="muted"> ({new Date(b.finished_at).toLocaleString()})</span>}</p>}
          </>)}
          <p><Link href="/studio">← Studio</Link></p>
        </Card>
      </div>
      <div style={{ marginTop: 16 }}>
        <Card title="Photos in this batch">
          <div className="thumbs">{photos.map((p) => (
            <Link key={p.id} href={`/studio/photos/${p.id}`} className="thumb">
              <img src={`/api/files/${p.original_path}?w=320`} alt={p.original_name} loading="lazy" />
              <div className="small muted">{p.width}×{p.height}</div>
              {p.attribution && <div className="small muted" title={p.attribution}>{p.attribution.split(",").slice(0, 2).join(",")}</div>}
            </Link>))}</div>
        </Card>
      </div>
    </Page>
  );
}

/** Side-by-side view of Photoroom's shadow styles for each photo of a shadow-style batch (watermarked sandbox output). */
async function ShadowGrid({ batchId, photos, styles }: { batchId: string; photos: { id: string; original_name: string; original_path: string }[]; styles: string[] }) {
  const vs = await (await db()).query<{ photo_id: string; path: string; params: { shadowStyle?: string } }>(
    "SELECT photo_id, path, params FROM photo_versions WHERE provider = 'photoroom-shadow-style' AND params->>'batchId' = $1", [batchId]);
  if (!vs.length) return null;
  return (
    <div style={{ marginTop: 16 }}>
      <Card title="Shadow comparison (Photoroom sandbox, watermarked)">
        <table className="small" style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead><tr><th>Original</th>{styles.map((s) => <th key={s}>{SHADOW_STYLES[s]?.label.split(":")[0] ?? s}</th>)}</tr></thead>
          <tbody>{photos.map((p) => (
            <tr key={p.id}>
              <td style={{ width: `${100 / (styles.length + 1)}%` }}><img loading="lazy" decoding="async" src={`/api/files/${p.original_path}?w=480`} alt={p.original_name} style={{ width: "100%" }} /></td>
              {styles.map((s) => { const v = vs.find((x) => x.photo_id === p.id && x.params.shadowStyle === s);
                return <td key={s}>{v ? <a href={`/api/files/${v.path}`} target="_blank"><img loading="lazy" decoding="async" src={`/api/files/${v.path}?w=480`} alt={s} style={{ width: "100%" }} /></a> : <span className="muted">not yet</span>}</td>; })}
            </tr>))}</tbody>
        </table>
        <p className="small muted">Pick the style in Studio → Settings and test libraries → Shadow style. Sandbox images are watermarked and never deliverable.</p>
      </Card>
    </div>);
}

/** Shadow-style test results in AutoStudio's studios: rows = photos, columns = styles, for the chosen studio. */
async function StyleGrid({ batchId, photos, styles }: { batchId: string; photos: { id: string; original_name: string; original_path: string }[]; styles: string[] }) {
  const vs = await (await db()).query<{ photo_id: string; path: string; params: { shadowStyle?: string; background?: string } }>(
    "SELECT photo_id, path, params FROM photo_versions WHERE provider = 'hybrid-photoroom-shadow' AND params->>'batchId' = $1 ORDER BY created_at DESC", [batchId]);
  if (!vs.length) return null;
  const studios = [...new Set(vs.map((v) => v.params.background).filter(Boolean))] as string[];
  return (<>{studios.map((st) => (
    <div key={st} style={{ marginTop: 16 }}>
      <Card title={`Shadow styles in: ${st} (sandbox, watermarked)`}>
        <table className="small" style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead><tr>{styles.map((s) => <th key={s}>{SHADOW_STYLES[s]?.label.split(":")[0] ?? s}</th>)}</tr></thead>
          <tbody>{photos.map((p) => (
            <tr key={p.id}>{styles.map((s) => { const v = vs.find((x) => x.photo_id === p.id && x.params.shadowStyle === s && x.params.background === st);
              return <td key={s} style={{ width: `${100 / styles.length}%` }}>{v ? <a href={`/api/files/${v.path}`} target="_blank"><img loading="lazy" decoding="async" src={`/api/files/${v.path}?w=420`} alt={s} style={{ width: "100%" }} /></a> : <span className="muted">not yet</span>}</td>; })}
            </tr>))}</tbody>
        </table>
      </Card>
    </div>))}</>);
}

/** Paid production batch: what will be sent, the maximum number of paid calls, your approval, then the results. */
async function ProductionBatch({ id, err }: { id: string; err?: string }) {
  const d = await db();
  const { productionPlan, productionCallsThisMonth, backgroundOf } = await import("@/lib/photo/production");
  const { SIMPLE_BACKGROUNDS } = await import("@/lib/jobs/photo-handlers");
  const b = (await d.query<{ id: string; status: string; photo_ids: string[]; unchanged_ids: string[]; operations: string[]; calls_planned: number; calls_used: number;
    calls_done: number; approval_text: string | null; approved_at: string | null; stop_reason: string | null; finished_at: string | null; purpose: string | null; steps: Record<string, string[]>; correction_reason: string | null }>("SELECT * FROM photo_batches WHERE id = $1", [id]))[0];
  const all = [...b.photo_ids, ...b.unchanged_ids];
  const photos = await d.query<{ id: string; original_name: string; original_path: string; attribution: string | null; width: number; height: number; shot_type: string | null; file_bytes: number }>(
    "SELECT id, original_name, original_path, attribution, width, height, shot_type, file_bytes FROM photos WHERE id = ANY($1::uuid[])", [all]);
  const byId = new Map(photos.map((p) => [p.id, p]));
  const results = await d.query<{ photo_id: string; path: string; provider: string; params: { background?: string; backgroundName?: string } }>(
    `SELECT DISTINCT ON (photo_id, provider, params->>'background') photo_id, path, provider, params FROM photo_versions
     WHERE photo_id = ANY($1::uuid[]) AND NOT sandbox AND provider IN ('photoroom-native', 'original-unchanged', 'interior-background') ORDER BY photo_id, provider, params->>'background', created_at DESC`, [all]);
  const interiorChecks = new Map((await d.query<{ photo_id: string; verdict: string }>(
    "SELECT DISTINCT ON (photo_id) photo_id, checks->>'verdict' verdict FROM photo_versions WHERE photo_id = ANY($1::uuid[]) AND NOT sandbox AND provider = 'interior-background' ORDER BY photo_id, created_at DESC", [all])).map((r) => [r.photo_id, r.verdict]));
  const nInterior = b.photo_ids.filter((x) => (b.steps?.[x] ?? []).length === 2).length;
  const plan = await productionPlan(d), used = await productionCallsThisMonth(d);
  const st = await liveState(d);
  const bg = backgroundOf(b);
  const mb = photos.filter((p) => b.photo_ids.includes(p.id)).reduce((s, p) => s + (p.file_bytes ?? 0), 0) / 1048576;
  const price = plan ? plan.monthly_price_usd / plan.subscription : 0.1;
  return (
    <Page title={b.purpose === "portfolio_test" ? "Paid production test batch" : "Paid production batch"} sub="Unwatermarked Photoroom results. Nothing is sent until you approve.">
      {err && <div className="card" style={{ borderColor: "#c33", marginBottom: 12 }}><b>Not approved:</b> {err.slice(0, 400)}</div>}
      <div className="grid two">
        <Card title="What will happen">
          <ul className="small">
            {b.correction_reason && <li><Badge tone="warn">correction</Badge> Reprocessing a photo that was already processed, because: <i>{b.correction_reason}</i>. This pays again for it.</li>}
            <li><b>{b.photo_ids.length - nInterior}</b> exterior photo(s): one call each with your <b>paid key</b>, background removal and Photoroom&apos;s shadow only.</li>
            <li><b>{nInterior}</b> interior photo(s): two outline calls each. Only scenery seen through the windshield, windows, sunroof or open doors is replaced, and only where both outlines agree it is not part of the vehicle. Seats, dashboard, screens, upholstery, tint, reflections, lighting and damage stay original. If nothing outside is visible, or separation is not safe, the original is kept and flagged for you.</li>
            <li className="muted">{mb.toFixed(0)} MB of originals in total.</li>
            <li>Maximum paid calls: <b>{b.calls_planned}</b> (about ${(b.calls_planned * price).toFixed(2)} of your subscription{plan ? `, ${plan.monthly_max_calls - used} left of your monthly maximum` : ""}). It can never use more.</li>
            <li><b>{b.unchanged_ids.length}</b> close-up(s) of vehicle parts delivered unchanged: no call.</li>
            <li>Background: <b>{SIMPLE_BACKGROUNDS[bg]?.name ?? bg}</b>{b.purpose === "portfolio_test" ? <>; the other backgrounds ({Object.values(SIMPLE_BACKGROUNDS).map((x) => x.name).join(", ")}) are made on this PC from the same result at no cost</> : null}.</li>
            <li>Not requested (refused by the app): relighting, beautify, AI backgrounds, expansion, upscaling or any change to the vehicle.</li>
            <li>Before every call your plan, allocation and balance are checked; after it, the balance must drop by exactly what that call uses (1 image, or 0.2 for the Remove Background outline). No retries. A photo already processed in paid production is reused, never paid twice.</li>
            <li>Every result waits for your approval before delivery or the portfolio.</li>
          </ul>
        </Card>
        <Card title="Your decision">
          {!plan && <p className="small"><Badge tone="warn">paid processing off</Badge> Confirm your subscription in <Link href="/settings?tab=photography#production">Settings</Link> first.</p>}
          {b.status === "awaiting_approval" ? (<>
            <form action={approveProductionBatch}>
              <input type="hidden" name="id" value={b.id} /><input type="hidden" name="max_calls" value={b.calls_planned} />
              <label className="row small" style={{ alignItems: "flex-start" }}><input type="checkbox" name="no_retry" required /> I understand a failed call is not retried and may still use an image.</label>
              <label className="row small" style={{ alignItems: "flex-start" }}><input type="checkbox" name="confirm" required /> I approve at most <b>{b.calls_planned}</b> paid Photoroom call(s) for the photos listed.</label>
              <button className="primary" style={{ marginTop: 10 }} disabled={!plan}>Approve paid batch</button>
            </form>
            <form action={declineBatch} style={{ marginTop: 8 }}><input type="hidden" name="id" value={b.id} /><button>Decline</button></form>
          </>) : (<>
            <p><Badge tone={b.status === "done" ? "ok" : b.status === "stopped" || b.status === "declined" ? "bad" : "warn"}>{b.status}</Badge>{" "}
              {st?.armed_batch_id === b.id ? <Badge tone="warn">paid processing ON</Badge> : <Badge tone="ok">paid processing OFF</Badge>}</p>
            {b.approval_text && <p className="small">{b.approval_text} <span className="muted">{b.approved_at && new Date(b.approved_at).toLocaleString()}</span></p>}
            <p className="small">Paid calls: {b.calls_done} done of at most {b.calls_planned}.</p>
            {["approved", "running"].includes(b.status) && <form action={stopProductionBatch}><input type="hidden" name="id" value={b.id} /><button>Stop now</button></form>}
            {b.stop_reason && <p className="small">{b.stop_reason}</p>}
            {b.status === "stopped" && b.approved_at && b.calls_used < b.calls_planned && plan && (
              <form action={resumeProductionBatch} style={{ marginTop: 8 }}><input type="hidden" name="id" value={b.id} />
                <label className="row small"><input type="checkbox" name="confirm" required /> Continue within this approval: at most {b.calls_planned - b.calls_used} more call(s); photos already done are reused.</label>
                <button className="primary">Continue batch</button></form>)}
            {results.length > 0 && <p className="small"><Link href="/studio/simple#review">Review the results →</Link></p>}
          </>)}
          <p><Link href="/studio/simple">← Studio</Link></p>
        </Card>
      </div>
      <Card title="Photos">
        <div className="thumbs">{all.map((pid) => { const p = byId.get(pid); if (!p) return null; const rs = results.filter((r) => r.photo_id === pid);
          return (<div key={pid} className="thumb">
            <img src={`/api/files/${p.original_path}?w=320`} alt={p.original_name} loading="lazy" />
            <div className="small">{b.photo_ids.includes(pid) ? <Badge tone="info">{(b.steps?.[pid] ?? []).length} paid call{(b.steps?.[pid] ?? []).length === 1 ? "" : "s"}</Badge> : <Badge>unchanged</Badge>} <span className="muted">{p.shot_type} · {p.width}×{p.height}</span>
              {interiorChecks.get(pid) && <> <Badge tone={interiorChecks.get(pid) === "unchanged" ? "ok" : "warn"}>{interiorChecks.get(pid) === "unchanged" ? "nothing outside to replace" : interiorChecks.get(pid) === "flagged" ? "kept original: check" : interiorChecks.get(pid)}</Badge></>}</div>
            {rs.map((r, i) => <a key={i} className="small" href={`/api/files/${r.path}`} target="_blank" rel="noreferrer">{r.provider === "original-unchanged" ? "original (unchanged)" : r.params.backgroundName ?? r.params.background ?? "result"} ↗</a>)}
            {["done", "stopped"].includes(b.status) && b.photo_ids.includes(pid) && <details className="small"><summary>Reprocess (paid, needs approval)</summary>
              <form action={prepareCorrection}><input type="hidden" name="photo" value={pid} /><input name="reason" required minLength={5} placeholder="What needs correcting" style={{ width: 170 }} /><button>Prepare</button></form></details>}
            {p.attribution && <div className="small muted" title={p.attribution}>{p.attribution.split(",").slice(0, 2).join(",")}</div>}
          </div>); })}</div>
      </Card>
    </Page>);
}
