import Link from "next/link";
import { db } from "@/lib/db";
import { PIPELINE, pipelineCounts, prospectList } from "@/lib/discover";
import { DEFAULT_PRICING, getSetting, quote } from "@/lib/sales";
import { Badge, Card, Empty, Page } from "../ui";

export default async function Prospects({ searchParams }: { searchParams: Promise<{ step?: string; q?: string; test?: string }> }) {
  const { step, q, test } = await searchParams;
  const d = await db();
  const [counts, list, pricing] = await Promise.all([pipelineCounts(d), prospectList(d, step, q, test === "1"), getSetting(d, "pricing", DEFAULT_PRICING)]);
  const PHOTO: Record<string, string> = { busy: "busy backgrounds", mixed: "mixed backgrounds", professional: "already professional", unsuitable: "unusable originals" };
  const label = Object.fromEntries(PIPELINE);
  const now = Date.now();
  return (
    <Page title={test === "1" ? "Prospects (TEST records)" : "Prospects"} sub="Dealerships you saved, from first call to client.">
      <Card>
        <div className="tabs">
          <Link href="/prospects" className={!step ? "active" : ""}>Open ({PIPELINE.filter(([k]) => !["converted", "not_interested"].includes(k)).reduce((a, [k]) => a + (counts[k] ?? 0), 0)})</Link>
          {PIPELINE.map(([k, l]) => <Link key={k} href={`/prospects?step=${k}`} className={step === k ? "active" : ""}>{l} ({counts[k] ?? 0})</Link>)}
        </div>
        <form className="filters" method="get">{step && <input type="hidden" name="step" value={step} />}<input name="q" placeholder="Search name or city" defaultValue={q ?? ""} /><button>Search</button></form>
        {!step && list.length > 0 && <p className="small muted">Ordered for calling: follow-ups due first, then verified phone, your own photo review, inventory size and photo resolution. The top 25 are numbered. Estimates use your prices in Settings → Business; nothing is promised until you send a quote.</p>}
        {list.length ? (
          <table className="list">
            <thead><tr><th>#</th><th>Dealership</th><th>Phone</th><th>Inventory</th><th>Photos (your review)</th><th>Estimate <span className="muted small">(full / monthly)</span></th><th>Step</th><th>Last contact</th><th>Next follow-up</th></tr></thead>
            <tbody>{list.map((p, i) => { const qt = quote(p.inventory_size, pricing); return (
              <tr key={p.id}>
                <td className="small">{!step && i < 25 ? <Badge tone="info">{i + 1}</Badge> : <span className="muted">{i + 1}</span>}</td>
                <td><Link href={`/prospects/${p.id}`}><b>{p.name}</b></Link><div className="muted small">{[p.city, p.state].filter(Boolean).join(", ")}</div></td>
                <td className="small" style={{ whiteSpace: "nowrap" }}>{p.phone ?? <span className="muted">none found</span>} {p.phone && (p.phone_verified ? <Badge tone="ok">verified</Badge> : <Badge>unverified</Badge>)}</td>
                <td className="small">{p.inventory_size ?? <span className="muted">unknown</span>}</td>
                <td className="small">{p.visual_class ? PHOTO[p.visual_class] : <span className="muted">not reviewed yet</span>}{p.best_width ? <span className="muted"> · {p.best_width} px</span> : null}</td>
                <td className="small">{qt.full ? <>${qt.full.toLocaleString()} / ${qt.monthly.toFixed(0)}</> : <span className="muted">—</span>}</td>
                <td><Badge tone={p.pipeline === "follow_up" ? "warn" : p.pipeline === "interested" ? "ok" : ""}>{label[p.pipeline]}</Badge></td>
                <td className="small">{p.last_contact ? new Date(p.last_contact).toLocaleDateString() : <span className="muted">never</span>}</td>
                <td className="small">{p.next_follow_up ? <Badge tone={new Date(p.next_follow_up).getTime() < now ? "bad" : ""}>{new Date(p.next_follow_up).toLocaleDateString()}</Badge> : <span className="muted">—</span>}</td>
              </tr>); })}</tbody>
          </table>
        ) : <Empty>No prospects here. Save dealerships in Discover and they appear as new prospects.</Empty>}
      </Card>
    </Page>
  );
}
