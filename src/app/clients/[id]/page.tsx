import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { clientWorkspace } from "@/lib/clients";
import { SIMPLE_BACKGROUNDS } from "@/lib/jobs/photo-handlers";
import { BASES } from "@/lib/photo/library";
import { addAgreement, addInvoice, markInvoicePaid, recordDelivery, saveClientPrefs } from "../../business-actions";
import { processClientNew } from "../../studio/actions";
import { Badge, Card, Empty, Page, usd } from "../../ui";

const BASIS_TEXT: Record<string, string> = { own_photos: "My own photos", dealer_written_permission: "Dealer gave written permission", dealer_provided_folder: "Dealer provided the folder", test_image: "Licensed test image" };

export default async function ClientPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ simulated?: string }> }) {
  const { id } = await params;
  const { simulated } = await searchParams;
  const w = await clientWorkspace(await db(), id);
  if (!w) notFound();
  const { c, galleries, deliveries, agreements, invoices, perms } = w;
  const waiting = galleries.reduce((a, g) => a + g.waiting, 0);
  const bg = c.preferences.background ?? "light_gray";
  const externalOk = perms.find((p) => p.scope === "external_ai")?.granted;
  return (
    <Page title={c.name} sub={[c.city, c.state].filter(Boolean).join(", ") + ` · client (${c.status})`}>
      {c.is_test && <p className="small"><Badge tone="warn">TEST CLIENT</Badge> Photos are given SIMULATED results (stamped, nothing sent anywhere). Kept out of your real figures.</p>}
      {simulated && <p className="small"><Badge tone="info">done</Badge> {simulated} simulated result{simulated === "1" ? "" : "s"} created. Review them in the gallery.</p>}
      <p className="small"><Link href="/clients">← Clients</Link> · <Link href={`/prospects/${c.dealership_id}`}>Dealership profile, contacts and permissions</Link></p>
      <Card title="Photography" right={waiting ? <form action={processClientNew}><input type="hidden" name="client" value={id} /><button className="primary">{c.is_test ? "Simulate" : "Process"} {waiting} new photo{waiting === 1 ? "" : "s"} ({SIMPLE_BACKGROUNDS[bg as keyof typeof SIMPLE_BACKGROUNDS]?.name ?? bg})</button></form> : null}>
        {w.galleries.some((g) => g.approved > 0) && <p className="small"><a className="btn" href={`/api/clients/${id}/inventory-zip`}>Download finished inventory (all vehicles)</a>
          <span className="muted"> Approved, unwatermarked photos only, one folder per vehicle{c.branding.text ? "; branded copies included in each vehicle's branded folder" : ""}.</span></p>}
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
                <td><Link href={`/studio/simple?tag=${encodeURIComponent(g.tag)}`}>{g.tag.slice(8).replace(/-/g, " ")}</Link><div className="muted small">added {new Date(g.added).toLocaleDateString()}</div></td>
                <td>{g.photos} <span className="muted small">({g.exterior} exterior)</span>{g.unconfirmed ? <div className="small"><Link href={`/studio/simple?tag=${encodeURIComponent(g.tag)}#review`}><Badge tone="warn">{g.unconfirmed} to confirm</Badge></Link></div> : null}</td>
                <td>{g.processed}{g.waiting ? <> <Badge tone="warn">{g.waiting} new</Badge></> : null}</td>
                <td>{g.approved}</td>
                <td className="row">{g.approved > 0 && <a className="btn" href={`/api/studio/gallery-zip?tag=${encodeURIComponent(g.tag)}&which=approved`}>Download approved</a>}
                  {g.approved > 0 && <form action={recordDelivery}><input type="hidden" name="client" value={id} /><input type="hidden" name="tag" value={g.tag} /><button>Mark delivered</button></form>}</td>
              </tr>))}</tbody></table>
        ) : <Empty>No vehicle photos yet. Import a vehicle&apos;s photos above.</Empty>}
        {deliveries.length > 0 && <><h3>Deliveries</h3><ul className="small plain">{deliveries.map((x) => <li key={x.id}>{new Date(x.delivered_at).toLocaleDateString()} · {x.gallery_tag.slice(8).replace(/-/g, " ")} · {x.photos} photos{x.note ? ` · ${x.note}` : ""}</li>)}</ul></>}
      </Card>
      <div className="grid">
        <Card title="Preferences">
          <form action={saveClientPrefs} className="stack">
            <input type="hidden" name="client" value={id} />
            <label className="small">Status <select name="status" defaultValue={c.status}>{["onboarding", "active", "paused", "ended"].map((s) => <option key={s}>{s}</option>)}</select></label>
            <label className="small">Background <select name="background" defaultValue={bg}>{Object.entries(SIMPLE_BACKGROUNDS).map(([k, b]) => <option key={k} value={k}>{b.name}</option>)}</select></label>
            <label className="small">Interiors <select name="interiors" defaultValue={c.preferences.interiors ?? "unchanged"}><option value="unchanged">Deliver unchanged</option><option value="process">Ask me per gallery</option></select></label>
            <label className="small">Turnaround <input type="text" name="turnaround" defaultValue={c.preferences.turnaround ?? ""} placeholder="e.g. 48 hours" /></label>
            <label className="small">Branding text (separate layer) <input type="text" name="brand_text" defaultValue={c.branding.text ?? ""} placeholder="none" /></label>
            <label className="small">Notes <textarea name="notes" rows={2} defaultValue={c.preferences.notes ?? ""} /></label>
            <button>Save preferences</button>
          </form>
        </Card>
        <Card title="Pricing agreements">
          {agreements.length ? <ul className="small plain">{agreements.map((a) => <li key={a.id}><b>{a.plan}</b> · {usd(a.price_usd)} {a.interval === "one_time" ? "one-time" : `per ${a.interval}`}{a.starts_on ? ` · from ${a.starts_on}` : ""}</li>)}</ul> : <p className="small muted">None recorded.</p>}
          <form action={addAgreement} className="stack"><input type="hidden" name="client" value={id} />
            <input name="plan" placeholder="Plan, e.g. Monthly new arrivals" /><div className="row"><input name="price" placeholder="$ price" style={{ width: 90 }} required />
            <select name="interval" defaultValue="month"><option value="month">per month</option><option value="one_time">one-time</option><option value="year">per year</option></select><input type="date" name="starts" /></div>
            <button>Add agreement</button></form>
        </Card>
        <Card title="Invoices and payments">
          {invoices.length ? <ul className="small plain">{invoices.map((i) => <li key={i.id} className="spread"><span>{i.description ?? "Invoice"} · {usd(i.amount_usd)} {i.paid_at ? <Badge tone="ok">paid {new Date(i.paid_at).toLocaleDateString()}</Badge> : <Badge tone="warn">unpaid</Badge>}</span>
            {!i.paid_at && <form action={markInvoicePaid}><input type="hidden" name="id" value={i.id} /><button>Mark paid</button></form>}</li>)}</ul> : <p className="small muted">None recorded.</p>}
          <form action={addInvoice} className="stack"><input type="hidden" name="client" value={id} />
            <input name="description" placeholder="Description" /><div className="row"><input name="amount" placeholder="$ amount" style={{ width: 90 }} required />
            <select name="paid" defaultValue="no"><option value="no">Not paid yet</option><option value="yes">Already paid</option></select><input type="date" name="due" /></div>
            <button>Record invoice</button></form>
          <p className="small muted">Recorded by hand. No payment service is connected.</p>
        </Card>
      </div>
    </Page>
  );
}
