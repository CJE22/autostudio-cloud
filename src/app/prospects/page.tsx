import Link from "next/link";
import { db } from "@/lib/db";
import { PIPELINE, pipelineCounts, prospectList } from "@/lib/discover";
import { Badge, Card, Empty, Page } from "../ui";

export default async function Prospects({ searchParams }: { searchParams: Promise<{ step?: string; q?: string; test?: string }> }) {
  const { step, q, test } = await searchParams;
  const d = await db();
  const [counts, list] = await Promise.all([pipelineCounts(d), prospectList(d, step, q, test === "1")]);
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
        {list.length ? (
          <table className="list">
            <thead><tr><th>Dealership</th><th>Phone</th><th>Step</th><th>Last contact</th><th>Next follow-up</th></tr></thead>
            <tbody>{list.map((p) => (
              <tr key={p.id}>
                <td><Link href={`/prospects/${p.id}`}><b>{p.name}</b></Link><div className="muted small">{[p.city, p.state].filter(Boolean).join(", ")}</div></td>
                <td className="small">{p.phone ?? <span className="muted">none found</span>} {p.phone && (p.phone_verified ? <Badge tone="ok">verified</Badge> : <Badge>unverified</Badge>)}</td>
                <td><Badge tone={p.pipeline === "follow_up" ? "warn" : p.pipeline === "interested" ? "ok" : ""}>{label[p.pipeline]}</Badge></td>
                <td className="small">{p.last_contact ? new Date(p.last_contact).toLocaleDateString() : <span className="muted">never</span>}</td>
                <td className="small">{p.next_follow_up ? <Badge tone={new Date(p.next_follow_up).getTime() < now ? "bad" : ""}>{new Date(p.next_follow_up).toLocaleDateString()}</Badge> : <span className="muted">—</span>}</td>
              </tr>))}</tbody>
          </table>
        ) : <Empty>No prospects here. Save dealerships in Discover and they appear as new prospects.</Empty>}
      </Card>
    </Page>
  );
}
