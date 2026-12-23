import Link from "next/link";
import { db } from "@/lib/db";
import { addExpense } from "../business-actions";
import { efficiency, MIN_N } from "@/lib/efficiency";
import { Badge, Card, Empty, Page, usd } from "../ui";

const n = (v: unknown) => Number(v ?? 0);

export default async function Business() {
  const d = await db();
  const [money, exp, api, recurring, volume, pipe, clients, expenses, byClient] = await Promise.all([
    d.query<{ paid_all: number; paid_month: number; outstanding: number; overdue: number }>(`SELECT
       COALESCE(sum(amount_usd) FILTER (WHERE paid_at IS NOT NULL), 0)::float paid_all,
       COALESCE(sum(amount_usd) FILTER (WHERE paid_at >= date_trunc('month', now())), 0)::float paid_month,
       COALESCE(sum(amount_usd) FILTER (WHERE paid_at IS NULL AND status <> 'void'), 0)::float outstanding,
       COALESCE(sum(amount_usd) FILTER (WHERE paid_at IS NULL AND status <> 'void' AND due_at < now()), 0)::float overdue FROM invoices WHERE NOT livemode AND NOT EXISTS (SELECT 1 FROM clients c JOIN dealerships x ON x.id = c.dealership_id WHERE x.is_test AND c.id = invoices.client_id)`),
    d.query<{ month: number; total: number }>("SELECT COALESCE(sum(amount_usd) FILTER (WHERE spent_on >= date_trunc('month', now())), 0)::float AS month, COALESCE(sum(amount_usd), 0)::float total FROM expenses WHERE client_id IS NULL OR client_id NOT IN (SELECT c.id FROM clients c JOIN dealerships x ON x.id = c.dealership_id WHERE x.is_test)"),
    d.query<{ provider: string; calls: number; free: number; cost: number }>(`SELECT provider, count(*)::int calls, count(*) FILTER (WHERE sandbox)::int free, COALESCE(sum(cost_usd), 0)::float cost
       FROM usage_events WHERE created_at >= date_trunc('month', now()) GROUP BY provider ORDER BY provider`),
    d.query<{ s: number; n: number }>("SELECT COALESCE(sum(price_usd), 0)::float s, count(*)::int n FROM service_agreements a JOIN clients c ON c.id = a.client_id JOIN dealerships x ON x.id = c.dealership_id WHERE NOT x.is_test AND a.interval = 'month' AND c.status IN ('active', 'onboarding') AND (a.ends_on IS NULL OR a.ends_on >= current_date)"),
    d.query<{ processed: number; delivered: number; approved: number }>(`SELECT
       (SELECT count(DISTINCT photo_id)::int FROM photo_versions WHERE provider = 'photoroom-native' AND created_at >= date_trunc('month', now())) processed,
       (SELECT COALESCE(sum(photos), 0)::int FROM deliveries WHERE delivered_at >= date_trunc('month', now()) AND client_id NOT IN (SELECT c.id FROM clients c JOIN dealerships x ON x.id = c.dealership_id WHERE x.is_test)) delivered,
       (SELECT count(DISTINCT photo_id)::int FROM photo_versions WHERE review = 'approved' AND NOT sandbox AND reviewed_at >= date_trunc('month', now())) approved`),
    d.query<{ pipeline: string; n: number }>("SELECT pipeline, count(*)::int n FROM dealerships WHERE pipeline IS NOT NULL AND NOT is_test GROUP BY 1"),
    d.query<{ status: string; n: number }>("SELECT c.status, count(*)::int n FROM clients c JOIN dealerships x ON x.id = c.dealership_id WHERE NOT x.is_test GROUP BY 1"),
    d.query<{ id: string; category: string; description: string | null; amount_usd: number; spent_on: string }>("SELECT id, category, description, amount_usd::float amount_usd, spent_on::text FROM expenses ORDER BY spent_on DESC LIMIT 10"),
    d.query<{ name: string; paid: number; open: number }>(`SELECT x.name, COALESCE(sum(i.amount_usd) FILTER (WHERE i.paid_at IS NOT NULL), 0)::float paid, COALESCE(sum(i.amount_usd) FILTER (WHERE i.paid_at IS NULL), 0)::float open
       FROM invoices i JOIN clients c ON c.id = i.client_id JOIN dealerships x ON x.id = c.dealership_id WHERE NOT x.is_test GROUP BY x.name ORDER BY 2 DESC LIMIT 10`),
  ]);
  const eff = await efficiency(d);
  const m = money[0], apiCost = api.reduce((a, u) => a + u.cost, 0);
  const p = Object.fromEntries(pipe.map((r) => [r.pipeline, n(r.n)])) as Record<string, number>;
  const contacted = ["contacted", "interested", "proposal_sent", "follow_up", "converted", "not_interested"].reduce((a, k) => a + (p[k] ?? 0), 0);
  const activeClients = clients.filter((c) => ["active", "onboarding"].includes(c.status)).reduce((a, c) => a + n(c.n), 0);
  return (
    <Page title="Business" sub="Revenue, costs and profit from recorded payments and expenses. Estimates are labelled.">
      <div className="grid">
        <Card title="Revenue this month"><div className="stat">{usd(n(m.paid_month))}</div><p className="muted small">{usd(n(m.paid_all))} received in total</p></Card>
        <Card title="Costs this month"><div className="stat">{usd(n(exp[0].month) + apiCost)}</div><p className="muted small">{usd(n(exp[0].month))} expenses + {usd(apiCost)} Photoroom/API</p></Card>
        <Card title="Profit this month"><div className="stat">{usd(n(m.paid_month) - n(exp[0].month) - apiCost)}</div><p className="muted small">Received minus recorded costs.</p></Card>
        <Card title="Outstanding"><div className="stat">{usd(n(m.outstanding))}</div><p className="muted small">{n(m.overdue) ? <Badge tone="bad">{usd(n(m.overdue))} overdue</Badge> : "Nothing overdue."}</p></Card>
        <Card title="Recurring revenue"><div className="stat">{usd(n(recurring[0].s))}<span className="small muted">/month</span></div><p className="muted small">{recurring[0].n} monthly agreement{recurring[0].n === 1 ? "" : "s"} (agreed, not yet received)</p></Card>
        <Card title="Photography this month"><div className="row"><div><div className="stat">{volume[0].processed}</div><div className="muted small">processed</div></div><div><div className="stat">{volume[0].approved}</div><div className="muted small">approved</div></div><div><div className="stat">{volume[0].delivered}</div><div className="muted small">delivered</div></div></div></Card>
      </div>
      <div className="grid two" style={{ marginTop: 16 }}>
        <Card title="Customer acquisition">
          <p className="small">Prospects contacted: <b>{contacted}</b> · interested: <b>{p.interested ?? 0}</b> · proposals: <b>{p.proposal_sent ?? 0}</b> · converted: <b>{p.converted ?? 0}</b> · active clients: <b>{activeClients}</b></p>
          <p className="small muted">{contacted ? `Conversion so far: ${Math.round(((p.converted ?? 0) / contacted) * 100)}% of contacted prospects.` : "No prospects contacted yet."} <Link href="/prospects">Prospects →</Link></p>
        </Card>
        <Card title="Photoroom and API usage this month">
          {api.length ? <table><thead><tr><th>Service</th><th>Calls</th><th>Free (sandbox)</th><th>Cost</th></tr></thead><tbody>{api.map((u) => <tr key={u.provider}><td>{u.provider}</td><td>{u.calls}</td><td>{u.free}</td><td>{usd(u.cost)}</td></tr>)}</tbody></table>
            : <Empty>No external calls this month.</Empty>}
          <p className="small muted">Production estimate: about $0.10 per exterior photo with Photoroom only (assumption from Photoroom&apos;s published prices; spending limit currently $0).</p>
        </Card>
        <Card title="Revenue by client">
          {byClient.length ? <table><thead><tr><th>Client</th><th>Received</th><th>Unpaid</th></tr></thead><tbody>{byClient.map((r) => <tr key={r.name}><td>{r.name}</td><td>{usd(r.paid)}</td><td>{usd(r.open)}</td></tr>)}</tbody></table>
            : <Empty>No invoices yet. Record them on each client&apos;s page.</Empty>}
        </Card>
        <Card title="Expenses">
          <form action={addExpense} className="row"><select name="category" defaultValue="software"><option value="software">Software</option><option value="photoroom">Photoroom</option><option value="equipment">Equipment</option><option value="travel">Travel</option><option value="marketing">Marketing</option><option value="other">Other</option></select>
            <input name="description" placeholder="Description" style={{ width: 160 }} /><input name="amount" placeholder="$" style={{ width: 70 }} required /><input type="date" name="date" /><button>Record</button></form>
          {expenses.length ? <ul className="small plain">{expenses.map((e) => <li key={e.id}>{e.spent_on} · {e.category}{e.description ? ` · ${e.description}` : ""} · {usd(e.amount_usd)}</li>)}</ul> : <p className="small muted">No expenses recorded.</p>}
        </Card>
      </div>
      <p className="small muted">Payments are recorded by hand. No payment service (such as Stripe) is connected; that needs your separate authorization.</p>
      <Card title="Photography efficiency">
        <table className="list small"><tbody>
          {([["Processing time per photo", eff.processing, (v: number) => `${(v / 1000).toFixed(1)} s`], ["Photoroom calls per photo", eff.callsPerPhoto, (v: number) => v.toFixed(2)],
            ["Your review time per result", eff.reviewTime, (v: number) => `${Math.round(v / 1000)} s`], ["Review time when a correction is needed", eff.correctionTime, (v: number) => `${Math.round(v / 1000)} s`],
            ["Acceptable without correction", eff.acceptable, (v: number) => `${Math.round(v * 100)}%`]] as const).map(([label, mt, f]) => (
            <tr key={label}><td>{label}</td><td>{mt.measured && mt.value != null ? <><b>{f(mt.value)}</b> <Badge tone="info">measured</Badge> <span className="muted">n = {mt.n}</span></> : <span className="muted">not enough results yet ({mt.n} of {MIN_N} needed)</span>}</td></tr>))}
          <tr><td>Estimated Photoroom cost per completed vehicle</td><td><b>{usd(eff.estimate.perVehicle)}</b> <Badge>estimate</Badge></td></tr>
          <tr><td>Estimated cost per dealership inventory</td><td>{eff.estimate.perInventory != null ? <><b>{usd(eff.estimate.perInventory)}</b> <Badge>estimate</Badge></> : <span className="muted">unknown</span>}</td></tr>
          {eff.estimate.reviewMinutesPerVehicle != null && <tr><td>Your review time per vehicle</td><td><b>{eff.estimate.reviewMinutesPerVehicle.toFixed(1)} min</b> <Badge>estimate</Badge></td></tr>}
        </tbody></table>
        <p className="small muted">Estimates are based on {eff.estimate.basis.join("; ")}. Sandbox tests are watermarked and cost $0; they are never counted as deliverables.</p>
      </Card>
    </Page>
  );
}
