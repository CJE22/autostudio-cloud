import { db } from "@/lib/db";
import { Card, Empty, Page } from "../../ui";
import { runSiglipBenchmark, setSiglipEnabled } from "../actions";

type Score = { n: number; accuracy: number; exteriorInteriorSplit: number; confidentShare: number; confidentAccuracy: number | null; confidentWrong: number;
  interiorAsExterior: number; interiorAsExteriorConfident: number; byType: Record<string, { n: number; correct: number }> };
type Report = { photos: number; newlyEmbedded: number; threads: number; storage: { modelBytes: number };
  timing: { loadMs: number; firstLoad: boolean; perPhotoMs: { median: number; p95: number; max: number }; cpuMsPerPhoto: number; batchMs: number; photosPerMinute: number | null };
  memory: { rssBeforeMB: number; rssLoadedMB: number; rssPeakMB: number; rssEndMB: number };
  responsiveness: { mainThreadDelayMs: { p95: number; max: number }; healthPingMs: { median: number; p95: number; max: number; n: number } };
  holdout?: { photos: number; labelled: number; mistakes: { name: string; truth: string; siglip: { type: string; confidence: number }; source: string }[] }; skipped?: string[];
  accuracy: Record<string, Score>; mistakes: { name: string; truth: string; siglip: { type: string; confidence: number }; source: string }[] };

const LABEL: Record<string, string> = {
  siglipCombined: "SigLIP (zero-shot + your examples)", holdoutNewVehicles: "SigLIP on hold-out vehicles (decision rule)", siglipZeroShot: "SigLIP zero-shot only", siglipExamplesNewVehicle: "SigLIP examples, unseen vehicle",
  existingNameAndImage: "Existing (file name + image)", existingImageOnly: "Existing (image only)",
};
const p = (x: number | null) => (x == null ? "–" : `${Math.round(x * 1000) / 10}%`);

