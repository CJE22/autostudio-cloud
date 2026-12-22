import Link from "next/link";
import { db } from "@/lib/db";
import { ACCESS_LABELS, discoverList, inventoryKind, TAG_LABELS, type DiscoverFilters, type DiscoverRow } from "@/lib/discover";
import { decideDealership } from "../actions";
import { Badge, Card, Empty, Page } from "../ui";

const FEATURE_LABELS: Record<string, string> = { "contact:verified": "verified phone numbers" };
const featureLabel = (f: string) => FEATURE_LABELS[f] ?? (f.startsWith("tag:") ? (TAG_LABELS[f.slice(4)] ?? f.slice(4)).toLowerCase() : f.startsWith("inv:") ? `${f.slice(4)} vehicles` : f);

function Photo({ r }: { r: DiscoverRow }) {
  if (r.cluttered != null) {
    const tags = (r.tags ?? []).map((t) => TAG_LABELS[t] ?? t);
    return <div className="small"><Badge tone="info">measured</Badge> {r.analyzed} vehicles checked · {Math.round(r.cluttered * 100)}% busy backgrounds{tags.length ? <div className="muted">{tags.join(" · ")}</div> : null}</div>;
  }
  if (r.research_tags?.length) return <div className="small"><Badge>reported, not measured</Badge> <span className="muted">{r.research_tags.join(" · ")}</span></div>;
  return <span className="small muted">Not assessed</span>;
}

export default async function Discover({ searchParams }: { searchParams: Promise<DiscoverFilters> }) {
  const f = await searchParams;
  const d = await db();
  const { rows, total, page, pages, states, liked } = await discoverList(d, f);
  const qs = (extra: Record<string, string>) => "?" + new URLSearchParams({ ...Object.fromEntries(Object.entries(f).filter(([, v]) => v)), ...extra }).toString();
  return (
    <Page title="Discover" sub="Independent used-car dealerships, ranked by measured photography problems and sourced evidence.">
      <Card>
        <form className="filters" method="get">
          <input name="q" placeholder="Search name, city or website" defaultValue={f.q ?? ""} />
          <select name="state" defaultValue={f.state ?? ""}><option value="">All states</option>{states.map((s) => <option key={s.state} value={s.state}>{s.state} ({s.n})</option>)}</select>
          <select name="status" defaultValue={f.status ?? "open"}>
            <option value="open">To review</option><option value="qualified">Qualified only</option><option value="saved">Saved</option><option value="rejected">Rejected</option><option value="all">All</option>
          </select>
          <select name="inv" defaultValue={f.inv ?? ""}><option value="">Any inventory size</option><option value="<20">Under 20</option><option value="20-39">20–39</option><option value="40-100">40–100</option><option value="101-150">101–150</option><option value=">150">Over 150</option><option value="unknown">Unknown</option></select>
          <select name="photo" defaultValue={f.photo ?? ""}><option value="">Any photography</option><option value="poor">Measured problems</option><option value="measured">Measured</option><option value="unmeasured">Not measured</option></select>
          <select name="res" defaultValue={f.res ?? ""}><option value="">Any original size</option><option value="large">Large (1000 px +)</option><option value="standard">Standard (700–999 px)</option><option value="small">Small (under 700 px)</option><option value="unknown">Unknown</option></select>
          <select name="access" defaultValue={f.access ?? ""}><option value="">Any website access</option><option value="allowed">Allows automated checks</option><option value="manual">Review by hand</option><option value="blocked">Blocked or offline</option></select>
          <select name="sort" defaultValue={f.sort ?? ""}><option value="">Strongest evidence</option><option value="match">Best match for me</option><option value="inventory">Largest inventory</option><option value="newest">Newest</option></select>
          <button className="primary">Apply</button> <Link href="/discover" className="small">Clear</Link>
        </form>
        {liked.length > 0 && <p className="small muted">Learned from your likes and saves: you favour {liked.map(featureLabel).join(", ")}. &ldquo;Best match for me&rdquo; uses this; the evidence score does not.</p>}
        <p className="small muted">{total.toLocaleString()} dealerships · page {page} of {pages}</p>
        {rows.length ? (
          <table className="list">
            <thead><tr><th>Dealership</th><th>Inventory</th><th>Photography</th><th>Why recommended</th><th>Website access</th><th /></tr></thead>
            <tbody>{rows.map((r) => {
              const inv = inventoryKind(r.inventory_size, r.inventory_source);
              const acc = ACCESS_LABELS[r.access_status ?? "unknown"] ?? ACCESS_LABELS.unknown;
              return (
                <tr key={r.id}>
                  <td><Link href={`/prospects/${r.id}`}><b>{r.name}</b></Link>{r.not_car && <> <Badge tone="warn">may not sell cars</Badge></>}
                    <div className="small muted">{[r.city, r.state].filter(Boolean).join(", ") || "Location unknown"}</div>
                    {r.website && <div className="small"><a href={r.website} target="_blank" rel="noreferrer noopener">{r.website.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")}</a></div>}
                    <div className="small">{r.phone ? <>{r.phone} {r.phone_verified ? <Badge tone="ok">verified</Badge> : <Badge>unverified</Badge>}</> : <span className="muted">No phone found</span>}</div>
                  </td>
                  <td className="small">{inv === "counted" ? <>{r.inventory_size} <Badge tone="info">counted</Badge></> : inv === "estimate" ? <>~{r.inventory_size} <Badge>estimate</Badge></> : <span className="muted">Unknown</span>}
                    <div className="muted">{r.best_width ? `${r.best_width} px originals` : "Original size unknown"}</div></td>
                  <td><Photo r={r} /></td>
                  <td className="small">{r.score != null && <Badge tone={r.score >= 60 ? "ok" : ""}>{r.score}</Badge>} {(r.recommendation.reasons ?? []).slice(0, 3).join(" · ") || <span className="muted">No evidence recorded</span>}
                    <div className="muted">{r.n_sources} sources · researched {r.researched_at ? new Date(r.researched_at).toLocaleDateString() : "date unknown"}</div></td>
                  <td className="small"><Badge tone={acc.tone}>{acc.label}</Badge></td>
                  <td>{["discovered", "qualified", "rejected"].includes(r.stage) ? (
                    <div className="row">
                      <form action={decideDealership}><input type="hidden" name="id" value={r.id} /><input type="hidden" name="decision" value="saved" /><button className="primary">Save</button></form>
                      {r.stage !== "rejected"
                        ? <form action={decideDealership}><input type="hidden" name="id" value={r.id} /><input type="hidden" name="decision" value="rejected" /><button>Reject</button></form>
                        : <form action={decideDealership}><input type="hidden" name="id" value={r.id} /><input type="hidden" name="decision" value="restored" /><button>Restore</button></form>}
                    </div>) : <Badge tone="ok">saved</Badge>}</td>
                </tr>);
            })}</tbody>
          </table>
        ) : <Empty>No dealerships match these filters. Import your research from the original AutoStudio in Settings, or clear the filters.</Empty>}
        {pages > 1 && <p className="row small">{page > 1 && <Link href={qs({ page: String(page - 1) })}>← Previous</Link>} {page < pages && <Link href={qs({ page: String(page + 1) })}>Next →</Link>}</p>}
        <p className="small muted">&ldquo;Measured&rdquo; means AutoStudio analysed the dealer&apos;s own listing photos where the website allowed it. &ldquo;Estimate&rdquo; and &ldquo;reported&rdquo; come from research and are not verified. Unknown values are shown as unknown.</p>
      </Card>
    </Page>
  );
}
