import Link from "next/link";
import { db } from "@/lib/db";
import { ACCESS_LABELS } from "@/lib/discover";
import { Badge, Card, Empty, Page } from "../../ui";

type Snap = { phone?: string | null; phone_verified?: boolean; email?: string | null; inventory_size?: number | null; access_status?: string | null; cluttered?: number | null;
  studio?: number | null; analyzed?: number | null; best_width?: number | null; photos_measured?: number | null; measured_at?: string | null; score?: number | null; stage?: string; method?: string | null };
const pct = (v: number | null | undefined) => (v == null ? "—" : `${Math.round(v * 100)}%`);

export default async function Verification({ searchParams }: { searchParams: Promise<{ batch?: string }> }) {
  const { batch } = await searchParams;
  const d = await db();
  const batches = await d.query<{ batch: string; n: number; at: string }>("SELECT batch, count(*)::int n, min(started_at)::text at FROM research_checks WHERE batch IS NOT NULL GROUP BY batch ORDER BY min(started_at) DESC LIMIT 10");
  const b = batch ?? batches[0]?.batch;
  const queued = b ? Number((await d.query<{ n: number }>("SELECT count(*)::int n FROM jobs WHERE kind = 'research.check_site' AND payload->>'batch' = $1 AND status IN ('queued', 'running')", [b]))[0].n) : 0;
  const rows = b ? await d.query<{ id: string; name: string; flag: { status: string; from: number | null; to: number; note: string } | null; reviewed: boolean; awaiting: boolean; ms: number | null; requests: number | null; policy: string | null; before: Snap | null; after: Snap | null; changes: Record<string, unknown> | null; notes: string[] | null; error: string | null }>(
    `SELECT x.id, x.name, x.inventory_flag flag,
       (EXISTS (SELECT 1 FROM visual_reviews v WHERE v.dealership_id = x.id) OR x.photo_assessment->>'clutter_method' = 'visual') reviewed,
       (x.stage IN ('discovered', 'qualified') AND x.access_status = 'allowed' AND NOT x.is_test
         AND EXISTS (SELECT 1 FROM dealer_listings l WHERE l.dealership_id = x.id AND jsonb_array_length(COALESCE(l.photo_urls, '[]'::jsonb)) > 0)
         AND NOT EXISTS (SELECT 1 FROM visual_reviews v WHERE v.dealership_id = x.id)) awaiting,
       c.ms, c.requests, c.policy, c.before, c.after, c.changes, c.notes, c.error FROM research_checks c JOIN dealerships x ON x.id = c.dealership_id
     WHERE c.batch = $1 ORDER BY c.started_at`, [b]) : [];
  const measuredNow = (r: (typeof rows)[number]) => !!r.after?.best_width && ((!!r.after.measured_at && r.after.measured_at !== r.before?.measured_at)
    || !!(r.changes as Record<string, unknown> | null)?.best_width || r.after.method === "rfdetr-bg-v1");
  const done = rows.length, ok = rows.filter((r) => r.policy === "allowed").length, measured = rows.filter(measuredNow);
  const photoCounts = measured.map((r) => r.after?.photos_measured).filter((n): n is number => n != null);
  const reviewed = rows.filter((r) => r.reviewed).length, awaiting = rows.filter((r) => r.awaiting).length;
  const ms = rows.map((r) => r.ms ?? 0).sort((a, c) => a - c);
  const comparable = rows.filter((r) => r.before?.cluttered != null && r.after?.method === "rfdetr-bg-v1" && r.after?.cluttered != null && r.before?.method !== "rfdetr-bg-v1");
  const agree = comparable.filter((r) => (r.before!.cluttered! >= 0.5) === (r.after!.cluttered! >= 0.5)).length;
  return (
    <Page title="Website verification" sub="What each dealership's own website shows now, compared with what was on record.">
      <p className="small"><Link href="/discover">← Discover</Link></p>
      {batches.length > 1 && <p className="small">Runs: {batches.map((x) => <Link key={x.batch} href={`?batch=${x.batch}`} className={x.batch === b ? "active" : ""} style={{ marginRight: 10 }}>{new Date(x.at).toLocaleString()} ({x.n})</Link>)}</p>}
      <div className="grid">
        <Card title="Progress"><div className="stat">{done}<span className="small muted"> checked</span></div><p className="small muted">{queued ? `${queued} still in the queue (one site at a time, at most 1 request every 2 s)` : "Finished."}</p></Card>
        <Card title="Website access"><div className="stat">{ok}<span className="small muted"> of {done}</span></div><p className="small muted">allowed automated checks; the rest were respected and stopped.</p></Card>
        <Card title="Listing photos">
          <p className="small"><b>{measured.length}</b> dealerships with photo resolution measured</p>
          <p className="small"><b>{photoCounts.length ? photoCounts.reduce((a, c) => a + c, 0) : "—"}</b> photographs measured{photoCounts.length < measured.length ? <span className="muted"> (counted from 23 Dec)</span> : null}</p>
          <p className="small"><b>{reviewed}</b> with backgrounds reviewed by you</p>
          <p className="small"><b>{awaiting}</b> awaiting your <Link href="/discover/review">visual review</Link></p>
          <p className="small muted">Only the size is measured here; backgrounds are judged by you. Images are not kept.</p></Card>
        <Card title="Time per dealership"><div className="stat">{ms.length ? `${Math.round(ms[Math.floor(ms.length / 2)] / 1000)} s` : "—"}</div><p className="small muted">median{ms.length ? `, longest ${Math.round(ms[ms.length - 1] / 1000)} s` : ""}</p></Card>
      </div>
      {comparable.length > 0 && <p className="small">Background check: the automatic reading agreed with the original AutoStudio on {agree} of {comparable.length} dealerships. A calibration run on dealerships known to be clean showed it calls almost everything busy, so it was withdrawn: backgrounds now come from the original measurement or your own visual check.</p>}
      <Card>
        {rows.length ? (
          <table className="list"><thead><tr><th>Dealership</th><th>Website access</th><th>Phone</th><th>Inventory</th><th>Photos</th><th>Time</th></tr></thead>
            <tbody>{rows.map((r) => {
              const a = r.after ?? {}, p = r.before ?? {};
              const acc = ACCESS_LABELS[r.policy ?? "unknown"] ?? ACCESS_LABELS.unknown;
              return (
                <tr key={r.id + (r.ms ?? 0)}>
                  <td><Link href={`/prospects/${r.id}`}><b>{r.name}</b></Link>{r.error && <div className="small"><Badge tone="bad">error</Badge> {r.error.slice(0, 120)}</div>}</td>
                  <td className="small"><Badge tone={acc.tone}>{acc.label}</Badge>{(r.notes ?? []).slice(0, 1).map((n) => <div key={n} className="muted">{n}</div>)}</td>
                  <td className="small">{a.phone ?? "—"} {a.phone_verified ? <Badge tone="ok">on their site</Badge> : <Badge>not confirmed</Badge>}{p.phone && p.phone !== a.phone && <div className="muted">was {p.phone}</div>}</td>
                  <td className="small">{a.inventory_size ?? "—"}{p.inventory_size != null && p.inventory_size !== a.inventory_size && <div className="muted">was {p.inventory_size}</div>}
                    {r.flag && <div title={r.flag.note}><Badge tone={r.flag.status === "uncertain" ? "warn" : r.flag.status === "confirmed" ? "ok" : "info"}>{r.flag.status === "uncertain" ? "large change: uncertain" : r.flag.status === "confirmed" ? `confirmed: ${r.flag.to}` : "large change: dealer's stated total"}</Badge></div>}</td>
                  <td className="small">{a.method === "rfdetr-bg-v1" ? <>{a.analyzed} vehicles · {a.best_width ?? "?"} px <span className="muted">(automatic background reading withdrawn: unreliable)</span></>
                    : measuredNow(r) ? <>photo size {a.best_width} px{a.photos_measured ? <span className="muted"> · {a.photos_measured} photos</span> : null}</> : <span className="muted">photos not measured</span>}
                    {p.cluttered != null && p.method !== "rfdetr-bg-v1" && <div className="muted">original: {pct(p.cluttered)} busy, {p.best_width ?? "?"} px</div>}</td>
                  <td className="small">{r.ms != null ? `${Math.round(r.ms / 1000)} s` : "—"}{r.requests ? <div className="muted">{r.requests} requests</div> : null}</td>
                </tr>);
            })}</tbody></table>
        ) : <Empty>No verification run yet.</Empty>}
      </Card>
    </Page>
  );
}
