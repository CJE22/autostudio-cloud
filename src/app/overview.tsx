// Overview (new interface): an operational dashboard built only from recorded data. Nothing here is estimated.
import Link from "next/link";
import { db } from "@/lib/db";
import { homeData } from "@/lib/data";
import { completeTask } from "./actions";
import { usd } from "./ui";

const ACTIVITY: Record<string, string> = {
  "production.approved": "Paid photo batch approved", "production.resumed": "Paid photo batch continued", "photoroom_production.plan_confirmed": "Photoroom subscription confirmed",
  "photoroom_production.key.saved": "Production key saved", "environment.preview_requested": "Environment preview requested", "dealership.decided": "Dealership decision recorded",
  "client.created": "Client created", "invoice.recorded": "Invoice recorded", "branding.saved": "Branding saved", "contact.logged": "Contact logged",
};
const when = (t: string) => {
  const d = new Date(t), s = (Date.now() - d.getTime()) / 1000;
  if (s < 60) return "just now"; if (s < 3600) return `${Math.floor(s / 60)} min ago`; if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
};
const label = (a: string) => ACTIVITY[a] ?? a.replace(/[._]/g, " ").replace(/^\w/, (c) => c.toUpperCase());

export default async function Overview() {
  const h = await homeData();
  const d = await db();
  const [inv, jobs, acts] = await Promise.all([
    d.query<{ n: number; s: number; overdue: number }>(`SELECT count(*)::int n, COALESCE(sum(amount_usd), 0)::float s,
       count(*) FILTER (WHERE due_at < now())::int overdue FROM invoices i
       WHERE paid_at IS NULL AND status NOT IN ('void', 'paid') AND NOT livemode
         AND NOT EXISTS (SELECT 1 FROM clients c JOIN dealerships x ON x.id = c.dealership_id WHERE x.is_test AND c.id = i.client_id)`),
    d.query<{ kind: string; status: string; n: number }>(`SELECT kind, status, count(*)::int n FROM jobs WHERE status IN ('queued', 'running') AND kind LIKE 'photo.%'
       AND (status = 'running' OR run_after IS NULL OR run_after <= now() + interval '10 minutes') GROUP BY 1, 2`),
    d.query<{ action: string; target: string | null; created_at: string }>(
      "SELECT action, target, created_at FROM audit_log WHERE actor <> 'system' OR action LIKE 'production.%' ORDER BY created_at DESC LIMIT 8"),
  ]);
  const { demoRows } = await import("@/lib/demos");
  const demos = await demoRows(d);
  const held = Number((await d.query<{ n: number }>("SELECT count(*)::int n FROM scenes WHERE analysis ? 'hold'"))[0]?.n ?? 0);
  const toConfirm = Number((await d.query<{ n: number }>("SELECT count(*)::int n FROM scenes WHERE status = 'selected'"))[0]?.n ?? 0);
  const opportunities = Number((await d.query<{ n: number }>("SELECT count(*)::int n FROM dealerships WHERE pipeline IN ('contacted', 'interested', 'proposal_sent', 'follow_up') AND NOT is_test"))[0]?.n ?? 0);
  const active = jobs.reduce((a, j) => a + Number(j.n), 0);
  const running = jobs.filter((j) => j.status === "running").reduce((a, j) => a + Number(j.n), 0);
  const unpaid = inv[0] ?? { n: 0, s: 0, overdue: 0 };
  const now = Date.now();
  const attention = [
    ...h.followUps.filter((f) => new Date(f.next_follow_up).getTime() < now).map((f) => ({ tone: "bad", text: `Follow-up overdue: ${f.name}`, href: `/prospects/${f.id}` })),
    ...(h.awaitingReview ? [{ tone: "warn", text: `${h.awaitingReview} photograph${h.awaitingReview === 1 ? "" : "s"} waiting for your review`, href: "/studio/review" }] : []),
    ...(held ? [{ tone: "bad", text: `${held} gallery${held === 1 ? "" : " galleries"} on hold: the first photo needs a look before the others are made`, href: "/studio/autoscene" }] : []),
    ...(toConfirm ? [{ tone: "warn", text: `${toConfirm} vehicle gallery${toConfirm === 1 ? "" : " galleries"} waiting for you to confirm the environment`, href: "/studio/autoscene" }] : []),
    ...demos.filter((x) => !x.approvedAt && x.photos > 0 && x.reviewed === x.photos).map((x) => ({ tone: "warn", text: `Demonstration for ${x.name} is reviewed: approve it before sending`, href: "/studio/autoscene#demos" })),
    ...(Number(unpaid.overdue) ? [{ tone: "bad", text: `${unpaid.overdue} invoice${unpaid.overdue === 1 ? "" : "s"} overdue`, href: "/business" }] : []),
    ...(h.failedJobs ? [{ tone: "warn", text: `${h.failedJobs} task${h.failedJobs === 1 ? "" : "s"} failed in the last 2 days`, href: "/settings?tab=advanced" }] : []),
    ...h.notifications.filter((n) => n.level !== "info").map((n) => ({ tone: n.level === "problem" ? "bad" : "warn", text: n.title, href: "/notifications" })),
  ];
  return (
    <>
      <div className="ds-head">
        <div><h1>Home</h1><p>What needs your attention today. Every figure here is recorded, never estimated.</p></div>
      </div>
      <div className="ds-tiles">
        <Link className="ds-tile" href="/discover"><b>Find dealerships</b><span>Independent dealers whose photos suit our collections</span></Link>
        <Link className="ds-tile" href="/studio/new"><b>Create a demonstration</b><span>Pick a dealership and a vehicle, step by step</span></Link>
        <Link className="ds-tile" href="/studio/review"><b>Review photographs</b><span>{h.awaitingReview} waiting for your decision</span></Link>
        <Link className="ds-tile" href="/prospects?step=interested"><b>Add a client</b><span>Convert an interested prospect into a client</span></Link>
      </div>

      <div className="ds-kpis">
        <Link className="ds-kpi" href="/business"><div className="ds-kpi-label">Revenue this month</div><div className="ds-kpi-value">{usd(h.revenueMonth)}</div><div className="ds-kpi-note">payments received · {usd(Number(unpaid.s))} outstanding</div></Link>
        <Link className="ds-kpi" href="/clients"><div className="ds-kpi-label">Active clients</div><div className="ds-kpi-value">{h.activeClients}</div><div className="ds-kpi-note">onboarding or active</div></Link>
        <Link className="ds-kpi" href="/prospects"><div className="ds-kpi-label">Sales opportunities</div><div className="ds-kpi-value">{opportunities}</div><div className="ds-kpi-note">in conversation · {h.awaitingContact} not contacted yet</div></Link>
        <Link className="ds-kpi" href="/studio"><div className="ds-kpi-label">Photography jobs</div><div className="ds-kpi-value">{active}</div><div className="ds-kpi-note">{running} running now</div></Link>
        <Link className="ds-kpi" href="/studio/review"><div className="ds-kpi-label">Awaiting review</div><div className="ds-kpi-value">{h.awaitingReview}</div><div className="ds-kpi-note">{h.approvedPhotos} approved</div></Link>
        <Link className="ds-kpi" href="#attention"><div className="ds-kpi-label">Needs attention</div><div className="ds-kpi-value">{attention.length}</div><div className="ds-kpi-note">tasks and checks below</div></Link>
      </div>

      <div className="ds-cols">
        <div>
          <section className="ds-panel" id="attention">
            <div className="ds-panel-head"><h2>Needs your attention</h2><Link href="/notifications">All notifications</Link></div>
            <ul className="ds-rows">
              {attention.length ? attention.slice(0, 7).map((a) => (
                <li key={a.text}><span className={`ds-dot-s ${a.tone}`} /><Link className="ds-row-main" href={a.href}>{a.text}</Link><span className="ds-row-end">Open →</span></li>))
                : <li className="ds-empty">Nothing needs your attention right now.</li>}
            </ul>
          </section>
          <section className="ds-panel">
            <div className="ds-panel-head"><h2>Strong opportunities</h2><Link href="/discover?tier=strong">{h.qualifiedCount} in Discover</Link></div>
            <ul className="ds-rows">
              {h.opportunities.length ? h.opportunities.map((o) => (
                <li key={o.id}><Link className="ds-row-main" href={`/prospects/${o.id}`}><b>{o.name}</b><span className="ds-row-sub">{[o.city, o.state].filter(Boolean).join(", ") || "Location unknown"}</span></Link>
                  {o.score !== null && <span className="ds-row-end">Score {o.score}</span>}</li>))
                : <li className="ds-empty">No strong opportunities waiting.</li>}
            </ul>
          </section>
          <section className="ds-panel">
            <div className="ds-panel-head"><h2>Recent activity</h2></div>
            <ul className="ds-rows">
              {acts.length ? acts.map((a, i) => (
                <li key={i}><span className="ds-row-main">{label(a.action)}</span><span className="ds-row-end">{when(a.created_at)}</span></li>))
                : <li className="ds-empty">No activity recorded yet.</li>}
            </ul>
          </section>
        </div>
        <div>
          <section className="ds-panel">
            <div className="ds-panel-head"><h2>Upcoming follow-ups</h2><Link href="/prospects">Prospects</Link></div>
            <ul className="ds-rows">
              {h.followUps.length ? h.followUps.map((f) => {
                const late = new Date(f.next_follow_up).getTime() < now;
                return <li key={f.id}><span className={`ds-dot-s ${late ? "bad" : ""}`} /><Link className="ds-row-main" href={`/prospects/${f.id}`}>{f.name}</Link>
                  <span className="ds-row-end">{late ? "Overdue · " : ""}{new Date(f.next_follow_up).toLocaleDateString(undefined, { month: "short", day: "numeric" })}</span></li>;
              }) : <li className="ds-empty">No follow-ups in the next 7 days.</li>}
            </ul>
          </section>
          <section className="ds-panel">
            <div className="ds-panel-head"><h2>Tasks</h2></div>
            <ul className="ds-rows">
              {h.tasks.length ? h.tasks.map((t) => (
                <li key={t.id}><span className="ds-row-main">{t.title}<span className="ds-row-sub">{[t.dealer, t.due_at && new Date(t.due_at).toLocaleDateString()].filter(Boolean).join(" · ")}</span></span>
                  <form action={completeTask}><input type="hidden" name="id" value={t.id} /><button>Done</button></form></li>))
                : <li className="ds-empty">No open tasks.</li>}
            </ul>
          </section>
          <section className="ds-panel">
            <div className="ds-panel-head"><h2>This month</h2><Link href="/business">Business</Link></div>
            <ul className="ds-rows">
              <li><span className="ds-row-main">Revenue received</span><span className="ds-row-end">{usd(h.revenueMonth)}</span></li>
              <li><span className="ds-row-main">Photoroom allowance used<span className="ds-row-sub">credit value, inside the flat subscription</span></span><span className="ds-row-end">{usd(h.aiCostMonth)}</span></li>
              <li><span className="ds-row-main">Other expenses</span><span className="ds-row-end">{usd(h.expensesMonth)}</span></li>
            </ul>
          </section>
        </div>
      </div>
    </>
  );
}
