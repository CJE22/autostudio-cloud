import { businessData } from "@/lib/data";
import { Card, Empty, NotYet, Page, usd } from "../ui";

export default async function Business() {
  const b = await businessData();
  const paid = b.invoices.find((i) => i.status === "paid");
  const aiCost = b.usage.reduce((s, u) => s + u.cost, 0);
  return (
    <Page title="Business" sub="Revenue, costs and profitability.">
      <div className="grid">
        <Card title="Revenue (all time, test mode)"><div className="stat">{usd(paid?.s ?? 0)}</div><p className="muted small">{paid?.n ?? 0} paid invoices</p></Card>
        <Card title="Expenses this month"><div className="stat">{usd(b.expensesMonth)}</div></Card>
        <Card title="AI service costs this month"><div className="stat">{usd(aiCost)}</div></Card>
        <Card title="Estimated profit this month"><div className="stat">{usd((paid?.s ?? 0) - b.expensesMonth - aiCost)}</div>
          <p className="muted small">Becomes meaningful once real invoices exist.</p></Card>
      </div>
      <div className="grid two" style={{ marginTop: 16 }}>
        <Card title="AI usage this month">
          {b.usage.length ? (
            <table><thead><tr><th>Service</th><th>Calls</th><th>Free/sandbox</th><th>Cost</th></tr></thead>
              <tbody>{b.usage.map((u) => <tr key={u.provider}><td>{u.provider}</td><td>{u.calls}</td><td>{u.sandbox_calls}</td><td>{usd(u.cost)}</td></tr>)}</tbody></table>
          ) : <Empty>No external calls this month.</Empty>}
        </Card>
        <Card title="Spending limits">
          <table><thead><tr><th>Service</th><th>Monthly limit</th><th>Free calls/day</th></tr></thead>
            <tbody>{b.limits.map((l) => <tr key={l.provider}><td>{l.provider}</td><td>{usd(l.monthly_limit_usd)}</td><td>{l.daily_free_calls ?? "-"}</td></tr>)}</tbody></table>
          <p className="muted small">At $0, paid calls are blocked. Change limits in Settings.</p>
        </Card>
      </div>
      <NotYet phase={7}>Stripe test-mode invoices, payments and recurring subscriptions</NotYet>
    </Page>
  );
}
