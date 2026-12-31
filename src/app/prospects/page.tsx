import Link from "next/link";
import { db } from "@/lib/db";
import { PIPELINE, pipelineCounts, prospectList } from "@/lib/discover";
import { DEFAULT_PRICING, getSetting, quote } from "@/lib/sales";
import { Badge, Card, Empty, Page } from "../ui";
import { isV2 } from "@/lib/ui-mode";
import { STAGES, salesStage, stageContext } from "@/lib/sales-stage";

export default async function Prospects({ searchParams }: { searchParams: Promise<{ step?: string; q?: string; test?: string; stage?: string }> }) {
  if (await isV2()) return <ProspectsV2 sp={await searchParams} />;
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

/** New interface: the eight-step sales pipeline, with the next recommended action for each dealership. */
async function ProspectsV2({ sp }: { sp: { step?: string; q?: string; test?: string; stage?: string } }) {
  const d = await db();
  const ctx = await stageContext(d);
  const all = [...await prospectList(d, undefined, sp.q, sp.test === "1"), ...await prospectList(d, "converted", sp.q, sp.test === "1"), ...await prospectList(d, "not_interested", sp.q, sp.test === "1")];
  const rows = all.map((p) => ({ ...p, s: salesStage(p, ctx) }));
  const count = (k: string) => rows.filter((r) => r.s.stage === k).length;
  const stage = sp.stage ?? (sp.step === "interested" ? "interested" : undefined);
  const shown = rows.filter((r) => stage ? r.s.stage === stage : r.s.stage !== "closed");
  const now = Date.now();
  const STAGE_LABEL = Object.fromEntries(STAGES) as Record<string, string>;
  return (
    <>
      <div className="ds-head"><div><h1>Prospects</h1><p>Your sales pipeline, from first call to paying client. Each dealership shows the next thing to do.</p></div>
        <div className="ds-actions"><Link className="btn" href="/discover">Find more dealerships</Link></div></div>
      <nav className="ds-pipe" aria-label="Pipeline">{STAGES.map(([k, l]) => <Link key={k} href={`/prospects?stage=${k}`} className={stage === k ? "on" : ""}><b>{count(k)}</b>{l}</Link>)}</nav>
      <section className="ds-panel">
        <div className="ds-panel-head"><h2>{stage ? STAGE_LABEL[stage] : "Open prospects"} <span className="muted small">({shown.length})</span></h2>
          <form method="get" className="row" style={{ gap: 6 }}>{stage && <input type="hidden" name="stage" value={stage} />}<input name="q" placeholder="Search name or city" defaultValue={sp.q ?? ""} /><button>Search</button>{(stage || sp.q) && <Link href="/prospects" className="small">Clear</Link>}</form></div>
        {shown.length ? <table className="ds-table"><thead><tr><th>Dealership</th><th>Stage</th><th>Next step</th><th>Phone</th><th>Inventory</th><th>Last contact</th></tr></thead>
          <tbody>{shown.map((p) => (
            <tr key={p.id}>
              <td><Link href={`/prospects/${p.id}`}><b>{p.name}</b></Link><div className="muted small">{[p.city, p.state].filter(Boolean).join(", ")}</div></td>
              <td><span className={`ds-pill ${p.s.stage === "closed" ? (p.s.won ? "ok" : "") : p.s.stage === "new" ? "" : "info"}`}>{p.s.stage === "closed" ? (p.s.won ? "Won" : "Lost") : STAGE_LABEL[p.s.stage]}</span></td>
              <td className="small" style={{ maxWidth: 360 }}>{p.next_follow_up && new Date(p.next_follow_up).getTime() < now ? <span className="ds-pill bad" style={{ marginRight: 6 }}>overdue</span> : null}{p.s.next}</td>
              <td className="small" style={{ whiteSpace: "nowrap" }}>{p.phone ?? <span className="muted">none found</span>}</td>
              <td className="small">{p.inventory_size ?? <span className="muted">—</span>}</td>
              <td className="small">{p.last_contact ? new Date(p.last_contact).toLocaleDateString() : <span className="muted">never</span>}</td>
            </tr>))}</tbody></table>
          : <ul className="ds-rows"><li className="ds-empty">No dealerships at this stage.</li></ul>}
      </section>
      <p className="small muted">Stages follow what is recorded: the step you set on each dealership, the Photoroom permission you recorded, and its demonstration. Calling scripts, emails and history are on each dealership&apos;s page.</p>
    </>
  );
}
