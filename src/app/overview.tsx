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
  const held = Number((await d.query<{ n: number }>("SELECT count(*)::int n FROM scenes WHERE analysis ? 'hold' AND id NOT LIKE 'concept-%'"))[0]?.n ?? 0);
  const toConfirm = Number((await d.query<{ n: number }>("SELECT count(*)::int n FROM scenes WHERE status = 'selected'"))[0]?.n ?? 0);
  const opportunities = Number((await d.query<{ n: number }>("SELECT count(*)::int n FROM dealerships WHERE pipeline IN ('contacted', 'interested', 'proposal_sent', 'follow_up') AND NOT is_test"))[0]?.n ?? 0);
  const active = jobs.reduce((a, j) => a + Number(j.n), 0);
  const running = jobs.filter((j) => j.status === "running").reduce((a, j) => a + Number(j.n), 0);
  const unpaid = inv[0] ?? { n: 0, s: 0, overdue: 0 };
  const now = Date.now();
  const attention = [
    ...h.followUps.filter((f) => new Date(f.next_follow_up).getTime() < now).map((f) => ({ tone: "bad", text: `Follow-up overdue: ${f.name}`, href: `/prospects/${f.id}` })),
    ...(held ? [{ tone: "bad", text: `${held} gallery${held === 1 ? "" : " galleries"} on hold: the first photo needs a look before the others are made`, href: "/studio" }] : []),
    ...(toConfirm ? [{ tone: "warn", text: `${toConfirm} vehicle gallery${toConfirm === 1 ? "" : " galleries"} waiting for you to choose the photography style`, href: "/studio" }] : []),
    ...demos.filter((x) => !x.approvedAt && x.photos > 0 && x.reviewed === x.photos).map((x) => ({ tone: "warn", text: `Demonstration for ${x.name} is reviewed: approve it before sending`, href: `/prospects/${x.dealershipId}/demo` })),
    ...(Number(unpaid.overdue) ? [{ tone: "bad", text: `${unpaid.overdue} invoice${unpaid.overdue === 1 ? "" : "s"} overdue`, href: "/business" }] : []),
    ...(h.failedJobs ? [{ tone: "warn", text: `${h.failedJobs} task${h.failedJobs === 1 ? "" : "s"} failed in the last 2 days`, href: "/settings?tab=advanced" }] : []),
    ...h.notifications.filter((n) => n.level !== "info").map((n) => ({ tone: n.level === "problem" ? "bad" : "warn", text: n.title, href: "/notifications" })),
  ];
  const [toContact, toDemo, payments, clientJobs] = await Promise.all([
    d.query<{ id: string; name: string; city: string | null; state: string | null; phone: string | null }>(
      `SELECT id, name, city, state, phone FROM dealerships WHERE pipeline IN ('new', 'ready') AND NOT is_test ORDER BY score DESC NULLS LAST, created_at LIMIT 5`),
    d.query<{ id: string; name: string }>(
      `SELECT x.id, x.name FROM dealerships x WHERE NOT x.is_test AND COALESCE(x.pipeline, '') NOT IN ('converted', 'not_interested')
         AND (SELECT granted FROM permissions p WHERE p.dealership_id = x.id AND p.scope = 'external_ai' ORDER BY recorded_at DESC LIMIT 1)
         AND NOT EXISTS (SELECT 1 FROM clients c WHERE c.dealership_id = x.id AND NOT (c.preferences ? 'demo_record')) ORDER BY x.name LIMIT 8`),
    d.query<{ id: string; client_id: string; name: string; description: string | null; amount: number; due_at: string | null }>(
      `SELECT i.id, i.client_id, x.name, i.description, i.amount_usd::float amount, i.due_at::text FROM invoices i JOIN clients c ON c.id = i.client_id JOIN dealerships x ON x.id = c.dealership_id
       WHERE i.paid_at IS NULL AND i.status NOT IN ('void', 'paid') AND NOT i.livemode AND NOT x.is_test ORDER BY i.due_at NULLS LAST LIMIT 5`),
    d.query<{ id: string; vehicle: string; name: string }>(
      `SELECT s.id, s.vehicle, x.name FROM scenes s JOIN photos p ON p.id = s.photo_ids[1] JOIN clients c ON c.id = p.client_id JOIN dealerships x ON x.id = c.dealership_id
       WHERE s.status <> 'retired' AND NOT (c.preferences ? 'demo_record') AND NOT x.is_test ORDER BY s.updated_at DESC LIMIT 5`),
  ]);
  const demoDone = new Set(demos.map((x) => x.dealershipId));
  const prepare = toDemo.filter((x) => !demoDone.has(x.id));
  const approveDemos = demos.filter((x) => !x.approvedAt && x.photos > 0);
  const { reviewQueue } = await import("@/lib/review-queue");
  const reviews = (await reviewQueue(d)).filter((r) => r.pending > 0).slice(0, 5);
  const Panel = ({ title, href, link, empty, children, n }: { title: string; href: string; link: string; empty: string; n: number; children: React.ReactNode }) => (
    <section className="ds-panel"><div className="ds-panel-head"><h2>{title}{n ? ` (${n})` : ""}</h2><Link href={href}>{link}</Link></div>
      <ul className="ds-rows">{n ? children : <li className="ds-empty">{empty}</li>}</ul></section>);
  return (
    <>
      <div className="ds-head">
        <div><h1>Home</h1><p>What to do next, in order. Figures come from what you recorded, never estimates.</p></div>
      </div>
      <div className="ds-tiles">
        <Link className="ds-tile" href="/discover"><b>Find dealerships</b><span>Independent dealers whose photos suit our collections</span></Link>
        <Link className="ds-tile" href="/prospects"><b>Create a demonstration</b><span>Open a prospect and click Create demonstration</span></Link>
        <Link className="ds-tile" href="/studio/review"><b>Review photographs</b><span>{h.awaitingReview} waiting for your decision</span></Link>
        <Link className="ds-tile" href="/clients"><b>Start a customer job</b><span>Open a client and click Create a job</span></Link>
      </div>

      <div className="ds-cols">
        <div>
          <Panel title="Dealerships to contact" href="/prospects" link="All prospects" n={toContact.length} empty="Everyone saved has been contacted. Find more in Discover.">
            {toContact.map((o) => <li key={o.id}><Link className="ds-row-main" href={`/prospects/${o.id}#call`}><b>{o.name}</b><span className="ds-row-sub">{[o.city, o.state].filter(Boolean).join(", ")}{o.phone ? ` · ${o.phone}` : ""}</span></Link><Link className="btn" href={`/prospects/${o.id}#call`}>Call script</Link></li>)}
          </Panel>
          <Panel title="Demonstrations to prepare" href="/prospects" link="Prospects" n={prepare.length + approveDemos.length} empty="None yet: a dealership appears here once you record its permission to use Photoroom.">
            {approveDemos.map((x) => <li key={x.dealershipId}><Link className="ds-row-main" href={`/prospects/${x.dealershipId}/demo`}><b>{x.name}</b><span className="ds-row-sub">{x.reviewed < x.photos ? `${x.photos - x.reviewed} photos to review` : "reviewed: approve before sending"}</span></Link><Link className="btn primary" href={`/prospects/${x.dealershipId}/demo`}>Open</Link></li>)}
            {prepare.map((x) => <li key={x.id}><Link className="ds-row-main" href={`/prospects/${x.id}/demo`}><b>{x.name}</b><span className="ds-row-sub">permission recorded</span></Link><Link className="btn" href={`/prospects/${x.id}/demo`}>Create demonstration</Link></li>)}
          </Panel>
          <Panel title="Photographs awaiting review" href="/studio/review" link="Review" n={reviews.length} empty="Nothing to review.">
            {reviews.map((r) => <li key={r.tag}><Link className="ds-row-main" href={`/studio/workspace?tag=${encodeURIComponent(r.tag)}`}><b style={{ textTransform: "capitalize" }}>{r.vehicle}</b><span className="ds-row-sub">{r.dealer ?? "Sample and test photography"}</span></Link><span className="ds-row-end">{r.pending} to review</span></li>)}
          </Panel>
        </div>
        <div>
          <Panel title="Follow-ups" href="/prospects" link="Prospects" n={h.followUps.length} empty="No follow-ups in the next 7 days.">
            {h.followUps.map((f) => { const late = new Date(f.next_follow_up).getTime() < now;
              return <li key={f.id}><span className={`ds-dot-s ${late ? "bad" : ""}`} /><Link className="ds-row-main" href={`/prospects/${f.id}`}>{f.name}</Link>
                <span className="ds-row-end">{late ? "Overdue · " : ""}{new Date(f.next_follow_up).toLocaleDateString(undefined, { month: "short", day: "numeric" })}</span></li>; })}
          </Panel>
          <Panel title="Active customer jobs" href="/studio" link="Jobs" n={clientJobs.length} empty="No customer jobs yet. They start from a client's page: Create a job.">
            {clientJobs.map((j) => <li key={j.id}><Link className="ds-row-main" href={`/studio/jobs/${j.id}`}><b>{j.vehicle}</b><span className="ds-row-sub">{j.name}</span></Link><span className="ds-row-end">Open →</span></li>)}
          </Panel>
          <Panel title="Outstanding payments" href="/business" link="Business" n={payments.length} empty="Nothing outstanding.">
            {payments.map((i) => <li key={i.id}><Link className="ds-row-main" href={`/clients/${i.client_id}#invoices`}><b>{i.name}</b><span className="ds-row-sub">{i.description ?? "Invoice"}{i.due_at ? ` · due ${new Date(i.due_at).toLocaleDateString()}` : ""}</span></Link><span className="ds-row-end">{usd(i.amount)}</span></li>)}
          </Panel>
          {attention.length > 0 && <section className="ds-panel" id="attention">
            <div className="ds-panel-head"><h2>Other things to check</h2><Link href="/notifications">Notifications</Link></div>
            <ul className="ds-rows">{attention.slice(0, 6).map((a) => (
              <li key={a.text}><span className={`ds-dot-s ${a.tone}`} /><Link className="ds-row-main" href={a.href}>{a.text}</Link><span className="ds-row-end">Open →</span></li>))}</ul>
          </section>}
        </div>
      </div>

      <h2 className="small muted" style={{ margin: "22px 0 8px", textTransform: "uppercase", letterSpacing: ".04em" }}>Business at a glance</h2>
      <div className="ds-kpis" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))" }}>
        <Link className="ds-kpi" href="/business"><div className="ds-kpi-label">Revenue this month</div><div className="ds-kpi-value">{usd(h.revenueMonth)}</div><div className="ds-kpi-note">{usd(Number(unpaid.s))} outstanding</div></Link>
        <Link className="ds-kpi" href="/clients"><div className="ds-kpi-label">Active clients</div><div className="ds-kpi-value">{h.activeClients}</div><div className="ds-kpi-note">onboarding or active</div></Link>
        <Link className="ds-kpi" href="/prospects"><div className="ds-kpi-label">In conversation</div><div className="ds-kpi-value">{opportunities}</div><div className="ds-kpi-note">{h.awaitingContact} not contacted yet</div></Link>
        <Link className="ds-kpi" href="/business"><div className="ds-kpi-label">Photoroom credits this month</div><div className="ds-kpi-value">{Math.round(h.aiCostMonth * 10)}</div><div className="ds-kpi-note">part of the $100 subscription</div></Link>
      </div>
    </>
  );
}
