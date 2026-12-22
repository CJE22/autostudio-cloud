import Link from "next/link";
import { db } from "@/lib/db";
import { clientList } from "@/lib/clients";
import { Badge, Card, Empty, Page, usd } from "../ui";

export default async function Clients({ searchParams }: { searchParams: Promise<{ test?: string }> }) {
  const { test } = await searchParams;
  const list = await clientList(await db(), test === "1");
  return (
    <Page title={test === "1" ? "Clients (TEST records)" : "Clients"} sub="One workspace per customer: inventory, photography jobs, deliveries and payments.">
      <Card>
        {list.length ? (
          <table className="list">
            <thead><tr><th>Client</th><th>Status</th><th>Photos</th><th>Waiting to process</th><th>Last delivery</th><th>Recurring</th><th>Outstanding</th></tr></thead>
            <tbody>{list.map((c) => (
              <tr key={c.id}>
                <td><Link href={`/clients/${c.id}`}><b>{c.name}</b></Link><div className="muted small">{[c.city, c.state].filter(Boolean).join(", ")}</div></td>
                <td><Badge tone={c.status === "active" ? "ok" : c.status === "ended" ? "" : "info"}>{c.status}</Badge></td>
                <td>{c.photos}</td>
                <td>{c.waiting ? <Badge tone="warn">{c.waiting} new</Badge> : <span className="muted small">none</span>}</td>
                <td className="small">{c.last_delivery ? new Date(c.last_delivery).toLocaleDateString() : <span className="muted">never</span>}</td>
                <td className="small">{c.monthly ? `${usd(c.monthly)}/month` : <span className="muted">—</span>}</td>
                <td className="small">{c.outstanding ? <Badge tone="warn">{usd(c.outstanding)}</Badge> : <span className="muted">—</span>}</td>
              </tr>))}</tbody>
          </table>
        ) : <Empty>No clients yet. When a prospect agrees, choose &ldquo;Converted to client&rdquo; on its page and its workspace appears here.</Empty>}
      </Card>
    </Page>
  );
}