export default async function Classify() {
  const d = await db();
  const r = (await d.query<{ report: Report; created_at: string }>("SELECT report, created_at FROM classifier_benchmarks ORDER BY created_at DESC LIMIT 1"))[0];
  const enabled = !!(await d.query<{ value: { enabled?: boolean } }>("SELECT value FROM app_settings WHERE key = 'siglip'"))[0]?.value.enabled;
  const mon = (await d.query<{ n: number; day_n: number; ms: number | null; p95: number | null; loop: number | null }>(
    `SELECT count(*)::int n, count(*) FILTER (WHERE created_at > now() - interval '1 day')::int day_n, avg(ms)::float ms,
       percentile_cont(0.95) WITHIN GROUP (ORDER BY ms)::float p95, max(loop_delay_ms)::float loop
     FROM (SELECT * FROM photo_embeddings ORDER BY created_at DESC LIMIT 200) e`))[0];
  const pending = (await d.query<{ n: number }>("SELECT count(*)::int n FROM photos WHERE shot_type_source = 'auto' AND (shot_type_confidence IS NULL OR shot_type_confidence < 0.8)"))[0].n;
  const { siglipRunning } = await import("@/lib/photo/siglip-pool");
  const rss = Math.round(process.memoryUsage().rss / 2 ** 20);
  const running = (await d.query<{ n: number }>("SELECT count(*)::int n FROM jobs WHERE kind = 'siglip.benchmark' AND status IN ('queued', 'running')"))[0].n;
  return (
    <Page title="Photo-type recognition lab" sub="Local test of Google SigLIP base (Apache-2.0). Runs on this computer only, $0. Not used for photo types until you decide.">
      <Card title={`SigLIP engine: ${enabled ? "on" : "off"}`}>
        <p className="small muted">When on, every new photo also gets a SigLIP suggestion in the background (the model loads only then and is released 3 minutes later; results are cached). A suggestion is used without your confirmation only when SigLIP's two methods agree at 80% or more; exterior needs 90% and no interior word in the file name. Types you set are never changed.</p>
        <form action={setSiglipEnabled}><input type="hidden" name="on" value={enabled ? "no" : "yes"} /><button>{enabled ? "Turn SigLIP off" : "Turn SigLIP on"}</button></form>
      </Card>
      <Card title="Monitoring">
        <p className="small">{mon.n} photos analysed and cached ({mon.day_n} in the last 24 h) · {mon.ms ? Math.round(mon.ms) : "–"} ms average, p95 {mon.p95 ? Math.round(mon.p95) : "–"} ms (last 200) · longest website hold-up while analysing {mon.loop != null ? Math.round(mon.loop) : "–"} ms · server memory now {rss} MB · model {siglipRunning() ? "loaded" : "not loaded"} · {pending} suggestion(s) waiting for your confirmation</p>
      </Card>
      <form action={runSiglipBenchmark}><button disabled={running > 0}>{running ? "Benchmark running…" : "Run SigLIP benchmark on all confirmed photos"}</button></form>
      {!r ? <Empty>No benchmark yet. The first run downloads the pinned model files once (about 211 MB).</Empty> : (<>
        <p className="small muted">Last run {new Date(r.created_at).toLocaleString()} · {r.report.photos} photos ({r.report.newlyEmbedded} analysed now, the rest cached)</p>
        <div className="grid">
          <Card title="Speed"><div className="stat">{r.report.timing.perPhotoMs.median} ms</div>
            <p className="small muted">per photo (p95 {r.report.timing.perPhotoMs.p95} ms) · {r.report.timing.photosPerMinute ?? "–"} photos/min · model load {Math.round(r.report.timing.loadMs / 1000)} s{r.report.timing.firstLoad ? " (incl. download)" : ""} · {r.report.threads} threads</p></Card>
          <Card title="Memory"><div className="stat">+{r.report.memory.rssPeakMB - r.report.memory.rssBeforeMB} MB</div>
            <p className="small muted">server {r.report.memory.rssBeforeMB} → peak {r.report.memory.rssPeakMB} MB; released 3 min after the last job</p></Card>
          <Card title="Website while busy"><div className="stat">{r.report.responsiveness.healthPingMs.median} ms</div>
            <p className="small muted">health page median (p95 {r.report.responsiveness.healthPingMs.p95}, max {r.report.responsiveness.healthPingMs.max} ms, {r.report.responsiveness.healthPingMs.n} checks)</p></Card>
          <Card title="Storage"><div className="stat">{Math.round(r.report.storage.modelBytes / 2 ** 20)} MB</div><p className="small muted">model files in data/models</p></Card>
        </div>
        <Card title="Accuracy on your confirmed photos">
          <table><thead><tr><th>Method</th><th>Exact type</th><th>Exterior vs interior</th><th>Confident (≥80%)</th><th>Confident accuracy</th><th>Confident wrong</th><th>Interior called exterior</th></tr></thead>
            <tbody>{Object.entries(r.report.accuracy).map(([k, s]) => (
              <tr key={k}><td>{LABEL[k] ?? k}</td><td>{p(s.accuracy)}</td><td>{p(s.exteriorInteriorSplit)}</td><td>{p(s.confidentShare)}</td><td>{p(s.confidentAccuracy)}</td><td>{s.confidentWrong}</td>
                <td>{s.interiorAsExterior} ({s.interiorAsExteriorConfident} confident)</td></tr>))}</tbody></table>
        </Card>
        <Card title="By photo type (SigLIP combined)">
          <table><tbody>{Object.entries(r.report.accuracy.siglipCombined.byType).map(([t, b]) => <tr key={t}><td>{t}</td><td>{b.correct}/{b.n}</td></tr>)}</tbody></table>
        </Card>
        {r.report.holdout && <Card title={`Hold-out photos (never used for tuning): ${r.report.holdout.labelled} labelled of ${r.report.holdout.photos}`}>
          {r.report.holdout.mistakes.length ? <table><tbody>{r.report.holdout.mistakes.map((m, i) => <tr key={i}><td className="small">{m.name}</td><td>{m.truth}</td><td>→ {m.siglip.type} ({Math.round(m.siglip.confidence * 100)}%){m.siglip.confidence >= 0.8 ? " ⚠ confident" : ""}</td><td className="small muted">{m.source}</td></tr>)}</tbody></table> : <Empty>No mistakes.</Empty>}
          {r.report.skipped?.length ? <p className="small muted">Skipped (unreadable): {r.report.skipped.join("; ")}</p> : null}
        </Card>}
        <Card title="Mistakes (SigLIP combined)">
          {r.report.mistakes.length ? <table><tbody>{r.report.mistakes.map((m, i) => <tr key={i}><td className="small">{m.name}</td><td>{m.truth}</td><td>→ {m.siglip.type} ({Math.round(m.siglip.confidence * 100)}%)</td><td className="small muted">{m.source}</td></tr>)}</tbody></table> : <Empty>None.</Empty>}
        </Card>
      </>)}
    </Page>
  );
}
