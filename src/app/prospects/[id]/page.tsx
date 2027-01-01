import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { ACCESS_LABELS, inventoryKind, PIPELINE, prospectProfile } from "@/lib/discover";
import { DEFAULT_BUSINESS, DEFAULT_PRICING, getSetting, problemFacts, salesPackage } from "@/lib/sales";
import { completeTask, decideDealership, logContact, setVisualAssessment, recordPermission, refreshDealer, saveDealerNotes, setPipeline } from "../../actions";
import { researchSettings } from "@/lib/research";
import { Badge, Card, Empty, Page, usd } from "../../ui";
import { isV2 } from "@/lib/ui-mode";

type X = Record<string, unknown>;
const SCOPES: Record<string, string> = { photos: "Use their photos", automated_access: "Automated website access", external_ai: "Send photos to Photoroom", branding: "Use their branding", ongoing: "Ongoing inventory", publishing: "Publish results" };

export default async function Prospect({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ duplicate?: string }> }) {
  const { id } = await params;
  const { duplicate } = await searchParams;
  const d = await db();
  const p = await prospectProfile(d, id);
  if (!p) notFound();
  const x = p.x as X & { name: string };
  const [biz, pricing] = await Promise.all([getSetting(d, "business", DEFAULT_BUSINESS), getSetting(d, "pricing", DEFAULT_PRICING)]);
  const dealer = x as unknown as Parameters<typeof salesPackage>[0];
  const pkg = salesPackage(dealer, biz, pricing, p.portfolioCount > 0);
  const checks = (await researchSettings(d)).website_checks;
  const client = (await d.query<{ id: string }>("SELECT id FROM clients WHERE dealership_id = $1 AND NOT (preferences ? 'demo_record')", [id]))[0];
  const cautions = (x.recommendation as { cautions?: string[] })?.cautions ?? [];
  const facts = problemFacts(dealer);
  const phones = ((x.phones as Array<{ number: string; label: string | null; source_url: string | null }>) ?? []).filter((v, i, a) => a.findIndex((w) => w.number === v.number) === i);
  const invHistory = await d.query<{ count: number | null; method: string; at: string }>("SELECT count, method, observed_at::text at FROM inventory_history WHERE dealership_id = $1 ORDER BY observed_at, id", [id]);
  const invFlag = x.inventory_flag as { status: string; note: string } | null;
  const inv = inventoryKind(x.inventory_size as number | null, x.inventory_source as string | null);
  const acc = ACCESS_LABELS[(x.access_status as string) ?? "unknown"] ?? ACCESS_LABELS.unknown;
  const sources = (x.sources as string[]) ?? [];
  const step = x.pipeline as string | null;
  const pa = x.photo_assessment as { photo_source?: { best_width?: number } } | null;
  const S_head = (<>
      <p className="small"><Link href="/prospects">← Prospects</Link> · <Link href="/discover">Discover</Link></p>
      {x.is_test ? <p className="small"><Badge tone="warn">TEST RECORD</Badge> Simulated data for checking the workflow. Kept out of your real lists and figures.</p> : null}
      {duplicate && <p className="small"><Badge tone="info">already here</Badge> This dealership was already in AutoStudio, so no duplicate was added.</p>}
  </>);
  const S_pipe = (<>
      <Card title="Sales pipeline">
        {step ? (
          <div className="row">{PIPELINE.map(([k, l]) => (
            <form key={k} action={setPipeline}><input type="hidden" name="id" value={id} /><input type="hidden" name="step" value={k} />
              <button className={k === step ? "primary" : ""} disabled={k === step}>{l}</button></form>))}</div>
        ) : (
          <div className="row"><span className="small muted">Not saved as a prospect yet.</span>
            <form action={decideDealership}><input type="hidden" name="id" value={id} /><input type="hidden" name="decision" value="saved" /><button className="primary">Save as prospect</button></form></div>
        )}
        {step && !["converted", "not_interested"].includes(step) && <p className="nextstep">
          <b>Next step:</b> {["new", "ready"].includes(step) ? (x.phone ? <>call {String(x.phone)}{x.decision_maker ? ` and ask for ${x.decision_maker}` : ""}. The <a href="#script">call script</a> and <a href="#email">email draft</a> are ready below; <a href="#log">record the call</a> afterwards.</> : <>find a phone number on their <a href={String(x.website ?? "#")} target="_blank" rel="noreferrer noopener">website</a>, or send the <a href="#email">email draft</a>.</>)
            : step === "interested" ? <><a href={`/prospects/${id}/proposal`}>create the proposal</a>, send it with examples from the <a href="/portfolio">portfolio</a>, then mark it sent.</>
            : step === "proposal_sent" ? <>follow up on the proposal; when they agree, choose &ldquo;Converted to client&rdquo;.</>
            : <>follow up as planned and <a href="#log">record the result</a>.</>}</p>}
        {client && <p className="small"><Link href={`/clients/${client.id}`} className="btn primary">Open client workspace →</Link></p>}
        {x.next_follow_up ? <p className="small">Next follow-up: <b>{new Date(String(x.next_follow_up)).toLocaleDateString()}</b></p> : null}
      </Card>
  </>);
  const S_facts = (<>
      <div className="grid">
        <Card title="Dealership">
          <p className="small">{x.website ? <a href={String(x.website)} target="_blank" rel="noreferrer noopener">{String(x.website)}</a> : <span className="muted">No website recorded</span>}</p>
          {x.address ? <p className="small">{String(x.address)}{x.zip ? `, ${x.zip}` : ""}</p> : null}
          <p className="small">Inventory: {inv === "counted" ? <>{String(x.inventory_size)} vehicles <Badge tone="info">counted on website</Badge></> : inv === "estimate" ? <>about {String(x.inventory_size)} <Badge>estimate</Badge></> : <span className="muted">unknown</span>}
            {p.listingCount ? <span className="muted"> · {p.listingCount} listings recorded</span> : null}
            {invFlag && <> <Badge tone={invFlag.status === "uncertain" ? "warn" : invFlag.status === "confirmed" ? "ok" : "info"}>{invFlag.status === "uncertain" ? "large change: uncertain" : invFlag.status === "confirmed" ? "change confirmed" : "large change"}</Badge><span className="muted"> {invFlag.note}</span></>}</p>
          {invHistory.length > 1 && <p className="small muted">Earlier counts: {invHistory.slice(0, -1).map((h) => `${h.count ?? "?"} (${h.method}, ${new Date(h.at).toLocaleDateString()})`).join(" → ")}</p>}
          <p className="small">Original photo size: {pa?.photo_source?.best_width ? `${pa.photo_source.best_width} px (measured)` : <span className="muted">unknown</span>}</p>
          <p className="small"><Badge tone={acc.tone}>{acc.label}</Badge></p>
          <p className="small muted">Information from {x.researched_at ? new Date(String(x.researched_at)).toLocaleDateString() : "an unknown date"} · evidence score {x.score != null ? String(x.score) : "none"}</p>
          {checks && x.website && !x.is_test ? <form action={refreshDealer}><input type="hidden" name="id" value={id} /><button>Check the website again</button></form>
            : <p className="small muted">Website checks are off (Settings → Research).</p>}
        </Card>
        <Card title="Contact">
          {x.decision_maker ? <p className="small">Decision-maker: <b>{String(x.decision_maker)}</b>{x.decision_maker_title ? `, ${x.decision_maker_title}` : ""}</p> : <p className="small muted">Decision-maker not found in public sources.</p>}
          <p className="small">{x.phone ? <>{String(x.phone)} {x.phone_verified ? <Badge tone="ok">verified on dealer website</Badge> : <Badge>unverified</Badge>}</> : <span className="muted">No phone found</span>}</p>
          {phones.length > 1 && <ul className="small plain">{phones.map((ph) => <li key={ph.number}>{/^\d{10}$/.test(ph.number) ? `(${ph.number.slice(0, 3)}) ${ph.number.slice(3, 6)}-${ph.number.slice(6)}` : ph.number}{ph.label && ph.label.replace(/\D/g, "") !== ph.number.replace(/\D/g, "") ? ` (${ph.label})` : ""} {ph.source_url && <a className="muted" href={ph.source_url} target="_blank" rel="noreferrer noopener">source</a>}</li>)}</ul>}
          {x.phone_note ? <p className="small muted">{String(x.phone_note)}</p> : null}
          <p className="small">{x.email ? String(x.email) : <span className="muted">No public email found</span>}</p>
        </Card>
      </div>
  </>);
  const S_photos = (<>
      <Card title="Photography opportunities">
        {facts.length ? <ul className="small">{facts.map((f) => <li key={f.text}>{f.text} {f.verified ? <Badge tone="info">measured</Badge> : <Badge>research note, not verified</Badge>}</li>)}</ul> : <Empty>No photography assessment yet.</Empty>}
        {cautions.length > 0 && <ul className="small">{cautions.map((c) => <li key={c}><Badge tone="warn">caution</Badge> {c}</li>)}</ul>}
        {(x.recommendation as { reasons?: string[] })?.reasons?.length ? <><h3>Why it was recommended</h3><ul className="small">{(x.recommendation as { reasons: string[] }).reasons.map((r) => <li key={r}>{r}</li>)}</ul></> : null}
        {p.listings.some((l) => l.photo_urls?.length) && !["blocked_terms", "blocked_robots"].includes(String(x.access_status)) && (() => {
          const shots = p.listings.filter((l) => l.photo_urls?.length).slice(0, 6);
          return <><h3>Look at their listing photos</h3>
            <p className="small muted">Loaded from the dealer&apos;s website in your browser, as if you visited it. Judge the backgrounds yourself; AutoStudio doesn&apos;t guess.</p>
            <div className="thumbs">{shots.map((l) => <a key={l.id} href={l.listing_url ?? "#"} target="_blank" rel="noreferrer noopener"><img src={l.photo_urls[0]} alt={l.title ?? "listing photo"} loading="lazy" referrerPolicy="no-referrer" /></a>)}</div>
            <div className="row">{(["busy", "mixed", "clean"] as const).map((v) => <form key={v} action={setVisualAssessment}><input type="hidden" name="id" value={id} /><input type="hidden" name="n" value={shots.length} /><input type="hidden" name="verdict" value={v} />
              <button>{v === "busy" ? "Busy backgrounds" : v === "mixed" ? "Mixed" : "Already clean"}</button></form>)}</div></>;
        })()}
        {p.listings.length > 0 && <><h3>Example listings</h3><ul className="small plain">{p.listings.map((l) => <li key={l.id}>{l.listing_url ? <a href={l.listing_url} target="_blank" rel="noreferrer noopener">{l.title ?? l.listing_url}</a> : l.title} <span className="muted">{l.photo_count ?? "?"} photos{l.price ? ` · ${usd(Number(l.price))}` : ""}</span></li>)}</ul></>}
      </Card>
  </>);
  const S_call = (<>
      <div className="grid">
        <Card title="Call script" id="script">
          {pkg.warnings.map((w) => <p key={w} className="small"><Badge tone="warn">note</Badge> {w}</p>)}
          <pre className="script">{pkg.script}</pre>
        </Card>
        <Card title="Email draft" id="email">
          <p className="small"><b>Subject:</b> {pkg.subject}</p>
          <pre className="script">{pkg.email}</pre>
          <p className="small muted">Copy it into your own email. AutoStudio never sends messages for you.</p>
        </Card>
      </div>
  </>);
  const S_pricing = (<>
      <div className="grid">
        <Card title="Pricing estimate" id="pricing">
          <ul className="small">{pkg.quote.lines.map((l) => <li key={l}>{l}</li>)}</ul>
          <p className="small muted">Suggested starting prices from Settings → Business. Nothing is promised until you send a quote yourself.</p>
          <Link className="btn primary" href={`/prospects/${id}/proposal`}>Create proposal</Link>
        </Card>
        <Card title="Follow-up plan">
          <ul className="small plain">{pkg.followUp.map((f) => <li key={f.date + f.action}><b>{f.date}</b> {f.action}</li>)}</ul>
          <p className="small muted">Portfolio examples available to send: {p.portfolioCount}.</p>
        </Card>
      </div>
  </>);
  const S_log = (<>
      <div className="grid">
        <Card title="Record a call or email" id="log">
          <form action={logContact} className="stack">
            <input type="hidden" name="id" value={id} />
            <div className="row"><select name="channel"><option value="call">Call</option><option value="email">Email</option><option value="visit">Visit</option><option value="text">Text</option><option value="other">Other</option></select>
              <select name="outcome"><option value="">Outcome…</option><option>No answer / voicemail</option><option>Spoke – call back later</option><option>Interested</option><option>Asked for email</option><option>Sent sample</option><option>Not interested</option></select></div>
            <textarea name="notes" rows={3} placeholder="Notes: who you spoke to, what they said" />
            <div className="row"><input name="next" placeholder="Next step (optional)" /><input type="date" name="due" /></div>
            <button className="primary">Save</button>
          </form>
          {p.log.length ? <ul className="small plain">{p.log.map((l) => <li key={l.id}><b>{new Date(l.created_at).toLocaleDateString()}</b> {l.channel}{l.outcome ? ` · ${l.outcome}` : ""}{l.notes ? <div className="muted">{l.notes}</div> : null}</li>)}</ul> : <p className="small muted">No contact recorded yet.</p>}
          {p.tasks.length > 0 && <><h3>Next steps</h3><ul className="small plain">{p.tasks.map((t) => <li key={t.id} className="spread"><span>{t.done_at ? "✓ " : ""}{t.title}{t.due_at ? ` · ${new Date(t.due_at).toLocaleDateString()}` : ""}</span>
            {!t.done_at && <form action={completeTask}><input type="hidden" name="id" value={t.id} /><button className="link">done</button></form>}</li>)}</ul></>}
        </Card>
        <Card title="Permissions">
          {Object.entries(SCOPES).map(([k, l]) => { const g = p.perms.find((q) => q.scope === k); return <p key={k} className="small">{l}: {g ? (g.granted ? <Badge tone="ok">granted</Badge> : <Badge tone="bad">refused</Badge>) : <Badge>not recorded</Badge>}{g && <span className="muted"> {g.evidence} ({new Date(g.recorded_at).toLocaleDateString()})</span>}</p>; })}
          <form action={recordPermission} className="row">
            <input type="hidden" name="id" value={id} />
            <select name="scope">{Object.entries(SCOPES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
            <select name="granted"><option value="yes">granted</option><option value="no">refused</option></select>
            <input name="evidence" placeholder="Based on… e.g. email from owner 22 Dec" required />
            <button>Record</button>
          </form>
        </Card>
      </div>
  </>);
  const S_notes = (<>
      <Card title="Notes and sources">
        <form action={saveDealerNotes} className="stack"><input type="hidden" name="id" value={id} /><textarea name="notes" rows={4} defaultValue={String(x.notes ?? "")} /><button>Save notes</button></form>
        {sources.length > 0 && <ul className="small plain">{sources.map((s) => <li key={s}><a href={s} target="_blank" rel="noreferrer noopener">{s}</a></li>)}</ul>}
      </Card>

  </>);
  const v2 = await isV2();
  const { salesStage, stageContext, STAGES } = await import("@/lib/sales-stage");
  const ss = salesStage({ id, pipeline: String(step ?? "new"), phone: (x.phone as string | null) ?? null, next_follow_up: (x.next_follow_up as string | null) ?? null }, await stageContext(d));
  const stIdx = STAGES.findIndex(([k]) => k === ss.stage);
  if (v2) return (
    <>
      <div className="ds-head"><div><h1>{x.name}</h1><p>{[x.city, x.state].filter(Boolean).join(", ") || "Location unknown"}{x.website ? <> · <a href={String(x.website)} target="_blank" rel="noreferrer noopener">website</a></> : null}{x.phone ? ` · ${String(x.phone)}` : ""}{x.inventory_size ? ` · ${String(x.inventory_size)} vehicles` : ""}</p></div>
        <div className="ds-actions">{client ? <Link className="btn primary" href={`/clients/${client.id}`}>Open client profile</Link> : <Link className={`btn ${["permission", "interested", "demo_prepared"].includes(ss.stage) ? "primary" : ""}`} href={`/prospects/${id}/demo`}>Create demonstration</Link>}<Link className="btn" href="/prospects">All prospects</Link></div></div>
      {x.is_test ? <div className="ds-note">TEST RECORD: simulated data, kept out of your real lists and figures.</div> : null}
      {duplicate && <div className="ds-note ok">This dealership was already in AutoStudio, so no duplicate was added.</div>}
      {step ? <>
        <ol className="ds-steps">{STAGES.map(([k, l], i) => <li key={k} className={i < stIdx ? "done" : i === stIdx ? "on" : ""}><b>{i < stIdx ? "✓" : i + 1}</b>{k === "closed" && ss.stage === "closed" ? (ss.won ? "Won" : "Lost") : l}</li>)}</ol>
        <section className="ds-panel" style={{ padding: "14px 18px" }}>
          <div className="row" style={{ justifyContent: "space-between", alignItems: "center", gap: 12 }}>
            <div><div className="small muted">Next step</div><div style={{ fontSize: 15, fontWeight: 550 }}>{ss.next}</div></div>
            <div className="row" style={{ gap: 8 }}><a className="btn" href="#call">Call script</a><a className="btn" href="#log">Record a call</a>{["permission", "demo_prepared"].includes(ss.stage) && <Link className="btn primary" href={`/prospects/${id}/demo`}>{ss.stage === "demo_prepared" ? "Open the demonstration" : "Create demonstration"}</Link>}</div>
          </div>
          <details style={{ marginTop: 10 }}><summary className="small">Change the step by hand</summary><div style={{ marginTop: 8 }}>{S_pipe}</div></details>
        </section></> : S_pipe}
      <div className="ds-sec">
        <nav className="ds-secnav" aria-label="Sections"><a href="#call">Call and email</a><a href="#log">History</a><a href="#perm">Permissions</a><a href="#photos">Their photos</a><a href="#pricing">Pricing and proposal</a><a href="#notes">Notes</a><a href="#research">Research details</a></nav>
        <div>
          <div id="call">{S_call}</div>
          <div id="perm">{S_log}</div>
          <div id="photos">{S_photos}</div>
          {S_pricing}
          <div id="notes">{S_notes}</div>
          <details id="research" className="ds-panel" style={{ padding: "12px 18px" }}><summary><b>Research details</b> <span className="small muted">website facts, inventory history, phone sources</span></summary><div style={{ marginTop: 12 }}>{S_facts}</div></details>
        </div>
      </div>
    </>
  );
  return (
    <Page title={x.name} sub={[x.city, x.state].filter(Boolean).join(", ") || "Location unknown"}>
      {S_head}{S_pipe}{S_facts}{S_photos}{S_call}{S_pricing}{S_log}{S_notes}
    </Page>
  );
}
