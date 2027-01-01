import Link from "next/link";
import { db } from "@/lib/db";
import { addExpense } from "../business-actions";
import { efficiency, MIN_N } from "@/lib/efficiency";
import { Badge, Card, Empty, Page, usd } from "../ui";
import { isV2 } from "@/lib/ui-mode";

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
    d.query<{ status: string; n: number }>("SELECT c.status, count(*)::int n FROM clients c JOIN dealerships x ON x.id = c.dealership_id WHERE NOT x.is_test AND NOT (c.preferences ? 'demo_record') GROUP BY 1"),
    d.query<{ id: string; category: string; description: string | null; amount_usd: number; spent_on: string }>("SELECT id, category, description, amount_usd::float amount_usd, spent_on::text FROM expenses ORDER BY spent_on DESC LIMIT 10"),
    d.query<{ name: string; paid: number; open: number }>(`SELECT x.name, COALESCE(sum(i.amount_usd) FILTER (WHERE i.paid_at IS NOT NULL), 0)::float paid, COALESCE(sum(i.amount_usd) FILTER (WHERE i.paid_at IS NULL), 0)::float open
       FROM invoices i JOIN clients c ON c.id = i.client_id JOIN dealerships x ON x.id = c.dealership_id WHERE NOT x.is_test GROUP BY x.name ORDER BY 2 DESC LIMIT 10`),
  ]);
  const eff = await efficiency(d);
  const m = money[0], apiCost = api.reduce((a, u) => a + u.cost, 0);
  const p = Object.fromEntries(pipe.map((r) => [r.pipeline, n(r.n)])) as Record<string, number>;
  const contacted = ["contacted", "interested", "proposal_sent", "follow_up", "converted", "not_interested"].reduce((a, k) => a + (p[k] ?? 0), 0);
  const activeClients = clients.filter((c) => ["active", "onboarding"].includes(c.status)).reduce((a, c) => a + n(c.n), 0);
  const v2 = await isV2();
  // the real Photoroom cost is the flat subscription; credits are an allocation inside it, never a cost of their own
  const subMonthly = eff.subscription.confirmed ? n(eff.subscription.monthly) : 0;
  const subUnrecorded = eff.subscription.confirmed && !eff.subscription.recordedThisMonth ? subMonthly : 0;
  const costsMonth = n(exp[0].month) + subUnrecorded;
  const creditPrice = eff.subscription.confirmed && eff.subscription.included ? subMonthly / n(eff.subscription.included) : 0.1;
  const creditsMonth = Math.round((apiCost / creditPrice) * 10) / 10;
  const allow = Object.fromEntries((await d.query<{ key: string; value: { used: number; max: number } }>("SELECT key, value FROM app_settings WHERE key IN ('collection_paid_authorization', 'demo_paid_authorization')")).map((r) => [r.key, r.value]));
  return (
    <Page title="Business" sub="Revenue, costs and profit from recorded payments and expenses. Estimates are labelled.">
      {v2 ? <>
      <h2 className="ds-section"><span className="badge ok">Actual</span> Money in and out this month</h2>
      <div className="ds-kpis">
        <div className="ds-kpi"><div className="ds-kpi-label">Revenue received</div><div className="ds-kpi-value">{usd(n(m.paid_month))}</div><div className="ds-kpi-note">{usd(n(m.paid_all))} in total</div></div>
        <div className="ds-kpi"><div className="ds-kpi-label">Costs</div><div className="ds-kpi-value">{usd(costsMonth)}</div><div className="ds-kpi-note">{usd(n(exp[0].month))} recorded expenses{subUnrecorded ? ` + ${usd(subUnrecorded)} Photoroom subscription` : ""}</div></div>
        <div className="ds-kpi"><div className="ds-kpi-label">Profit</div><div className="ds-kpi-value">{usd(n(m.paid_month) - costsMonth)}</div><div className="ds-kpi-note">received minus costs</div></div>
        <div className="ds-kpi"><div className="ds-kpi-label">Outstanding invoices</div><div className="ds-kpi-value">{usd(n(m.outstanding))}</div><div className="ds-kpi-note">{n(m.overdue) ? `${usd(n(m.overdue))} overdue` : "nothing overdue"}</div></div>
        <div className="ds-kpi"><div className="ds-kpi-label">Agreed monthly revenue</div><div className="ds-kpi-value">{usd(n(recurring[0].s))}</div><div className="ds-kpi-note">{recurring[0].n} agreement{recurring[0].n === 1 ? "" : "s"}, not yet received</div></div>
        <div className="ds-kpi"><div className="ds-kpi-label">Photos approved</div><div className="ds-kpi-value">{volume[0].approved}</div><div className="ds-kpi-note">{volume[0].delivered} delivered this month</div></div>
      </div>
      <section className="ds-panel">
        <div className="ds-panel-head"><h2>Photoroom</h2><Link href="/settings?tab=spending">Spending &amp; credit limits</Link></div>
        <ul className="ds-rows">
          <li><span className="ds-row-main"><b>Subscription</b><span className="ds-row-sub">the actual cost: a flat monthly fee, whatever the use</span></span><span className="ds-row-end">{eff.subscription.confirmed ? `${usd(subMonthly)} / month for ${eff.subscription.included} images` : "not confirmed"}</span></li>
          <li><span className="ds-row-main"><b>Credits used this month</b><span className="ds-row-sub">part of the subscription, shown as credit value ({usd(apiCost)}), not an extra cost</span></span><span className="ds-row-end">{creditsMonth} of {eff.subscription.included || 1000}</span></li>
          {allow.collection_paid_authorization && <li><span className="ds-row-main">Test credits you authorized</span><span className="ds-row-end">{allow.collection_paid_authorization.used} of {allow.collection_paid_authorization.max} used</span></li>}
          {allow.demo_paid_authorization && <li><span className="ds-row-main">Demonstration allowance</span><span className="ds-row-end">{allow.demo_paid_authorization.used} of {allow.demo_paid_authorization.max} used</span></li>}
        </ul>
      </section>
      </> : <>
      <h2 className="ds-section"><span className="badge ok">Actual</span> Recorded results</h2>
      <div className="grid">
        <Card title="Revenue this month"><div className="stat">{usd(n(m.paid_month))}</div><p className="muted small">{usd(n(m.paid_all))} received in total</p></Card>
        <Card title="Costs this month"><div className="stat">{usd(n(exp[0].month) + apiCost)}</div><p className="muted small">{usd(n(exp[0].month))} expenses + {usd(apiCost)} Photoroom/API</p></Card>
        <Card title="Profit this month"><div className="stat">{usd(n(m.paid_month) - n(exp[0].month) - apiCost)}</div><p className="muted small">Received minus recorded costs.</p></Card>
        <Card title="Outstanding"><div className="stat">{usd(n(m.outstanding))}</div><p className="muted small">{n(m.overdue) ? <Badge tone="bad">{usd(n(m.overdue))} overdue</Badge> : "Nothing overdue."}</p></Card>
        <Card title="Recurring revenue"><div className="stat">{usd(n(recurring[0].s))}<span className="small muted">/month</span></div><p className="muted small">{recurring[0].n} monthly agreement{recurring[0].n === 1 ? "" : "s"} (agreed, not yet received)</p></Card>
        <Card title="Photography this month"><div className="row"><div><div className="stat">{volume[0].processed}</div><div className="muted small">processed</div></div><div><div className="stat">{volume[0].approved}</div><div className="muted small">approved</div></div><div><div className="stat">{volume[0].delivered}</div><div className="muted small">delivered</div></div></div></Card>
      </div>
      </>}
      <div className="grid two" style={{ marginTop: 16 }}>
        <Card title="Customer acquisition">
          <p className="small">Prospects contacted: <b>{contacted}</b> · interested: <b>{p.interested ?? 0}</b> · proposals: <b>{p.proposal_sent ?? 0}</b> · converted: <b>{p.converted ?? 0}</b> · active clients: <b>{activeClients}</b></p>
          <p className="small muted">{contacted ? `Conversion so far: ${Math.round(((p.converted ?? 0) / contacted) * 100)}% of contacted prospects.` : "No prospects contacted yet."} <Link href="/prospects">Prospects →</Link></p>
        </Card>
        {!v2 && <Card title="Photoroom and API usage this month">
          {api.length ? <table><thead><tr><th>Service</th><th>Calls</th><th>Free (sandbox)</th><th>Cost</th></tr></thead><tbody>{api.map((u) => <tr key={u.provider}><td>{u.provider}</td><td>{u.calls}</td><td>{u.free}</td><td>{usd(u.cost)}</td></tr>)}</tbody></table>
            : <Empty>No external calls this month.</Empty>}
          <p className="small muted">Photoroom Plus: each exterior photo uses one image of your subscription (about $0.10 at $100 for 1,000); the background-removal outline used for interiors uses 0.2.</p>
        </Card>}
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
      <Card title="Photography economics">
        <table className="list small"><tbody>
          <tr><td>Photos supplied by clients</td><td><b>{eff.supplied}</b></td></tr>
          <tr><td>Needed editing (background replaced)</td><td><b>{eff.edited}</b>{eff.waiting ? <span className="muted"> · {eff.waiting} exteriors still to process</span> : null}</td></tr>
          <tr><td>Correctly left unchanged (close-ups, nothing outside to replace)</td><td><b>{eff.unchanged}</b> <span className="muted">no API call</span></td></tr>
          <tr><td>Paid Photoroom calls</td><td><b>{eff.paidCallsMonth}</b> this month <span className="muted">({eff.paidCalls} in total; {eff.sandboxCallsMonth} free sandbox tests this month, never delivered)</span></td></tr>
          <tr><td>Photoroom subscription</td><td>{eff.subscription.confirmed ? <><b>{usd(eff.subscription.monthly)}</b>/month for {eff.subscription.included} calls</> : <span className="muted">not bought yet</span>}
            {eff.subscription.recordedThisMonth ? <span className="muted"> · {usd(eff.subscription.recordedThisMonth)} recorded in expenses this month</span> : eff.subscription.confirmed ? <span className="muted"> · add the payment under Expenses</span> : null}</td></tr>
          <tr><td>Your review and correction time</td><td>{eff.labor.timed ? <><b>{eff.labor.hours.toFixed(1)} h</b> over {eff.labor.reviews} reviews ({eff.labor.corrections} needed correction)</> : <span className="muted">no timed reviews of paid results yet</span>}</td></tr>
          <tr><td>Acceptable without correction</td><td>{eff.labor.acceptable.measured ? <b>{Math.round((eff.labor.acceptable.value ?? 0) * 100)}%</b> : <span className="muted">not enough paid results reviewed yet ({eff.labor.acceptable.n} of {MIN_N})</span>}</td></tr>
          <tr><td>Revenue and profit</td><td><b>{usd(eff.money.revenueMonth)}</b> revenue this month, profit <b>{usd(eff.money.profitMonth)}</b> <span className="muted">(all time: {usd(eff.money.revenue)} − {usd(eff.money.expenses)} expenses = {usd(eff.money.profit)})</span></td></tr>
        </tbody></table>
        <h3 style={{ marginTop: 14 }}><span className="badge warn">Projection</span> Pricing test: {usd(eff.pricingTest.pricePerVehicle)} per vehicle, up to {eff.pricingTest.photosPerVehicle} photos</h3>
        <table className="list small"><tbody>
          <tr><td>Paid calls per vehicle</td><td><b>{eff.pricingTest.callsPerVehicle.toFixed(0)}</b> for {eff.pricingTest.photosPerVehicle} photos <Badge>{eff.pricingTest.exteriorShare.measured ? "measured share" : "estimate"}</Badge></td></tr>
          <tr><td>Subscription used per vehicle</td><td><b>{usd(eff.pricingTest.apiPerVehicle)}</b> · one subscription covers about <b>{eff.pricingTest.vehiclesPerSubscription}</b> vehicles a month</td></tr>
          <tr><td>Your review time per vehicle</td><td><b>{eff.pricingTest.reviewMinPerVehicle.toFixed(0)} min</b> <Badge>{eff.labor.reviewTime.measured ? "measured" : "estimate"}</Badge></td></tr>
          <tr><td>Vehicles a month to cover the subscription</td><td><b>{eff.pricingTest.breakEvenVehicles}</b>; after that each vehicle adds {usd(eff.pricingTest.pricePerVehicle)} (until the {eff.subscription.included} calls are used)</td></tr>
        </tbody></table>
        <p className="small muted">Based on {eff.pricingTest.basis.join("; ")}.</p>
      </Card>
    </Page>
  );
}
