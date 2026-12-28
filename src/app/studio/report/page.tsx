import Link from "next/link";
import { db } from "@/lib/db";
import { FLAWS } from "@/lib/photo/flaws";
import { Badge, Card, Empty, Page, Pager, pageOf } from "../../ui";
import { resumeMixedViews, resumeThrottled, rebuildAllExteriors, runIndependentChecks, importAutoLearn, changeRuleStatus, downloadModelFiles, makeNativeForAll, rebuildEnvironments, resumeUnreachable } from "../actions";

export default async function Report({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  const sp = await searchParams;
  const d = await db();
  // Summary over every result: only the small fields it needs (the full JSON is read only for the rows on screen).
  const all = await d.query<{ provider: string; changed: number | null; review: string | null; flaws: string[] | null }>(
    `SELECT v.provider, CASE WHEN v.provider = 'autostudio-compositor' THEN (v.checks->'preservation'->>'changed')::int END changed, r.verdict review, r.flaws
     FROM photo_versions v JOIN photos p ON p.id = v.photo_id
     LEFT JOIN LATERAL (SELECT verdict, flaws FROM version_reviews WHERE version_id = v.id ORDER BY created_at DESC LIMIT 1) r ON true`);
  const SIZE = 100;
  const pages = Math.max(1, Math.ceil(all.length / SIZE));
  const page = pageOf(sp.page, pages);
  const shown = await d.query<{ photo_id: string; name: string; tags: string[]; version_id: string; provider: string; background: string | null;
    verdict: string | null; nflags: number; critical: number; changed: number | null; ms: number | null; review: string | null; flaws: string[] | null }>(
    `WITH pg AS (SELECT v.id FROM photo_versions v JOIN photos p ON p.id = v.photo_id
                 ORDER BY p.original_name, v.created_at, v.id LIMIT $1 OFFSET $2)
     SELECT p.id photo_id, p.original_name name, p.tags, v.id version_id, v.provider, v.params->>'backgroundName' background,
       v.checks->>'verdict' verdict, jsonb_array_length(COALESCE(v.checks->'flags', '[]'::jsonb)) nflags,
       (SELECT count(*)::int FROM jsonb_array_elements(COALESCE(v.checks->'flags', '[]'::jsonb)) f WHERE f->>'severity' = 'critical') critical,
       (v.checks->'preservation'->>'changed')::int changed, (v.checks->>'ms')::int ms, r.verdict review, r.flaws
     FROM pg JOIN photo_versions v ON v.id = pg.id JOIN photos p ON p.id = v.photo_id
     LEFT JOIN LATERAL (SELECT verdict, flaws FROM version_reviews WHERE version_id = v.id ORDER BY created_at DESC LIMIT 1) r ON true
     ORDER BY p.original_name, v.created_at, v.id`, [SIZE, (page - 1) * SIZE]);
  const rows = all;
  const autoCodes = await d.query<{ code: string; label: string; n: number }>(
    `SELECT f->>'code' code, max(f->>'label') label, count(*)::int n FROM photo_versions v, jsonb_array_elements(COALESCE(v.checks->'flags', '[]'::jsonb)) f
     WHERE v.provider = 'autostudio-compositor' GROUP BY 1 ORDER BY 3 DESC`);
  // the summary counts use every result; the table shows them a page at a time (5,500+ rows made a 7 MB page)
  const reviewed = rows.filter((r) => r.review);
  const flawCounts = new Map<string, number>();
  for (const r of reviewed) for (const f of r.flaws ?? []) flawCounts.set(f, (flawCounts.get(f) ?? 0) + 1);
  const labels = Object.fromEntries(FLAWS);
  const ours = rows.filter((r) => r.provider === "autostudio-compositor");
  const pres = ours.filter((r) => r.changed === 0).length;
  const fails = await d.query<{ kind: string; last_error: string; n: number }>(
    "SELECT kind, last_error, count(*)::int n FROM jobs WHERE status = 'failed' GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 20");
  const { routeRecommendations } = await import("@/lib/photo/autolearn");
  const { modelStatus } = await import("@/lib/photo/models");
  const { reviewQueue } = await import("@/lib/photo/review-queue");
  const { reviewTimes } = await import("@/lib/photo/quality");
  const queue = await reviewQueue(d, 1000), rt = await reviewTimes(d);
  const { rules } = await import("@/lib/photo/rules");
  const recs = await routeRecommendations(d), engineRules = await rules(d);
  // evidence for the proposed removal audit: newest result per photo built by an engine that measures it
  const audit = (await d.query<{ measured: number; flagged: number; photos: number }>(`SELECT count(*)::int measured,
      count(*) FILTER (WHERE jsonb_array_length(COALESCE(checks->'analysis'->'removalAudit'->'flags', '[]'::jsonb)) > 0)::int flagged, count(DISTINCT photo_id)::int photos
    FROM (SELECT DISTINCT ON (photo_id) photo_id, checks FROM photo_versions WHERE provider = 'hybrid-photoroom-shadow' AND checks->'analysis'->'removalAudit' IS NOT NULL ORDER BY photo_id, created_at DESC) x`))[0];
  const fl = await d.query<{ category: string; n: number }>("SELECT category, count(*)::int n FROM failure_cases GROUP BY 1 ORDER BY 2 DESC");
  const checks = await d.query<{ model: string; flags: string[]; ms: number; rss_mb: number | null }>("SELECT model, flags, ms, rss_mb FROM outline_checks");
  const median = (a: number[]) => { const x = [...a].sort((p, q) => p - q); return x[Math.floor(x.length / 2)] ?? 0; };
  return (
    <Page title="Photography test report" sub="Every result, its automatic findings and your review. Nothing here is production-ready until reviewed.">
      <div className="grid">
        <Card title="Review">
        <p className="small">{queue.length} result(s) waiting for your decision, ordered so likely genuine problems come first ({queue.filter((q) => q.rank >= 3).length} where the independent outline check disagrees).
          {queue[0] && <> <a href={`/studio/photos/${queue[0].photo_id}?queue=1`}><b>Start reviewing</b></a> (each decision opens the next photo).</>}</p>
        <form action={makeNativeForAll} style={{ marginTop: 6 }}><button>Make Photoroom-only results for comparison ($0, from stored responses)</button></form>
        <p className="small muted">Measured review time: {rt.reviews ? `${rt.reviews} decisions · median ${rt.medianSecondsNormal ?? "-"} s without findings, ${rt.medianSecondsFlagged ?? "-"} s with findings, ${rt.medianSecondsWhenCorrectionNeeded ?? "-"} s when a correction was needed` + (rt.projectedHours ? ` · at this pace 1,000 photos take ${rt.projectedHours[1000]} h` : "") : "no timed decisions yet"}.</p>
      </Card>
      <Card title="Results"><div className="stat">{rows.length}</div><p className="small muted">{ours.length} AutoStudio studio · {rows.length - ours.length} Photoroom comparison</p></Card>
        <Card title="Vehicle pixels preserved"><div className="stat">{pres}/{ours.length}</div><p className="small muted">studio results with 0 changed vehicle pixels</p></Card>
        <Card title="Reviewed"><div className="stat">{reviewed.length}/{rows.length}</div>
          <p className="small muted">{reviewed.filter((r) => r.review === "acceptable").length} acceptable · {reviewed.filter((r) => r.review === "needs_correction").length} need correction · {reviewed.filter((r) => r.review === "unacceptable").length} unacceptable</p></Card>
      </div>
      {(await (await db()).query<{ n: number }>("SELECT count(*)::int n FROM usage_events WHERE state <> 'done'"))[0].n > 0 && <p className="small"><Badge tone="warn">uncertain calls</Badge> {(await (await db()).query<{ n: number }>("SELECT count(*)::int n FROM usage_events WHERE state <> 'done'"))[0].n} call(s) were interrupted (sleep, restart) before an answer arrived: counted against the free allowance to be safe, and re-sent only when no result was saved.</p>}
      <div style={{ marginTop: 16 }}><Card title="Independent outline check (local, $0)">
        <p className="small muted">An independent model (ISNet, on this PC) outlines each exterior and mixed view; where it and Photoroom disagree
        (another vehicle attached, an obstruction, a part left out) the photo goes to a person. It never cuts a vehicle. Photoroom's text-guided
        outlines (reflections, main vehicle only) were retired after failing 15/15 and 20/20 tests.</p>
        {["rfdetr-seg-medium", "isnet-general-use", "birefnet-general-lite"].map((m) => { const c = checks.filter((x) => x.model === m); return (
          <p key={m} className="small"><b>{m}</b>: {c.length} checked · {c.filter((x) => x.flags.length).length} disagree{c.length ? ` · median ${median(c.map((x) => x.ms))} ms per photo` : ""}{c.some((x) => x.rss_mb) ? ` · memory up to ${Math.max(...c.map((x) => x.rss_mb ?? 0))} MB` : ""}</p>); })}
        <p className="small" style={{ marginTop: 6 }}><b>Models under evaluation</b> (free, licence-checked, hash-verified; not used for production masks): {modelStatus().map((m) => `${m.id} ${m.present}/${m.files} files`).join(" · ")}</p>
        <form action={downloadModelFiles}><button>Download the listed model files (free)</button></form>
        <form action={runIndependentChecks}><button>Check every exterior and mixed view with ISNet ($0)</button></form>
        <form action={runIndependentChecks}><input type="hidden" name="model" value="rfdetr-seg-medium" /><button>Check with RF-DETR-Seg (experimental, $0)</button></form>
        <form action={runIndependentChecks}><input type="hidden" name="model" value="birefnet-general-lite" /><button>Benchmark BiRefNet-lite on the same photos ($0, ~15 s per photo)</button></form></Card>
        <Card title="AutoLearn failure library">
        <p className="small muted">Every failure found by looking at results, with its route, engine, outline evidence, correction, outcome,
        independent validation and regression result. Quality figures by category and route: <a href="/api/studio/quality-metrics">quality metrics</a>.</p>
        <p className="small">{fl.length ? fl.map((f) => `${f.category}: ${f.n}`).join(" · ") : "Not loaded yet."}</p>
        <form action={importAutoLearn}><button>Load the documented review and failure registry</button></form>
        <p className="small" style={{ marginTop: 8 }}><b>Route recommendations</b> (never applied automatically)</p>
        <table><tbody>{recs.map((r) => <tr key={r.route}><td className="small">{r.route}</td><td className="small">{r.tuning ? `tuning ${r.tuning.success ?? "-"}` : ""}</td><td className="small muted">{r.recommendation}</td></tr>)}</tbody></table>
        <p className="small" style={{ marginTop: 8 }}><b>Engine rules</b> (revert turns a correction off for every later result; earlier results are kept)</p>
        <table><tbody>{engineRules.map((r) => <tr key={r.rule}><td className="small">{r.engine} {r.introduced_in}</td><td className="small" title={r.description}>{r.rule}</td>
          <td><Badge tone={r.status === "reverted" ? "warn" : r.status === "active" ? "ok" : undefined}>{r.status}</Badge></td><td className="small muted">{r.rule === "removalAudit" ? `would flag ${audit.flagged} of ${audit.measured} rebuilt photos` : r.validation ?? ""}</td>
          <td><form action={changeRuleStatus}><input type="hidden" name="rule" value={r.rule} /><input type="hidden" name="status" value={r.status === "reverted" ? "active" : "reverted"} />
          <button>{r.status === "reverted" ? "Restore" : "Revert"}</button></form></td></tr>)}</tbody></table></Card>
        <Card title="Throttled by Photoroom"><p className="small muted">Approved jobs that Photoroom refused with "throttled" (HTTP 429, nothing charged) wait until the time Photoroom gave. Same jobs: nothing is sent twice.</p>
        <form action={resumeThrottled}><button>Resume throttled approved jobs</button></form>
        <form action={resumeMixedViews} style={{ marginTop: 6 }}><button title="Approved steps that never started (mixed-view full tests, crowded-lot main-vehicle outlines): one approved call each, never twice">Resume approved steps that never started</button></form></Card>
        <Card title="Exterior engine update"><p className="small muted">Rebuilds the newest saved Photoroom result of every exterior photo with the current engine, in the background. $0, nothing is sent.</p>
        <form action={rebuildAllExteriors}><button>Rebuild all exteriors with the current engine ($0)</button></form></Card></div>
      <div className="grid two" style={{ marginTop: 16 }}>
        <Card title="Automatic findings (studio results)">
          {autoCodes.length ? <table><tbody>{autoCodes.map((c) => <tr key={c.code}><td className="small">{c.label}</td><td>{c.n}</td></tr>)}</tbody></table> : <Empty>None yet.</Empty>}
        </Card>
        <Card title="Flaws found in review">
          {flawCounts.size ? <table><tbody>{[...flawCounts.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => <tr key={k}><td className="small">{labels[k] ?? k}</td><td>{n}</td></tr>)}</tbody></table> : <Empty>No reviews yet.</Empty>}
        </Card>
        <Card title="Generated environments">
          <form action={rebuildEnvironments} className="small"><button title="No Photoroom call: uses the environment images already received">Rebuild generated-environment results with the current engine ($0)</button></form>
        </Card>
        <Card title="Failed jobs">
          {fails.some((f) => String(f.last_error).startsWith("Could not reach Photoroom")) && (
            <form action={resumeUnreachable} className="small" style={{ marginBottom: 8 }}>
              <button title="Same approved jobs, not new ones: nothing was sent when the connection failed, and no free call was counted">Resume approved jobs that could not reach Photoroom</button>
            </form>)}
          {fails.length ? <table><tbody>{fails.map((f, i) => <tr key={i}><td className="small">{f.kind}</td><td className="small">{f.last_error}</td><td>{f.n}</td></tr>)}</tbody></table> : <Empty>No failed jobs.</Empty>}
        </Card>
      </div>
      <div style={{ marginTop: 16 }}>
        <Card title={`All results (${rows.length.toLocaleString()})`}>
          <Pager page={page} pages={pages} total={rows.length} size={SIZE} href={(p) => `?page=${p}#results`} noun="results" />
          {rows.length ? (
            <table id="results">
              <thead><tr><th>Photo</th><th>Tags</th><th>Method</th><th>Automatic</th><th>Pixels</th><th>Time</th><th>Review</th></tr></thead>
              <tbody>{shown.map((r) => (
                <tr key={r.version_id}>
                  <td className="small"><Link href={`/studio/photos/${r.photo_id}`}>{r.name}</Link></td>
                  <td className="small">{r.tags.join(", ")}</td>
                  <td className="small">{r.provider === "photoroom-ai-shadow" ? "Photoroom AI shadow" : r.background}</td>
                  <td><Badge tone={r.critical ? "bad" : r.nflags ? "warn" : "ok"}>{r.critical ? `${r.critical} critical` : r.nflags ? `${r.nflags} finding(s)` : "none"}</Badge></td>
                  <td className="small">{r.changed === null ? "-" : r.changed === 0 ? "identical" : `${r.changed} changed`}</td>
                  <td className="small">{r.ms ? `${(r.ms / 1000).toFixed(1)} s` : "-"}</td>
                  <td className="small">{r.review ? r.review.replace("_", " ") : <span className="muted">not reviewed</span>}</td>
                </tr>))}</tbody>
            </table>) : <Empty>No results yet.</Empty>}
          <Pager page={page} pages={pages} total={rows.length} size={SIZE} href={(p) => `?page=${p}#results`} noun="results" />
        </Card>
      </div>
    </Page>
  );
}
