// Studio overview: where photography work stands, and the next thing to do.
import Link from "next/link";
import { db } from "@/lib/db";
import { reviewQueue } from "@/lib/review-queue";
import { demoAuth } from "@/lib/demos";

export const dynamic = "force-dynamic";

export default async function StudioHome() {
  const d = await db();
  const [q, jobs, scenes, da] = await Promise.all([
    reviewQueue(d),
    d.query<{ status: string; n: number }>(`SELECT status, count(*)::int n FROM jobs WHERE (kind LIKE 'photo.%' OR kind LIKE 'scene.%') AND status IN ('queued', 'running')
      AND (status = 'running' OR run_after <= now() + interval '10 minutes') GROUP BY 1`),
    d.query<{ status: string; n: number; held: number }>("SELECT status, count(*)::int n, count(*) FILTER (WHERE analysis ? 'hold')::int held FROM scenes GROUP BY 1"),
    demoAuth(d),
  ]);
  const running = jobs.find((j) => j.status === "running")?.n ?? 0, queued = jobs.find((j) => j.status === "queued")?.n ?? 0;
  const pending = q.reduce((a, r) => a + r.pending, 0), approved = q.reduce((a, r) => a + r.approved, 0);
  const toConfirm = scenes.filter((s) => s.status !== "locked").reduce((a, s) => a + s.n, 0), held = scenes.reduce((a, s) => a + s.held, 0);
  const complete = q.filter((r) => r.pending === 0 && r.approved > 0).length;
  return (
    <>
      <div className="ds-head"><div><h1>Studio</h1><p>Your photography workspace. Choose what to do next.</p></div>
        <div className="ds-actions"><Link className="btn primary" href="/studio/new">Create job</Link></div></div>
      <div className="ds-tiles">
        <Link className="ds-tile" href="/studio/new"><b>Create job</b><span>Dealership, vehicles, collection and branding, step by step.</span></Link>
        <Link className="ds-tile" href="/studio/autoscene"><span className="ds-tile-n">{toConfirm}</span><b>Galleries to confirm</b><span>{held ? `${held} on hold for a check · ` : ""}one click per vehicle before anything renders</span></Link>
        <Link className="ds-tile" href="/studio"><span className="ds-tile-n">{running + queued}</span><b>Active jobs</b><span>{running} running now · {queued} waiting</span></Link>
        <Link className="ds-tile" href="/studio/review"><span className="ds-tile-n">{pending}</span><b>Review photographs</b><span>waiting for your decision · {approved} approved</span></Link>
        <Link className="ds-tile" href="/studio/galleries"><span className="ds-tile-n">{complete}</span><b>Completed jobs</b><span>vehicles fully reviewed with approved photos</span></Link>
      </div>
      <div className="ds-cols">
        <section className="ds-panel">
          <div className="ds-panel-head"><h2>Waiting for review</h2><Link href="/studio/review">All</Link></div>
          <ul className="ds-rows">{q.filter((r) => r.pending > 0).slice(0, 8).map((r) => (
            <li key={r.tag}><Link className="ds-row-main" href={`/studio/workspace?tag=${encodeURIComponent(r.tag)}`}><b style={{ textTransform: "capitalize" }}>{r.vehicle}</b><span className="ds-row-sub">{r.dealer ?? "Sample and test photography"}</span></Link>
              <span className="ds-row-end">{r.pending} to review</span></li>))}
            {pending === 0 && <li className="ds-empty">Nothing is waiting for review.</li>}</ul>
        </section>
        <div>
          <section className="ds-panel">
            <div className="ds-panel-head"><h2>Collections offered for sale</h2><Link href="/portfolio?collection=1">Styles</Link></div>
            <ul className="ds-rows">
              <li><span className="ds-row-main"><b>Traditional Showroom</b><span className="ds-row-sub">daylight, tube or spotlight ceilings</span></span><span className="ds-pill ok">launch</span></li>
              <li><span className="ds-row-main"><b>Luxury Charcoal Studio</b><span className="ds-row-sub">dark premium studio</span></span><span className="ds-pill ok">launch</span></li>
              <li><span className="ds-row-main"><b>Gray studio, white booth, outdoor lot, landscape</b><span className="ds-row-sub">testing only, not for client work</span></span><span className="ds-pill warn">experimental</span></li>
            </ul>
          </section>
          {da && <section className="ds-panel">
            <div className="ds-panel-head"><h2>Demonstration allowance</h2><Link href="/studio/autoscene#demos">Demonstrations</Link></div>
            <ul className="ds-rows">
              <li><span className="ds-row-main">Credits used</span><span className="ds-row-end">{da.used} of {da.max}</span></li>
              <li><span className="ds-row-main">Dealerships</span><span className="ds-row-end">{Object.keys(da.caps).length} of {da.maxDealers}</span></li>
              <li><span className="ds-row-main">Available from</span><span className="ds-row-end">{new Date(da.startsAt).toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" })}</span></li>
            </ul>
          </section>}
        </div>
      </div>
    </>
  );
}
