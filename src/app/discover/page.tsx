import Link from "next/link";
import { db } from "@/lib/db";
import { ACCESS_LABELS, discoverList, inventoryKind, TAG_LABELS, TIERS, tierWhy, type DiscoverFilters, type DiscoverRow } from "@/lib/discover";
import { addDealershipManually, decideDealership, startVerificationPlan, stopResearch } from "../actions";
import { researchSettings, verificationToday } from "@/lib/research";
import { evaluate } from "@/lib/autolearn";
import { Badge, Card, Empty, Page } from "../ui";
import { isV2 } from "@/lib/ui-mode";

const FEATURE_LABELS: Record<string, string> = { "contact:verified": "verified phone numbers", "transformation:high": "big before/after potential", "bg:outdoor": "outdoor lots",
  "res:large": "large original photos", "res:standard": "standard-size photos", "res:small": "small photos" };
const featureLabel = (f: string) => FEATURE_LABELS[f] ?? (f.startsWith("tag:") ? (TAG_LABELS[f.slice(4)] ?? f.slice(4)).toLowerCase() : f.startsWith("inv:") ? `${f.slice(4)} vehicles` : null);

function Photo({ r }: { r: DiscoverRow }) {
  if (r.cluttered != null) {
    const tags = (r.tags ?? []).map((t) => TAG_LABELS[t] ?? t);
    return <span><Badge tone="info">{r.method === "visual" ? "your check" : "measured"}</Badge> {Math.round(r.cluttered * 100)}% of {r.analyzed} vehicles on busy backgrounds{tags.length > 1 ? <span className="muted"> · {tags.filter((t) => t !== TAG_LABELS.cluttered_background).join(" · ")}</span> : null}</span>;
  }
  if (r.research_tags?.length) return <span><Badge>reported</Badge> <span className="muted">{r.research_tags.map((t) => TAG_LABELS[t] ?? t.replace(/_/g, " ")).join(" · ")}</span></span>;
  return <span className="muted">not assessed</span>;
}

