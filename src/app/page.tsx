import Link from "next/link";
import { homeData } from "@/lib/data";
import { completeTask } from "./actions";
import { Badge, Card, Empty, Page, usd } from "./ui";

export default async function Home() {
  const h = await homeData();
  const inReview = (h.photos.needs_review ?? 0);
  const processing = (h.photos.queued ?? 0) + (h.photos.processing ?? 0);
  return (
    <Page title="Home" sub="What needs your attention today.">
      <div className="grid">
        <Card title="New qualified dealerships" right={<Link href="/discover">Discover →</Link>}>
          <div className="stat">{h.qualifiedCount}</div>
          {h.opportunities.length ? (
            <ul className="plain">{h.opportunities.map((o) => (
              <li key={o.id} className="spread"><span>{o.name}<span className="muted small"> · {[o.city, o.state].filter(Boolean).join(", ")}</span></span>
                {o.score !== null && <Badge tone="info">{o.score}</Badge>}</li>))}</ul>
          ) : <Empty>No qualified dealerships yet. Automatic discovery is switched off until Phase 4.</Empty>}
        </Card>

        <Card title="Sales tasks">
          {h.tasks.length ? (
            <ul className="plain">{h.tasks.map((t) => (
              <li key={t.id} className="spread"><span>{t.title}{t.dealer && <span className="muted small"> · {t.dealer}</span>}
                {t.due_at && <span className="muted small"> · due {new Date(t.due_at).toLocaleDateString()}</span>}</span>
                <form action={completeTask}><input type="hidden" name="id" value={t.id} /><button>Done</button></form></li>))}</ul>
          ) : <Empty>No open tasks.</Empty>}
        </Card>

        <Card title="Active clients" right={<Link href="/clients">Clients →</Link>}>
          <div className="stat">{h.activeClients}</div>
          <p className="muted small">Onboarding or active service.</p>
        </Card>

        <Card title="Photography" right={<Link href="/studio">Studio →</Link>}>
          <div className="row"><div><div className="stat">{processing}</div><div className="muted small">processing</div></div>
            <div><div className="stat">{inReview}</div><div className="muted small">awaiting your approval</div></div></div>
          <p className="muted small">Background jobs: {h.jobs.queued} queued · {h.jobs.running} running · {h.jobs.failed} failed</p>
        </Card>

        <Card title="This month" right={<Link href="/business">Business →</Link>}>
          <div className="row"><div><div className="stat">{usd(h.revenueMonth)}</div><div className="muted small">revenue received</div></div>
            <div><div className="stat">{usd(h.aiCostMonth)}</div><div className="muted small">AI service costs</div></div></div>
        </Card>

        <Card title="Notifications">
          {h.notifications.length ? (
            <ul className="plain">{h.notifications.map((n) => (
              <li key={n.id}><Badge tone={n.level === "problem" ? "bad" : n.level === "attention" ? "warn" : "info"}>{n.level}</Badge> {n.title}
                {n.body && <div className="muted small">{n.body}</div>}</li>))}</ul>
          ) : <Empty>Nothing new.</Empty>}
        </Card>
      </div>
    </Page>
  );
}
