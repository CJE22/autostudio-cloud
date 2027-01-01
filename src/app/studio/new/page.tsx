// Create job: a guided photography workflow. Dealership → vehicles → collection → branding → confirm → process → review.
// It only gathers choices and shows what will happen; every existing safeguard (permission, credit allowances,
// your confirmation of each gallery, your approval of each photo) still applies where the work is done.
import Link from "next/link";
import { db } from "@/lib/db";
import { clientWorkspace } from "@/lib/clients";
import { demoAuth } from "@/lib/demos";
import { prepareJob } from "./actions";
import { AllVehicles } from "./select-all";
import { clientAllowance } from "@/lib/client-allowance";

export const dynamic = "force-dynamic";
type SP = { client?: string; g?: string | string[]; collection?: string; branding?: string; step?: string; err?: string };
const STEPS = ["Client", "Inventory", "Style", "Branding", "Confirm", "Process", "Review, export & invoice"];
const COLLECTIONS = [
  { key: "auto", name: "Let AutoScene suggest", text: "Chooses between the two launch collections from the light in the original photos." },
  { key: "showroom", name: "Traditional Showroom", text: "Bright dealership showroom: daylight, tubes or spotlights, matched to the originals." },
  { key: "charcoal", name: "Luxury Charcoal Studio", text: "Dark premium studio with controlled light. Best for black and luxury cars." },
];