export default async function Discover({ searchParams }: { searchParams: Promise<DiscoverFilters> }) {
  const f = await searchParams;
  const d = await db();
  const v2 = await isV2();
  const { rows, tierCounts, total, page, pages, states, liked } = await discoverList(d, f);
  const rs = await researchSettings(d);
  const vt = await verificationToday(d);
  const learn = await evaluate(d);
  const stages = Object.fromEntries((await d.query<{ k: string; n: number }>(
    `SELECT CASE WHEN stage IN ('discovered', 'qualified') THEN 'open' WHEN stage = 'rejected' THEN 'passed' WHEN stage IN ('lost') THEN 'not_interested'
       WHEN stage = 'client' THEN 'client' ELSE 'saved' END k, count(*)::int n FROM dealerships WHERE NOT is_test GROUP BY 1`)).map((r) => [r.k, Number(r.n)])) as Record<string, number>;
  const { reviewQueue } = await import("@/lib/visual-review");
  const rq = await reviewQueue(d, {});
  const tierLabel = Object.fromEntries(TIERS.map(([k, l]) => [k, l]));
  const qs = (extra: Record<string, string>) => "?" + new URLSearchParams(Object.entries({ ...Object.fromEntries(Object.entries(f).filter(([, v]) => v)), ...extra }).filter(([, v]) => v) as [string, string][]).toString();
  return (
    <Page title="Discover" sub="Independent used-car dealerships most likely to benefit, based on what their own listing photos show.">
      <div className="tabs">
        <Link href={qs({ tier: "", page: "" })} className={!f.tier ? "active" : ""}>All ({Object.values(tierCounts).reduce((a, b) => a + b, 0)})</Link>
        {TIERS.map(([k, l, help]) => <Link key={k} href={qs({ tier: k, page: "" })} className={f.tier === k ? "active" : ""} title={help}>{l} ({tierCounts[k] ?? 0})</Link>)}
      </div>
      {f.tier && <p className="small muted">{TIERS.find(([k]) => k === f.tier)?.[2]}</p>}
      <Card>
        <div className="spread"><div><b>Visual review</b> <span className="small muted">{rq.remaining} dealerships ready (best fit first) · {rq.waiting} waiting for website verification{rq.reviewed ? ` · ${rq.reviewed} reviewed${rq.medianMs ? `, median ${Math.round(rq.medianMs / 1000)} s each` : ""}` : ""}</span></div>
          <Link className="btn primary" href="/discover/review">Start visual review</Link></div>
        <p className="small muted">All {Object.values(stages).reduce((a, b) => a + b, 0)} dealerships: {stages.open ?? 0} not yet decided (the tabs above) · {stages.saved ?? 0} saved as prospects · {stages.not_interested ?? 0} not interested · {stages.passed ?? 0} passed · {stages.client ?? 0} clients.</p>
      </Card>
      <Card>
        <form className="filters" method="get">
          {f.tier && <input type="hidden" name="tier" value={f.tier} />}
          <input name="q" placeholder="Search name, city or website" defaultValue={f.q ?? ""} />
          <select name="state" defaultValue={f.state ?? ""}><option value="">All states</option>{states.map((s) => <option key={s.state} value={s.state}>{s.state} ({s.n})</option>)}</select>
          <select name="status" defaultValue={f.status ?? "open"}>
            <option value="open">Not yet saved</option><option value="saved">Saved</option><option value="rejected">Rejected</option><option value="all">All</option>
          </select>
          <select name="inv" defaultValue={f.inv ?? ""}><option value="">Any inventory size</option><option value="<20">Under 20</option><option value="20-39">20–39</option><option value="40-100">40–100</option><option value="101-150">101–150</option><option value=">150">Over 150</option><option value="unknown">Unknown</option></select>
          <select name="photo" defaultValue={f.photo ?? ""}><option value="">Any photography</option><option value="poor">Measured problems</option><option value="measured">Measured</option><option value="unmeasured">Not measured</option></select>
          <select name="res" defaultValue={f.res ?? ""}><option value="">Any original size</option><option value="large">Large (1000 px +)</option><option value="standard">Standard (700–999 px)</option><option value="small">Small (under 700 px)</option><option value="unknown">Unknown</option></select>
          <select name="access" defaultValue={f.access ?? ""}><option value="">Any website access</option><option value="allowed">Allows automated checks</option><option value="manual">Review by hand</option><option value="blocked">Blocked or offline</option></select>
          <select name="sort" defaultValue={f.sort ?? ""}><option value="">Best opportunities first</option><option value="match">Best match for me</option><option value="inventory">Largest inventory</option><option value="newest">Newest</option></select>
          <button className="primary">Apply</button> <Link href="/discover" className="small">Clear</Link>
        </form>
        {!v2 && <p className="small muted">&ldquo;Best match for me&rdquo; and the Visual Review order use your profile: busy or inconsistent backgrounds, large original photos, 20–150 vehicles, confirmed phone. {learn.verdict} <Link href="/settings?tab=research#autolearn">Details</Link>. The opportunity tiers use measured facts only.</p>}
        <p className="small muted">{total.toLocaleString()} dealerships · page {page} of {pages}</p>
        {rows.length ? (
          <div className="dlist">{rows.map((r) => {
            const inv = inventoryKind(r.inventory_size, r.inventory_source);
            const acc = ACCESS_LABELS[r.access_status ?? "unknown"] ?? ACCESS_LABELS.unknown;
            return (
              <article key={r.id} className="dcard">
                <div className="dhead">
                  <div>
                    <Link href={`/prospects/${r.id}`} className="dname">{r.name}</Link> <Badge tone={r.tier === "strong" ? "ok" : r.tier === "potential" ? "info" : r.tier === "low" ? "" : "warn"}>{tierLabel[r.tier]}</Badge>
                    {!v2 && r.match >= 6 && <> <Badge tone="info">fits your profile</Badge></>}{!v2 && r.match <= -2 && <> <Badge>unlike what you look for</Badge></>}
                    <div className="small muted">{[r.city, r.state].filter(Boolean).join(", ") || "Location unknown"}
                      {r.website && <> · <a href={r.website} target="_blank" rel="noreferrer noopener">{r.website.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")}</a></>}
                      {r.phone && <> · {r.phone} {!v2 && (r.phone_verified ? <Badge tone="ok">verified</Badge> : <Badge>unverified</Badge>)}</>}</div>
                  </div>
                  <div className="row">{!v2 && r.score != null && <span className={`score ${r.score >= 60 ? "hi" : ""}`} title="Evidence score">{r.score}</span>}
                    {v2 && <Link className="btn" href={`/prospects/${r.id}`}>Open</Link>}
                    {["discovered", "qualified", "rejected"].includes(r.stage) ? (<>
                      <form action={decideDealership}><input type="hidden" name="id" value={r.id} /><input type="hidden" name="decision" value="saved" /><button className="primary">Save</button></form>
                      {r.stage !== "rejected"
                        ? <form action={decideDealership}><input type="hidden" name="id" value={r.id} /><input type="hidden" name="decision" value="rejected" /><button>{v2 ? "Dismiss" : "Reject"}</button></form>
                        : <form action={decideDealership}><input type="hidden" name="id" value={r.id} /><input type="hidden" name="decision" value="restored" /><button>Restore</button></form>}
                    </>) : <Badge tone="ok">saved</Badge>}</div>
                </div>
                <div className="dfacts small">
                  <span><b>Inventory</b> {inv === "counted" ? <>{r.inventory_size} <Badge tone="info">counted</Badge></> : inv === "estimate" ? <>~{r.inventory_size} <Badge>estimate</Badge></> : <span className="muted">unknown</span>}</span>
                  <span><b>Photos</b> <Photo r={r} /></span>
                  {!v2 && <span><b>Originals</b> {r.best_width ? `${r.best_width} px` : <span className="muted">unknown</span>}</span>}
                  {!v2 && <span><Badge tone={acc.tone}>{acc.label}</Badge></span>}
                </div>
                <p className="small dwhy"><b>{tierWhy(r)}</b></p>
                {v2 ? <details className="small"><summary className="muted">Research details</summary><p className="small muted" style={{ margin: "6px 0 0" }}>{(r.recommendation.reasons ?? []).slice(0, 3).join(" · ") || "No other evidence recorded yet"} · originals {r.best_width ? `${r.best_width} px` : "unknown size"} · {acc.label} · evidence score {r.score ?? "—"} · {r.n_sources} sources · {r.researched_at ? new Date(r.researched_at).toLocaleDateString() : "date unknown"}</p></details>
                  : <p className="small dwhy muted">{(r.recommendation.reasons ?? []).slice(0, 3).join(" · ") || "No other evidence recorded yet"}
                  <span className="muted"> · {r.n_sources} sources · {r.researched_at ? new Date(r.researched_at).toLocaleDateString() : "date unknown"}</span></p>}
              </article>);
          })}</div>
        ) : <Empty>No dealerships match these filters. Import your research from the original AutoStudio in Settings, or clear the filters.</Empty>}
        {pages > 1 && <p className="row small" style={{ marginTop: 12 }}>{page > 1 && <Link href={qs({ page: String(page - 1) })}>← Previous</Link>} {page < pages && <Link href={qs({ page: String(page + 1) })}>Next →</Link>}</p>}
      </Card>
      {v2 ? <details className="ds-panel" style={{ padding: "12px 18px", marginTop: 14 }}><summary><b>Research tools</b> <span className="small muted">website verification, add a dealership by hand, how facts are measured</span></summary><div style={{ marginTop: 12 }}>
      <div className="grid two" style={{ marginTop: 14 }}>
        <Card title="Website verification">
          <p className="small">Checks existing dealerships&apos; own websites for current contact details, inventory and listing photos, so the visual review has what it needs. Strong first, then Potential, then the most promising Awaiting verification. Anything verified in the last 30 days is reused. Respects robots.txt and terms; never bypasses a block. $0.</p>
          {rs.website_checks && rs.verify_plan
            ? <div className="row"><Badge tone="info">running · {vt.today} of {vt.cap} checks used today</Badge>{vt.left === 0 && <span className="small muted">Today&apos;s cap is reached; checks continue after {new Date(vt.resetsAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.</span>}<form action={stopResearch}><button>Stop all website research</button></form><Link href="/discover/verification" className="small">Results →</Link></div>
            : <form action={startVerificationPlan} className="row"><input type="hidden" name="plan" value="existing-dealerships" /><select name="cap" defaultValue="60"><option value="30">30 a day</option><option value="60">60 a day</option><option value="100">100 a day</option></select>
                <button className="primary">Verify existing dealerships</button> <Link href="/discover/verification" className="small">Results →</Link></form>}
          <p className="small muted">Automatic nationwide discovery: {rs.discovery ? "on" : "off"}.</p>
        </Card>
        <Card title="Add a dealership you found">
          <form action={addDealershipManually} className="stack">
            <div className="row"><input name="name" placeholder="Dealership name" required /><input name="website" placeholder="Website" required /></div>
            <div className="row"><input name="city" placeholder="City" /><input name="state" placeholder="State" style={{ width: 60 }} /><input name="source" placeholder="Where you found it (e.g. Google Maps)" /></div>
            <div><button>Add (duplicates are refused)</button></div>
          </form>
          <p className="small muted">OpenStreetMap is incomplete, so add dealerships from any source you use.</p>
        </Card>
      </div>
      <Card>
        <p className="small muted">&ldquo;Measured&rdquo; means AutoStudio analysed the dealer&apos;s own listing photos where the website allowed it. &ldquo;Estimate&rdquo; and &ldquo;reported&rdquo; come from research and are not verified. Unknown values are shown as unknown.</p>
      </Card>
      </div></details> : <>
      <div className="grid two" style={{ marginTop: 14 }}>
        <Card title="Website verification">
          <p className="small">Checks existing dealerships&apos; own websites for current contact details, inventory and listing photos, so the visual review has what it needs. Strong first, then Potential, then the most promising Awaiting verification. Anything verified in the last 30 days is reused. Respects robots.txt and terms; never bypasses a block. $0.</p>
          {rs.website_checks && rs.verify_plan
            ? <div className="row"><Badge tone="info">running · {vt.today} of {vt.cap} checks used today</Badge>{vt.left === 0 && <span className="small muted">Today&apos;s cap is reached; checks continue after {new Date(vt.resetsAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.</span>}<form action={stopResearch}><button>Stop all website research</button></form><Link href="/discover/verification" className="small">Results →</Link></div>
            : <form action={startVerificationPlan} className="row"><input type="hidden" name="plan" value="existing-dealerships" /><select name="cap" defaultValue="60"><option value="30">30 a day</option><option value="60">60 a day</option><option value="100">100 a day</option></select>
                <button className="primary">Verify existing dealerships</button> <Link href="/discover/verification" className="small">Results →</Link></form>}
          <p className="small muted">Automatic nationwide discovery: {rs.discovery ? "on" : "off"}.</p>
        </Card>
        <Card title="Add a dealership you found">
          <form action={addDealershipManually} className="stack">
            <div className="row"><input name="name" placeholder="Dealership name" required /><input name="website" placeholder="Website" required /></div>
            <div className="row"><input name="city" placeholder="City" /><input name="state" placeholder="State" style={{ width: 60 }} /><input name="source" placeholder="Where you found it (e.g. Google Maps)" /></div>
            <div><button>Add (duplicates are refused)</button></div>
          </form>
          <p className="small muted">OpenStreetMap is incomplete, so add dealerships from any source you use.</p>
        </Card>
      </div>
      <Card>
        <p className="small muted">&ldquo;Measured&rdquo; means AutoStudio analysed the dealer&apos;s own listing photos where the website allowed it. &ldquo;Estimate&rdquo; and &ldquo;reported&rdquo; come from research and are not verified. Unknown values are shown as unknown.</p>
      </Card>
      </>}
    </Page>
  );
}
