// Global search: dealerships (any stage), clients and photo galleries. Read-only.
import Link from "next/link";
import { db } from "@/lib/db";
import { Page } from "../ui";

export const dynamic = "force-dynamic";

export default async function Search({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const q = ((await searchParams).q ?? "").trim().slice(0, 80);
  const d = await db();
  const like = `%${q.replace(/[%_\\]/g, (c) => "\\" + c)}%`;
  const [dealers, clients, galleries] = q.length < 2 ? [[], [], []] : await Promise.all([
    d.query<{ id: string; name: string; city: string | null; state: string | null; stage: string; pipeline: string | null }>(
      `SELECT id, name, city, state, stage, pipeline FROM dealerships WHERE NOT is_test AND (name ILIKE $1 OR city ILIKE $1 OR website ILIKE $1 OR phone ILIKE $1)
       ORDER BY (stage = 'client') DESC, (pipeline IS NOT NULL) DESC, score DESC NULLS LAST LIMIT 25`, [like]),
    d.query<{ id: string; name: string; status: string }>(
      "SELECT c.id, x.name, c.status FROM clients c JOIN dealerships x ON x.id = c.dealership_id WHERE x.name ILIKE $1 ORDER BY x.name LIMIT 10", [like]),
    d.query<{ t: string; n: number }>(
      "SELECT t, count(*)::int n FROM (SELECT unnest(tags) t FROM photos) p WHERE t LIKE 'gallery:%' AND replace(t, '-', ' ') ILIKE $1 GROUP BY t ORDER BY t LIMIT 15", [like]),
  ]);
  const total = dealers.length + clients.length + galleries.length;
  const stage = (s: string, p: string | null) => s === "client" ? "Client" : p ? `Prospect · ${p.replace(/_/g, " ")}` : s === "rejected" ? "Passed" : "Discover";
  return (
    <Page title={q ? `Results for “${q}”` : "Search"} sub={q.length < 2 ? "Type at least two letters in the search box." : `${total} result${total === 1 ? "" : "s"}`}>
      {clients.length > 0 && <section className="ds-group ds-panel"><div className="ds-panel-head"><h2>Clients</h2></div><ul className="ds-rows">
        {clients.map((c) => <li key={c.id}><Link className="ds-row-main" href={`/clients/${c.id}`}><b>{c.name}</b></Link><span className="ds-row-end">{c.status}</span></li>)}</ul></section>}
      {dealers.length > 0 && <section className="ds-group ds-panel"><div className="ds-panel-head"><h2>Dealerships</h2></div><ul className="ds-rows">
        {dealers.map((x) => <li key={x.id}><Link className="ds-row-main" href={`/prospects/${x.id}`}><b>{x.name}</b><span className="ds-row-sub">{[x.city, x.state].filter(Boolean).join(", ") || "Location unknown"}</span></Link><span className="ds-row-end">{stage(x.stage, x.pipeline)}</span></li>)}</ul></section>}
      {galleries.length > 0 && <section className="ds-group ds-panel"><div className="ds-panel-head"><h2>Vehicle galleries</h2></div><ul className="ds-rows">
        {galleries.map((g) => <li key={g.t}><Link className="ds-row-main" href={`/studio/workspace?tag=${encodeURIComponent(g.t)}`}><b style={{ textTransform: "capitalize" }}>{g.t.slice(8).replace(/-/g, " ")}</b></Link><span className="ds-row-end">{g.n} photo{g.n === 1 ? "" : "s"}</span></li>)}</ul></section>}
      {q.length >= 2 && total === 0 && <div className="empty">Nothing matches “{q}”.</div>}
    </Page>
  );
}
