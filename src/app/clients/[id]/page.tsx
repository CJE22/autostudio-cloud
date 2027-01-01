import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { clientWorkspace } from "@/lib/clients";
import { SIMPLE_BACKGROUNDS } from "@/lib/jobs/photo-handlers";
import { BASES } from "@/lib/photo/library";
import { addAgreement, addInvoice, clientAllowanceAction, markInvoicePaid, recordDelivery, saveClientBranding, saveClientPrefs } from "../../business-actions";
import { clientBranding } from "@/lib/branding";
import { STYLES } from "@/lib/photo/brand";
import { ENV, ENVIRONMENTS, envState } from "@/lib/photo/environments";
import { processClientNew } from "../../studio/actions";
import { Badge, Card, Empty, Page, usd } from "../../ui";
import { isV2 } from "@/lib/ui-mode";
import { randomUUID } from "node:crypto";
import { Submit } from "./submit";

const BASIS_TEXT: Record<string, string> = { own_photos: "My own photos", dealer_written_permission: "Dealer gave written permission", dealer_provided_folder: "Dealer provided the folder", test_image: "Licensed test image" };

export default async function ClientPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ simulated?: string; brand_error?: string; allowance_msg?: string; allowance_err?: string }> }) {
  const v2 = await isV2();
  const { id } = await params;
  const { simulated, brand_error: brandError, allowance_msg: aMsg, allowance_err: aErr } = await searchParams;
  const brand = (await clientBranding(await db(), id))!;
  const envs = await envState(await db());
  const w = await clientWorkspace(await db(), id);
  if (!w) notFound();
  const { c, galleries, deliveries, agreements, invoices, perms } = w;
  const waiting = galleries.reduce((a, g) => a + g.waiting, 0);
  const bg = c.preferences.background ?? "light_gray";
  const externalOk = perms.find((p) => p.scope === "external_ai")?.granted;
  const demo = v2 ? (await (await import("@/lib/demos")).demoRows(await db())).find((r) => r.dealershipId === c.dealership_id) : undefined;
  const allowance = v2 ? await (await import("@/lib/client-allowance")).clientAllowance(await db(), id) : null;
  const log = v2 ? await (await db()).query<{ id: number; channel: string; outcome: string | null; notes: string | null; created_at: string }>("SELECT id, channel, outcome, notes, created_at FROM contact_log WHERE dealership_id = $1 ORDER BY created_at DESC LIMIT 12", [c.dealership_id]) : [];
  return (
    <Page title={c.name} sub={[c.city, c.state].filter(Boolean).join(", ") + ` · client (${c.status})`}>
      {c.is_test && <p className="small"><Badge tone="warn">TEST CLIENT</Badge> Photos are given SIMULATED results (stamped, nothing sent anywhere). Kept out of your real figures.</p>}
      {simulated && <p className="small"><Badge tone="info">done</Badge> {simulated} simulated result{simulated === "1" ? "" : "s"} created. Review them in the gallery.</p>}
      {v2 ? <>
        <nav className="tabs" aria-label="Client sections">
          <a href="#profile">Profile</a><a href="#inventory">Inventory &amp; jobs</a><a href="#demos">Demonstrations</a><a href="#branding">Branding</a>
          <a href="#environments">Photography preferences</a><a href="#history">Communication</a><a href="#allowance">Production allowance</a><a href="#invoices">Invoices &amp; payments</a></nav>
        <div className="grid" id="profile">
          <Card title="Business and contact">
            <ul className="plain small">
              <li><b>{c.name}</b> · {[c.city, c.state].filter(Boolean).join(", ") || "location not set"}</li>
              <li>{c.website ? <a href={c.website} target="_blank" rel="noreferrer noopener">{c.website.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")}</a> : <span className="muted">no website</span>}</li>
              <li>{c.phone ?? <span className="muted">no phone</span>} · {c.email ?? <span className="muted">no email</span>}</li>
              <li>{c.decision_maker ? <>Decision-maker: {c.decision_maker}</> : <span className="muted">Decision-maker not recorded</span>}</li>
              <li>Status: {c.status}</li>
            </ul></Card>
          <Card title="Permissions" right={<Link href={`/prospects/${c.dealership_id}#perm`} className="small">Record a permission</Link>}>
            <ul className="plain small">{([["photos", "Use their photos"], ["external_ai", "Send photos to Photoroom"], ["branding", "Use their branding"], ["publishing", "Publish results"], ["ongoing", "Ongoing inventory"]] as const).map(([k, l]) => {
              const g = perms.find((q) => q.scope === k);
              return <li key={k} className="spread"><span>{l}</span>{g ? (g.granted ? <Badge tone="ok">granted</Badge> : <Badge tone="bad">refused</Badge>) : <Badge>not recorded</Badge>}</li>;
            })}</ul></Card>
        </div>
      </> : <p className="small"><Link href="/clients">← Clients</Link> · <Link href={`/prospects/${c.dealership_id}`}>Dealership profile, contacts and permissions</Link></p>}
      <Card title="Vehicle inventory and photography" id="inventory" right={v2 ? <Link className="btn primary" href={`/studio/new?client=${id}`}>Create a job</Link> : waiting ? <form action={processClientNew}><input type="hidden" name="client" value={id} /><button className="primary">{c.is_test ? "Simulate" : "Process"} {waiting} new photo{waiting === 1 ? "" : "s"} ({SIMPLE_BACKGROUNDS[bg as keyof typeof SIMPLE_BACKGROUNDS]?.name ?? ENV[bg]?.name ?? bg})</button></form> : null}>
        {w.galleries.some((g) => g.approved > 0) && <p className="small"><a className="btn" href={`/api/clients/${id}/inventory-zip`}>Download finished inventory (all vehicles)</a>
          {" "}{brand.b.style !== "none" && brand.authorized && <><a className="btn" href={`/api/clients/${id}/inventory-zip?which=branded`}>Branded only</a> <a className="btn" href={`/api/clients/${id}/inventory-zip?which=unbranded`}>Unbranded only</a></>}
          <span className="muted"> Approved, unwatermarked photos only, one folder per vehicle{brand.b.style !== "none" && brand.authorized ? "; the full download has branded and unbranded folders side by side" : ""}.</span></p>}
        {!externalOk && <p className="small"><Badge tone="warn">permission</Badge> No recorded permission to send this client&apos;s photos to Photoroom yet. Record it on the dealership profile.</p>}
        <form action="/api/studio/upload" method="post" encType="multipart/form-data" className="row">
          <input type="hidden" name="client_id" value={id} />
          <input type="hidden" name="return" value={`/clients/${id}`} />
          <input type="text" name="gallery_name" required placeholder="Vehicle, e.g. 2019 Honda Accord silver" style={{ width: 260 }} />
          <input type="file" name="files" multiple accept="image/*,.zip" />
          <select name="basis" required defaultValue="dealer_provided_folder">{BASES.map((b) => <option key={b} value={b}>{BASIS_TEXT[b] ?? b}</option>)}</select>
          <button>Import vehicle photos</button>
        </form>
        <p className="small muted">Already processed photos are never sent again. New vehicles use this client&apos;s saved background; you approve each batch before anything is sent.</p>
        {galleries.length ? (
          <table className="list"><thead><tr><th>Vehicle</th><th>Photos</th><th>Processed</th><th>Approved</th><th /></tr></thead>
            <tbody>{galleries.map((g) => (
              <tr key={g.tag}>
                <td><Link href={`/studio/${v2 ? "workspace" : "simple"}?tag=${encodeURIComponent(g.tag)}`}>{g.tag.slice(8).replace(/-/g, " ")}</Link><div className="muted small">added {new Date(g.added).toLocaleDateString()}</div></td>
                <td>{g.photos} <span className="muted small">({g.exterior} exterior)</span>{g.unconfirmed ? <div className="small"><Link href={`/studio/simple?tag=${encodeURIComponent(g.tag)}#review`}><Badge tone="warn">{g.unconfirmed} to confirm</Badge></Link></div> : null}</td>
                <td>{g.processed}{g.waiting ? <> <Badge tone="warn">{g.waiting} new</Badge></> : null}</td>
                <td>{g.approved}</td>
                <td className="row">{g.approved > 0 && <a className="btn" href={`/api/studio/gallery-zip?tag=${encodeURIComponent(g.tag)}&which=approved`}>Download approved</a>}
                  {g.approved > 0 && <form action={recordDelivery}><input type="hidden" name="client" value={id} /><input type="hidden" name="tag" value={g.tag} /><button>Mark delivered</button></form>}</td>
              </tr>))}</tbody></table>
        ) : <Empty>No vehicle photos yet. Import a vehicle&apos;s photos above.</Empty>}
        {deliveries.length > 0 && <><h3>Deliveries</h3><ul className="small plain">{deliveries.map((x) => <li key={x.id}>{new Date(x.delivered_at).toLocaleDateString()} · {x.gallery_tag.slice(8).replace(/-/g, " ")} · {x.photos} photos{x.note ? ` · ${x.note}` : ""}</li>)}</ul></>}
      </Card>
      {v2 && <div className="grid">
        <Card title="Demonstrations" id="demos" right={<Link href={`/prospects/${c.dealership_id}/demo`} className="small">Open the demonstration</Link>}>
          {demo ? <ul className="plain small">
            <li>{demo.photos} photos · {demo.approved} approved · {demo.credits} of {demo.cap} demonstration credits</li>
            <li>Processing {Math.round(demo.processingS / 60)} min · your review {demo.reviewS == null ? "—" : `${Math.round(demo.reviewS / 6) / 10} min`}</li>
            <li>{demo.approvedAt ? <>Approved to send on {new Date(demo.approvedAt).toLocaleDateString()}</> : "Not approved yet"} · outcome: {demo.outcome}</li>
            {demo.feedback && <li>Feedback: {demo.feedback}</li>}</ul>
            : <p className="small muted" style={{ margin: 0 }}>No demonstration yet. <Link href={`/studio/new?client=${id}`}>Create one</Link> once their Photoroom permission is recorded.</p>}
        </Card>
        <Card title="Communication history" id="history" right={<Link href={`/prospects/${c.dealership_id}#log`} className="small">Record a call or email</Link>}>
          {log.length ? <ul className="plain small">{log.map((l) => <li key={l.id}><b>{new Date(l.created_at).toLocaleDateString()}</b> {l.channel}{l.outcome ? ` · ${l.outcome}` : ""}{l.notes ? <span className="muted"> · {l.notes}</span> : null}</li>)}</ul>
            : <p className="small muted" style={{ margin: 0 }}>No calls or emails recorded yet.</p>}
        </Card>
      </div>}
      <div className="grid">
        <Card title="Branding" id="branding">
          {brandError && <p className="small"><Badge tone="bad">Logo not saved</Badge> {brandError}</p>}
          {!brand.authorized && <p className="small"><Badge tone="warn">permission</Badge> Record &ldquo;Use their branding&rdquo; on the <Link href={`/prospects/${c.dealership_id}`}>dealership profile</Link> before branded photos can be downloaded. Use only a logo the dealer gave you.</p>}
          <form action={`/api/clients/${id}/logo`} method="post" encType="multipart/form-data" className="row small">
            {brand.logo ? <img loading="lazy" decoding="async" src={`/api/clients/${id}/logo?v=${Date.now()}`} alt="Dealer logo" style={{ height: 40, background: "#f2f4f7", padding: 4, borderRadius: 4 }} /> : <span className="muted">No logo yet.</span>}
            <input type="file" name="logo" accept=".png,.svg,.jpg,.jpeg,image/png,image/svg+xml,image/jpeg" required />
            <button>{brand.logo ? "Replace logo" : "Upload logo"}</button>
          </form>
          <form action={saveClientBranding} className="stack" style={{ marginTop: 8 }}>
            <input type="hidden" name="client" value={id} />
            <label className="small">Style <select name="style" defaultValue={brand.b.style}>{Object.entries(STYLES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
            <div className="row small">
              <label>Placement <select name="position" defaultValue={brand.b.position}>
                <optgroup label="Studio wall"><option value="left">Left</option><option value="center">Centre</option><option value="right">Right</option></optgroup>
                <optgroup label="Corner"><option value="tl">Top left</option><option value="tr">Top right</option><option value="bl">Bottom left</option><option value="br">Bottom right</option></optgroup></select></label>
              <label>Size <input type="number" name="size" min={5} max={40} defaultValue={brand.b.size} style={{ width: 60 }} />% of width</label>
              <label>Opacity <input type="number" name="opacity" min={20} max={100} defaultValue={brand.b.opacity} style={{ width: 60 }} />%</label>
            </div>
            <div className="row small">
              <label>Main colour <input type="color" name="primary" defaultValue={brand.b.primary} /></label>
              <label>Second colour <input type="color" name="secondary" defaultValue={brand.b.secondary} /></label>
            </div>
            <label className="small">Phone <input name="phone" defaultValue={brand.b.phone ?? c.phone ?? ""} /></label>
            <label className="small">Website <input name="website" defaultValue={brand.b.website ?? (c.website ?? "").replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")} /></label>
            <label className="small">Location <input name="location" defaultValue={brand.b.location ?? [c.city, c.state].filter(Boolean).join(", ")} /></label>
            <button>Save branding</button>
          </form>
          {brand.b.style !== "none" && <div className="row" style={{ marginTop: 8, alignItems: "flex-start" }}>
            <figure style={{ margin: 0, flex: 1 }}><img loading="lazy" decoding="async" src={`/api/clients/${id}/brand-preview?kind=exterior&v=${Date.now()}`} alt="Preview: exterior" style={{ width: "100%" }} /><figcaption className="small muted">Preview: exterior</figcaption></figure>
            <figure style={{ margin: 0, flex: 1 }}><img loading="lazy" decoding="async" src={`/api/clients/${id}/brand-preview?kind=interior&v=${Date.now()}`} alt="Preview: interior" style={{ width: "100%" }} /><figcaption className="small muted">Preview: interior</figcaption></figure>
          </div>}
          <p className="small muted">Added on this PC to copies of finished photos when you download (no Photoroom credits). It applies to the whole inventory and to every future vehicle. The logo is only scaled, never redrawn. Wall and corner logos go only on empty studio background, never on the vehicle; where that isn&apos;t possible (interiors, tight framing) the logo is left off that photo and noted. The banner and frame add space around the photo instead.</p>
        </Card>
        <Card title={v2 ? "Photography preferences" : "Preferred environment"} id="environments">
          <form action={saveClientPrefs} className="stack">
            <input type="hidden" name="client" value={id} />
            <label className="small">Status <select name="status" defaultValue={c.status}>{["onboarding", "active", "paused", "ended"].map((s) => <option key={s}>{s}</option>)}</select></label>
            <label className="small">Background <select name="background" defaultValue={bg}>
              <optgroup label="Signature environments">{ENVIRONMENTS.map((e) => <option key={e.key} value={e.key} disabled={!envs.validated[e.key]}>{e.name}{envs.validated[e.key] ? "" : " (not validated yet)"}</option>)}</optgroup>
              <optgroup label="Plain colour">{Object.entries(SIMPLE_BACKGROUNDS).map(([k, b]) => <option key={k} value={k}>{b.name}</option>)}</optgroup></select></label>
            <label className="small">Interiors <select name="interiors" defaultValue={c.preferences.interiors ?? "process"}><option value="process">Replace outside scenery through the windows where safe (2 calls each)</option><option value="unchanged">Deliver unchanged</option></select></label>
            <label className="small">Turnaround <input type="text" name="turnaround" defaultValue={c.preferences.turnaround ?? ""} placeholder="only once measured" /></label>
            <label className="small">Notes <textarea name="notes" rows={2} defaultValue={c.preferences.notes ?? ""} /></label>
            <button>Save preferences</button>
          </form>
        </Card>
        <Card title="Recurring services and pricing" id="recurring">
          {agreements.length ? <ul className="small plain">{agreements.map((a) => <li key={a.id}><b>{a.plan}</b> · {usd(a.price_usd)} {a.interval === "one_time" ? "one-time" : `per ${a.interval}`}{a.starts_on ? ` · from ${a.starts_on}` : ""}</li>)}</ul> : <p className="small muted">None recorded.</p>}
          <form action={addAgreement} className="stack"><input type="hidden" name="client" value={id} />
            <input name="plan" placeholder="Plan, e.g. Monthly new arrivals" /><div className="row"><input name="price" placeholder="$ price" style={{ width: 90 }} required />
            <select name="interval" defaultValue="month"><option value="month">per month</option><option value="one_time">one-time</option><option value="year">per year</option></select><input type="date" name="starts" /></div>
            <button>Add agreement</button></form>
        </Card>
        {allowance && <Card title="Production allowance" id="allowance" right={<Badge tone={allowance.active ? "ok" : allowance.proposal ? "warn" : undefined}>{allowance.active ? "approved" : allowance.proposal ? "proposed, not approved" : "not authorized"}</Badge>}>
          {aErr ? <p className="small"><Badge tone="bad">not done</Badge> {aErr}</p> : aMsg ? <p className="small"><Badge tone="ok">done</Badge> {aMsg}</p> : null}
          <p className="small">How many paid Photoroom credits AutoStudio may use for {c.name}&apos;s full-resolution photos (1 credit per photo). Credits are part of your $100/month Photoroom plan; the monthly spending limit still applies.</p>
          {allowance.grant && <p className="small">Approved {new Date(allowance.grant.approvedAt).toLocaleDateString()}: {allowance.used} of {allowance.cap} credits used{allowance.grant.withdrawnAt ? " · withdrawn" : ` · ${allowance.left} left`}.</p>}
          {allowance.active && <form action={clientAllowanceAction}><input type="hidden" name="client" value={id} /><input type="hidden" name="op" value="withdraw" /><button>Withdraw (stop paid work now)</button></form>}
          {allowance.missing.length > 0 && <div className="small"><b>Before you can approve:</b><ul>{allowance.missing.map((m) => <li key={m}>{m}</li>)}</ul></div>}
          <form action={clientAllowanceAction} className="stack"><input type="hidden" name="client" value={id} /><input type="hidden" name="op" value="propose" />
            <div className="row"><label className="small">Credits <input name="credits" type="number" min={1} max={1000} defaultValue={allowance.proposal?.credits ?? ""} required style={{ width: 90 }} /></label>
              <input name="note" placeholder="Note, e.g. first month: about 20 vehicles × 6 angles" defaultValue={allowance.proposal?.note ?? ""} style={{ flex: 1 }} /></div>
            <button>{allowance.proposal ? "Update proposal" : "Prepare proposal"}</button></form>
          {allowance.proposal && <form action={clientAllowanceAction} className="stack" style={{ marginTop: 8 }}><input type="hidden" name="client" value={id} /><input type="hidden" name="op" value="approve" />
            <label className="small">To approve {allowance.proposal.credits} credits, type <b>APPROVE {allowance.proposal.credits}</b> <input name="typed" autoComplete="off" required /></label>
            <button disabled={allowance.missing.length > 0}>Approve allowance</button></form>}
        </Card>}
        <Card title="Invoices and payments" id="invoices">
          {invoices.length ? <ul className="small plain">{invoices.map((i) => <li key={i.id} className="spread"><span>{i.description ?? "Invoice"} · {usd(i.amount_usd)} {i.paid_at ? <Badge tone="ok">paid {new Date(i.paid_at).toLocaleDateString()}</Badge> : <Badge tone="warn">unpaid</Badge>}</span>
            {!i.paid_at && <form action={markInvoicePaid}><input type="hidden" name="id" value={i.id} /><Submit>Mark paid</Submit></form>}</li>)}</ul> : <p className="small muted">None recorded.</p>}
          <form action={addInvoice} className="stack"><input type="hidden" name="client" value={id} /><input type="hidden" name="request_id" value={randomUUID()} />
            <input name="description" placeholder="Description" /><div className="row"><input name="amount" placeholder="$ amount" style={{ width: 90 }} required />
            <select name="paid" defaultValue="no"><option value="no">Not paid yet</option><option value="yes">Already paid</option></select><input type="date" name="due" /></div>
            <Submit pendingText="Recording…">Record invoice</Submit></form>
          <p className="small muted">Recorded by hand. No payment service is connected.</p>
        </Card>
      </div>
    </Page>
  );
}
