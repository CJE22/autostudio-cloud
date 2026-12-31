// Review photographs: one queue for everything that needs your decision, grouped by dealership and vehicle, with
// progress. Opening a vehicle goes to the review workspace (large comparison, filmstrip, keyboard shortcuts).
import Link from "next/link";
import { db } from "@/lib/db";
import { reviewQueue } from "@/lib/review-queue";

export const dynamic = "force-dynamic";

export default async function ReviewHub({ searchParams }: { searchParams: Promise<{ all?: string }> }) {
  const sp = await searchParams;
  const rows = await reviewQueue(await db());
  const shown = sp.all === "1" ? rows : rows.filter((r) => r.pending > 0 || r.correction > 0);
  const groups = new Map<string, typeof rows>();
  for (const r of shown) { const k = r.dealer ?? "Sample and test photography"; groups.set(k, [...(groups.get(k) ?? []), r]); }
  const pending = rows.reduce((a, r) => a + r.pending, 0), approved = rows.reduce((a, r) => a + r.approved, 0), correction = rows.reduce((a, r) => a + r.correction, 0);
  const first = rows.find((r) => r.pending > 0);
  return (
    <>
      <div className="ds-head">
        <div><h1>Review photographs</h1><p>Every full-resolution result waits for your decision. Nothing is delivered or shown in the portfolio until you approve it.</p></div>
        <div className="ds-actions">{first && <Link className="btn primary" href={`/studio/workspace?tag=${encodeURIComponent(first.tag)}`}>Start reviewing</Link>}</div>
      </div>
      <div className="ds-kpis" style={{ gridTemplateColumns: "repeat(3, 1fr)" }}>
        <div className="ds-kpi"><div className="ds-kpi-label">Waiting for you</div><div className="ds-kpi-value">{pending}</div><div className="ds-kpi-note">across {rows.filter((r) => r.pending).length} vehicles</div></div>
        <div className="ds-kpi"><div className="ds-kpi-label">Approved</div><div className="ds-kpi-value">{approved}</div><div className="ds-kpi-note">ready to export or deliver</div></div>
        <div className="ds-kpi"><div className="ds-kpi-label">Needs correction</div><div className="ds-kpi-value">{correction}</div><div className="ds-kpi-note">sent back for another attempt</div></div>
      </div>
      {shown.length === 0 && <div className="ds-panel"><ul className="ds-rows"><li className="ds-empty">Nothing is waiting for review.</li></ul></div>}
      {[...groups.entries()].map(([dealer, list]) => {
        const tot = list.reduce((a, r) => a + r.processed, 0), done = list.reduce((a, r) => a + r.approved + r.rejected, 0);
        return (
          <section key={dealer} className="ds-panel">
            <div className="ds-panel-head"><h2>{dealer}</h2><span className="small muted">{done} of {tot} decided</span></div>
            <table className="ds-table"><thead><tr><th>Vehicle</th><th>Progress</th><th>Waiting</th><th>Approved</th><th>Correction</th><th>Rejected</th><th /></tr></thead>
              <tbody>{list.map((r) => (
                <tr key={r.tag}>
                  <td style={{ textTransform: "capitalize" }}><Link href={`/studio/workspace?tag=${encodeURIComponent(r.tag)}`}>{r.vehicle}</Link></td>
                  <td style={{ width: 160 }}><div className="ds-progress" title={`${r.approved} approved, ${r.correction} correction, ${r.rejected} rejected of ${r.processed}`}>
                    <i style={{ width: `${(r.approved / r.processed) * 100}%` }} /><i className="warn" style={{ width: `${(r.correction / r.processed) * 100}%` }} /><i className="bad" style={{ width: `${(r.rejected / r.processed) * 100}%` }} /></div></td>
                  <td>{r.pending ? <span className="ds-pill info">{r.pending}</span> : "—"}</td><td>{r.approved || "—"}</td><td>{r.correction || "—"}</td><td>{r.rejected || "—"}</td>
                  <td style={{ textAlign: "right" }}><Link className="btn" href={`/studio/workspace?tag=${encodeURIComponent(r.tag)}`}>{r.pending ? "Review" : "Open"}</Link></td>
                </tr>))}</tbody></table>
          </section>);
      })}
      <p className="small muted">{sp.all === "1" ? <Link href="/studio/review">Only vehicles that need attention</Link> : <Link href="/studio/review?all=1">Show all reviewed vehicles too</Link>}
        {" · "}Shortcuts in the workspace: <span className="ds-kbd">A</span> approve, <span className="ds-kbd">C</span> correction, <span className="ds-kbd">R</span> reject, <span className="ds-kbd">←</span> <span className="ds-kbd">→</span> move, <span className="ds-kbd">F</span> full resolution.</p>
    </>
  );
}