export default async function CreateJob({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const d = await db();
  const gs = ([] as string[]).concat(sp.g ?? []).filter((t) => /^gallery:[a-z0-9-]+$/.test(t));
  const step = Math.min(6, Math.max(0, Number(sp.step ?? (sp.client ? (gs.length ? (sp.collection ? (sp.branding ? 4 : 3) : 2) : 1) : 0))));
  const link = (o: Partial<SP>) => "/studio/new?" + new URLSearchParams(Object.entries({ ...sp, err: undefined, ...o }).flatMap(([k, v]) => v === undefined ? [] : ([] as string[]).concat(v as string).map((x) => [k, x] as [string, string]))).toString();
  const clients = await d.query<{ id: string; name: string; city: string | null; state: string | null; is_test: boolean; permitted: boolean | null }>(
    `SELECT c.id, x.name, x.city, x.state, x.is_test, (SELECT granted FROM permissions p WHERE p.dealership_id = c.dealership_id AND p.scope = 'external_ai' ORDER BY recorded_at DESC LIMIT 1) permitted
     FROM clients c JOIN dealerships x ON x.id = c.dealership_id WHERE c.status <> 'ended' AND NOT (c.preferences ? 'demo_record') ORDER BY x.is_test, x.name`);
  const w = sp.client && sp.client !== "own" ? await clientWorkspace(d, sp.client) : null;
  const own = sp.client === "own" ? await d.query<{ tag: string; photos: number; exterior: number }>(
    `SELECT t tag, count(*)::int photos, count(*) FILTER (WHERE p.shot_type = 'exterior')::int exterior FROM photos p, unnest(p.tags) t
     WHERE p.client_id IS NULL AND p.authorization_basis = 'own_photos' AND t LIKE 'gallery:%' GROUP BY t ORDER BY t`) : [];
  const galleries = w ? w.galleries : own;
  const chosen = galleries.filter((g) => gs.includes(g.tag));
  const exteriors = chosen.reduce((a, g) => a + g.exterior, 0);
  const permitted = sp.client === "own" ? true : !!w?.perms.find((p) => p.scope === "external_ai")?.granted;
  const da = await demoAuth(d);
  const dealerName = w?.c.name ?? (sp.client === "own" ? "Your own photos" : "");
  const col = COLLECTIONS.find((c) => c.key === sp.collection);
  const allow = w && !w.c.is_test ? await clientAllowance(d, w.c.id) : null;
  return (
    <>
      <div className="ds-head"><div><h1>Create a photography job</h1><p>For a client&apos;s inventory or your own photos. Nothing is sent to Photoroom and no credit is used until you choose the style, check a free preview and confirm.</p></div></div>
      <ol className="ds-steps">{STEPS.map((s, i) => <li key={s} className={i < step ? "done" : i === step ? "on" : ""}><b>{i < step ? "✓" : i + 1}</b>{s}</li>)}</ol>
      {sp.err && <div className="ds-note bad">{sp.err}</div>}

      {step === 0 && <section className="ds-panel" style={{ padding: 18 }}>
        <h2>1. Who is this for?</h2>
        <p className="small muted">For a dealership that is not a client yet, open it under Prospects and click <b>Create demonstration</b>.</p>
        {clients.length === 0 && <p className="small muted">No clients yet. When a dealership says yes, convert the prospect to a client (Prospects → the dealership → pipeline), then come back here.</p>}
        <div className="ds-choice">{clients.map((c) => (
          <Link key={c.id} href={link({ client: c.id, g: undefined, step: undefined })}><b>{c.name}{c.is_test ? " (test)" : ""}</b>
            <span>{[c.city, c.state].filter(Boolean).join(", ") || "Location not set"} · {c.permitted ? "Photoroom permission recorded" : "no Photoroom permission yet"}</span></Link>))}
          <Link href={link({ client: "own", g: undefined, step: undefined })}><b>My own photos</b><span>Portfolio or practice work you photographed yourself.</span></Link>
        </div></section>}

      {step === 1 && <section className="ds-panel" style={{ padding: 18 }}>
        <h2>2. Which vehicles? <span className="muted small">({dealerName})</span></h2>
        {w && <details style={{ margin: "6px 0 12px" }}><summary className="small"><b>Import more vehicles</b> (photos the dealership sent you)</summary>
          <form action="/api/studio/upload" method="post" encType="multipart/form-data" className="row" style={{ gap: 8, marginTop: 8, flexWrap: "wrap" }}>
            <input type="hidden" name="client_id" value={w.c.id} /><input type="hidden" name="return" value={`/studio/new?client=${w.c.id}`} />
            <input name="gallery_name" required placeholder="Vehicle, e.g. 2019 Honda Accord silver" style={{ width: 260 }} />
            <input type="file" name="files" multiple accept="image/*,.zip" required />
            <select name="basis" defaultValue="dealer_provided_folder"><option value="dealer_provided_folder">The dealership sent me these photos</option><option value="dealer_written_permission">Written permission to use them</option></select>
            <button>Import</button></form>
          <p className="small muted">One vehicle per import. A .zip of a vehicle&apos;s photos works too.</p></details>}
        {galleries.length === 0 ? <p className="small muted">No vehicle photos for {dealerName} yet. {w ? <Link href={`/clients/${w.c.id}#inventory`}>Import vehicle photos on the client page →</Link> : <Link href="/studio/simple">Import a gallery →</Link>}</p> : (
          <form method="get" action="/studio/new">
            <input type="hidden" name="client" value={sp.client} />
            <AllVehicles n={galleries.length} />
            <div className="ds-choice">{galleries.map((g) => (
              <label key={g.tag}><input type="checkbox" name="g" value={g.tag} defaultChecked={gs.includes(g.tag)} style={{ marginRight: 8 }} />
                <b style={{ display: "inline", textTransform: "capitalize" }}>{g.tag.slice(8).replace(/-/g, " ")}</b><span style={{ display: "block" }}>{g.exterior} exterior photos · {g.photos} in all</span></label>))}</div>
            <p className="row" style={{ marginTop: 14, gap: 8 }}><button className="primary">Continue</button> <Link className="btn" href={link({ client: undefined, g: undefined })}>Back</Link></p>
          </form>)}
      </section>}

      {step === 2 && <section className="ds-panel" style={{ padding: 18 }}>
        <h2>3. Which photography style?</h2>
        <div className="ds-choice">{COLLECTIONS.map((c) => <Link key={c.key} href={link({ collection: c.key })} className={sp.collection === c.key ? "on" : ""}><b>{c.name}</b><span>{c.text}</span></Link>)}</div>
        <p className="small muted" style={{ marginTop: 12 }}>Gray studio, white booth, outdoor lot and landscape collections are still in development and are not offered for client work. You can try them under Settings → Advanced settings → Studio testing tools.</p>
        <p><Link className="btn" href={link({ g: undefined })}>Back</Link></p>
      </section>}

      {step === 3 && <section className="ds-panel" style={{ padding: 18 }}>
        <h2>4. Branding</h2>
        <p className="small">{w ? <>Branding is set per dealership and added to <b>delivered copies only</b>, never over the vehicle. <Link href={`/clients/${w.c.id}#branding`}>{dealerName}&apos;s brand settings →</Link></> : "Your own photos are not branded."}</p>
        <div className="ds-choice">
          <Link href={link({ branding: "yes" })}><b>Use the dealership&apos;s branding</b><span>Delivered copies get the logo layer you set; unbranded copies are kept too.</span></Link>
          <Link href={link({ branding: "no" })}><b>No branding</b><span>Deliver clean photos only.</span></Link>
        </div>
        <p><Link className="btn" href={link({ collection: undefined })}>Back</Link></p>
      </section>}

      {step >= 4 && <section className="ds-panel" style={{ padding: 18 }}>
        <h2>5. Confirm</h2>
        <table className="ds-table" style={{ marginBottom: 14 }}><tbody>
          <tr><td className="muted" style={{ width: 220 }}>Dealership</td><td>{dealerName}</td></tr>
          <tr><td className="muted">Vehicles</td><td style={{ textTransform: "capitalize" }}>{chosen.map((g) => g.tag.slice(8).replace(/-/g, " ")).join(", ")}</td></tr>
          <tr><td className="muted">Style</td><td>{col?.name}</td></tr>
          <tr><td className="muted">Branding</td><td>{sp.branding === "yes" ? "Dealership branding on delivered copies" : "None"}</td></tr>
          <tr><td className="muted">Permission to use Photoroom</td><td>{permitted ? <span className="ds-pill ok">recorded</span> : <><span className="ds-pill bad">not recorded</span> <span className="small">Record it on the dealership&apos;s page first: nothing can be processed without it.</span></>}</td></tr>
          <tr><td className="muted">Estimated credits and cost</td><td>about {exteriors} credits (1 per exterior photo; photos AutoStudio finds unsuitable are left out) · about ${(exteriors * 0.1).toFixed(2)} of your $100/month Photoroom plan, no extra charge · free previews cost nothing</td></tr>
          <tr><td className="muted">Production authorization</td><td>{sp.client === "own" ? "Not needed: your own photos are previewed for free." : w?.c.is_test ? "Test client: results are simulated." : allow?.active ? <><span className="ds-pill ok">approved</span> {allow.left} credits left{allow.left < exteriors ? <b> · not enough for all these photos</b> : null}</> : <><span className="ds-pill warn">not approved yet</span> <span className="small">You can check and preview now. Full-resolution photos need the client&apos;s production allowance: <Link href={`/clients/${w?.c.id}#allowance`}>set it up</Link>.</span></>}</td></tr>
          <tr><td className="muted">Estimated processing time</td><td>about {Math.max(1, Math.round(exteriors * 1.15))} min on this PC, unattended (measured: about 65 s per photo)</td></tr>
        </tbody></table>
        <h2>6. Process</h2>
        <p className="small">Next, AutoStudio checks the photos on this PC (free) and suggests a style for each vehicle. Each vehicle then appears under <b>Jobs</b>, where you confirm the style, look at a free preview and, within an allowance you approved, make the full-resolution photos.</p>
        <form action={prepareJob} className="row" style={{ gap: 8 }}>
          <input type="hidden" name="client" value={sp.client} /><input type="hidden" name="collection" value={sp.collection} />
          {chosen.map((g) => <input key={g.tag} type="hidden" name="gallery" value={g.tag} />)}
          <button className="primary" disabled={!permitted || !chosen.length}>Check {chosen.length} vehicle{chosen.length === 1 ? "" : "s"} (free)</button>
          <Link className="btn" href={link({ branding: undefined })}>Back</Link>
        </form>
        <h2 style={{ marginTop: 18 }}>7. Review, export and invoice</h2>
        <p className="small" style={{ margin: 0 }}>Results arrive in <Link href="/studio/review">Review</Link>; nothing is approved automatically. Download approved photos per vehicle, or the whole inventory from {w ? <Link href={`/clients/${w.c.id}#inventory`}>the client&apos;s page</Link> : "the client's page"}, then record the invoice there{w ? <> (<Link href={`/clients/${w.c.id}#invoices`}>Invoices and payments</Link>)</> : null}.</p>
      </section>}
    </>
  );
}
