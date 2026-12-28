import Link from "next/link";
import { homeData } from "@/lib/data";
import { completeTask } from "./actions";
import { Badge, Card, Empty, Page, usd } from "./ui";
import { isV2 } from "@/lib/ui-mode";
import Overview from "./overview";

export default async function Home() {
  if (await isV2()) return <Overview />;
  const h = await homeData();
  const inReview = h.awaitingReview;
  const processing = (h.photos.queued ?? 0) + (h.photos.processing ?? 0);
  const now = Date.now();
  const problems = [
    ...(h.failedJobs ? [{ text: `${h.failedJobs} task${h.failedJobs === 1 ? "" : "s"} failed in the last 2 days (photography or research)`, href: "/settings?tab=advanced" }] : []),
    ...h.followUps.filter((f) => new Date(f.next_follow_up).getTime() < now).map((f) => ({ text: `Overdue follow-up: ${f.name}`, href: `/prospects/${f.id}` })),
    ...h.notifications.filter((n) => n.level === "problem").map((n) => ({ text: n.title, href: "/settings" })),
  ];
  return (
    <Page title="Home" sub="What needs your attention today.">
      <div className="row" style={{ marginBottom: 14 }}>
        <Link className="btn primary" href="/discover?tier=strong">Find dealerships</Link>
        <Link className="btn" href="/prospects?step=new">Contact prospects</Link>
        <Link className="btn" href="/studio/simple">Import a gallery</Link>
        <Link className="btn" href="/studio/simple#review">Review photographs</Link>
      </div>
      {problems.length > 0 && <Card title="Needs attention"><ul className="plain">{problems.slice(0, 6).map((p) => <li key={p.text}><Badge tone="bad">!</Badge> <Link href={p.href}>{p.text}</Link></li>)}</ul></Card>}
      <div className="grid">
        <Card title="Strong opportunities to review" right={<Link href="/discover?tier=strong">Discover →</Link>}>
          <div className="stat">{h.qualifiedCount}</div>
          {h.opportunities.length ? (
            <ul className="plain">{h.opportunities.map((o) => (
              <li key={o.id} className="spread"><Link href={`/prospects/${o.id}`}>{o.name}<span className="muted small"> · {[o.city, o.state].filter(Boolean).join(", ")}</span></Link>
                {o.score !== null && <Badge tone="info">{o.score}</Badge>}</li>))}</ul>
          ) : <Empty>No strong opportunities waiting. Verify more dealerships' websites in Discover.</Empty>}
        </Card>

        <Card title="Prospects" right={<Link href="/prospects">Prospects →</Link>}>
          <div className="row"><div><div className="stat">{h.savedProspects}</div><div className="muted small">saved prospects</div></div>
            <div><Link href="/prospects?step=new"><div className="stat">{h.awaitingContact}</div></Link><div className="muted small">awaiting first contact</div></div>
            <div><div className="stat">{h.pipeline.interested ?? 0}</div><div className="muted small">interested</div></div></div>
        </Card>

        <Card title="Upcoming follow-ups">
          {h.followUps.length ? <ul className="plain">{h.followUps.map((f) => (
            <li key={f.id} className="spread"><Link href={`/prospects/${f.id}`}>{f.name}</Link>
              <Badge tone={new Date(f.next_follow_up).getTime() < now ? "bad" : ""}>{new Date(f.next_follow_up).toLocaleDateString()}</Badge></li>))}</ul>
            : <Empty>No follow-ups in the next 7 days.</Empty>}
          {h.tasks.length > 0 && <ul className="plain">{h.tasks.map((t) => (
            <li key={t.id} className="spread"><span className="small">{t.title}{t.dealer && <span className="muted"> · {t.dealer}</span>}{t.due_at && <span className="muted"> · {new Date(t.due_at).toLocaleDateString()}</span>}</span>
              <form action={completeTask}><input type="hidden" name="id" value={t.id} /><button>Done</button></form></li>))}</ul>}
        </Card>

        <Card title="Clients" right={<Link href="/clients">Clients →</Link>}>
          <div className="stat">{h.activeClients}</div>
          <p className="muted small">Onboarding or active service.</p>
        </Card>

        <Card title="Photography" right={<Link href="/studio/simple">Studio →</Link>}>
          <div className="row"><div><div className="stat">{processing}</div><div className="muted small">processing</div></div>
            <div><div className="stat">{inReview}</div><div className="muted small">awaiting review</div></div>
            <div><div className="stat">{h.approvedPhotos}</div><div className="muted small">approved, ready to deliver</div></div></div>
        </Card>

        <Card title="This month" right={<Link href="/business">Business →</Link>}>
          <div className="row"><div><div className="stat">{usd(h.revenueMonth)}</div><div className="muted small">revenue received</div></div>
            <div><div className="stat">{usd(h.aiCostMonth + h.expensesMonth)}</div><div className="muted small">expenses (incl. {usd(h.aiCostMonth)} API)</div></div></div>
          <p className="muted small">Recorded payments and costs only; nothing estimated.</p>
        </Card>
      </div>
    </Page>
  );
}
