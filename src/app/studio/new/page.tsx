// Create: the simple photography workspace. Photos → Background → Branding → Process → Review.
// Pictures instead of descriptions. Behind the scenes AutoStudio handles the Photoroom description, reference
// guidance, matching to each photo, vehicle preservation and quality checks. Every safeguard still applies:
// Photoroom permission, credit allowances, free previews first, and your approval of every photo before delivery.
import Link from "next/link";
import { db } from "@/lib/db";
import { clientWorkspace } from "@/lib/clients";
import { clientAllowance } from "@/lib/client-allowance";
import { prepareJob } from "./actions";
import { AllVehicles } from "./select-all";

export const dynamic = "force-dynamic";
type SP = { client?: string; g?: string | string[]; collection?: string; branding?: string; err?: string };
const STEPS = ["Photos", "Background", "Branding", "Process", "Review"];
const BACKGROUNDS = [
  { key: "showroom", name: "Traditional Showroom" },
  { key: "charcoal", name: "Luxury Charcoal Studio" },
  { key: "auto", name: "Best match for each car" },
];
const img = (p: string, w: number) => `/api/files/${p}?w=${w}`;
const title = (tag: string) => tag.slice(8).replace(/-/g, " ");

export default async function CreateJob({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const d = await db();
  const gs = ([] as string[]).concat(sp.g ?? []).filter((t) => /^gallery:[a-z0-9-]+$/.test(t));
  const own = sp.client === "own";
  const step = !sp.client || !gs.length ? 0 : !sp.collection ? 1 : !sp.branding && !own ? 2 : 3;
  const link = (o: Partial<SP>) => "/studio/new?" + new URLSearchParams(Object.entries({ ...sp, err: undefined, ...o }).flatMap(([k, v]) => v === undefined ? [] : ([] as string[]).concat(v as string).map((x) => [k, x] as [string, string]))).toString();

  const clients = await d.query<{ id: string; name: string; is_test: boolean }>(
    `SELECT c.id, x.name, x.is_test FROM clients c JOIN dealerships x ON x.id = c.dealership_id WHERE c.status <> 'ended' AND NOT (c.preferences ? 'demo_record') ORDER BY x.is_test, x.name`);
  const w = sp.client && !own ? await clientWorkspace(d, sp.client) : null;
  const galleries = sp.client ? await d.query<{ tag: string; photos: number; exterior: number; cover: string }>(
    `SELECT t tag, count(*)::int photos, count(*) FILTER (WHERE p.shot_type = 'exterior')::int exterior,
       (array_agg(p.original_path ORDER BY (p.shot_type = 'exterior') DESC NULLS LAST, p.original_name))[1] cover
     FROM photos p, unnest(p.tags) t WHERE t LIKE 'gallery:%' AND ${own ? "p.client_id IS NULL AND p.authorization_basis IN ('own_photos', 'test_image')" : "p.client_id = $1"}
     GROUP BY t ORDER BY max(p.created_at) DESC LIMIT 120`, own ? [] : [sp.client]) : [];
  const chosen = galleries.filter((g) => gs.includes(g.tag));
  const exteriors = chosen.reduce((a, g) => a + g.exterior, 0);
  // a real, approved result of each background (never a test or concept image)
  const previews = new Map((await d.query<{ collection: string; path: string }>(
    `SELECT DISTINCT ON (v.params->>'collection') v.params->>'collection' collection, v.path FROM photo_versions v
     JOIN LATERAL (SELECT verdict FROM version_reviews r WHERE r.version_id = v.id ORDER BY created_at DESC LIMIT 1) r ON true
     WHERE v.provider = 'autoscene' AND NOT v.sandbox AND r.verdict = 'acceptable' AND v.params->>'collection' IN ('showroom', 'charcoal')
     ORDER BY v.params->>'collection', v.created_at DESC`)).map((r) => [r.collection, r.path]));
  // no approved result yet: the latest full-resolution (paid, unwatermarked) result, shown here only, never to customers
  for (const c of ["showroom", "charcoal"]) if (!previews.has(c)) {
    const r = (await d.query<{ path: string }>("SELECT path FROM photo_versions WHERE provider = 'autoscene' AND NOT sandbox AND params->>'collection' = $1 ORDER BY created_at DESC LIMIT 1", [c]))[0];
    if (r) previews.set(c, r.path);
  }
  const permitted = own || !!w?.perms.find((p) => p.scope === "external_ai")?.granted;
  const allow = w && !w.c.is_test ? await clientAllowance(d, w.c.id) : null;
  const who = own ? "My photos" : w?.c.name ?? "";
  const tile = { borderRadius: 12, overflow: "hidden", border: "1px solid var(--ds-line, #e3e4e6)", background: "var(--ds-card, #fff)", display: "grid", textDecoration: "none", color: "inherit" } as const;

  return (<>
    <div className="ds-head"><div><h1>Create</h1></div>{sp.client && <Link className="btn" href="/studio/new">Start over</Link>}</div>
    <ol className="ds-steps">{STEPS.map((s, i) => <li key={s} className={i < step ? "done" : i === step ? "on" : ""}><b>{i < step ? "✓" : i + 1}</b>{s}</li>)}</ol>
    {sp.err && <div className="ds-note bad">{sp.err}</div>}

    {step === 0 && !sp.client && <section style={{ display: "grid", gap: 12 }}>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: 12 }}>
        {clients.map((c) => <Link key={c.id} href={link({ client: c.id, g: undefined })} className="ds-panel" style={{ padding: 18, textDecoration: "none" }}><b>{c.name}</b>{c.is_test && <span className="small muted"> · test</span>}</Link>)}
        <Link href={link({ client: "own", g: undefined })} className="ds-panel" style={{ padding: 18, textDecoration: "none" }}><b>My photos</b></Link>
      </div>
      {!clients.length && <p className="small muted">A dealership appears here once it is a client. For a prospect, use Create demonstration on its page.</p>}
    </section>}

    {step === 0 && sp.client && <section style={{ display: "grid", gap: 12 }}>
      <div className="row" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
        <h2 style={{ margin: 0 }}>{who}</h2>
        {galleries.length > 1 && <AllVehicles n={galleries.length} />}
      </div>
      <form method="get" action="/studio/new" style={{ display: "grid", gap: 14 }}>
        <input type="hidden" name="client" value={sp.client} />
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))", gap: 12 }}>
          {galleries.map((g) => (
            <label key={g.tag} style={{ ...tile, cursor: "pointer", position: "relative" }}>
              <img loading="lazy" decoding="async" src={img(g.cover, 480)} alt="" style={{ width: "100%", aspectRatio: "4 / 3", objectFit: "cover", display: "block" }} />
              <input type="checkbox" name="g" value={g.tag} defaultChecked={gs.includes(g.tag)} aria-label={`Select ${title(g.tag)}`} style={{ position: "absolute", top: 10, left: 10, width: 22, height: 22 }} />
              <span style={{ padding: "8px 12px", textTransform: "capitalize" }}><b>{title(g.tag)}</b> <span className="small muted">· {g.exterior} photo{g.exterior === 1 ? "" : "s"}</span></span>
            </label>))}
          <details className="ds-add" style={{ ...tile, placeItems: "center", minHeight: 180, padding: 16 }}>
            <summary style={{ cursor: "pointer", textAlign: "center", listStyle: "none" }}><div style={{ fontSize: 40, lineHeight: 1 }} aria-hidden="true">+</div><b>Add photos</b></summary>
            <div style={{ display: "grid", gap: 8, marginTop: 10 }}>
              <input name="gallery_name" form="add-photos" required placeholder="Vehicle, e.g. 2019 Honda Accord silver" />
              <input type="file" name="files" form="add-photos" multiple accept="image/*,.zip" required />
              {!own && <select name="basis" form="add-photos" defaultValue="dealer_provided_folder"><option value="dealer_provided_folder">Sent by the dealership</option><option value="dealer_written_permission">Written permission</option></select>}
              <button form="add-photos">Add</button>
            </div>
          </details>
        </div>
        <div className="row" style={{ gap: 8 }}><button className="primary" disabled={!galleries.length}>Next</button></div>
      </form>
      <form id="add-photos" action="/api/studio/upload" method="post" encType="multipart/form-data" hidden>
        {own ? <input type="hidden" name="basis" value="own_photos" /> : <input type="hidden" name="client_id" value={sp.client} />}
        <input type="hidden" name="return" value={`/studio/new?client=${sp.client}`} />
      </form>
    </section>}

    {step === 1 && <section style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(320px, 1fr))", gap: 16 }}>
      {BACKGROUNDS.map((b) => {
        const pv = b.key === "auto" ? null : previews.get(b.key);
        const pair = b.key === "auto" ? [previews.get("showroom"), previews.get("charcoal")] : null;
        return <Link key={b.key} href={link({ collection: b.key })} style={tile}>
          {pv ? <img loading="lazy" decoding="async" src={img(pv, 900)} alt={b.name} style={{ width: "100%", aspectRatio: "3 / 2", objectFit: "cover", display: "block" }} />
            : pair && pair[0] && pair[1] ? <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", aspectRatio: "3 / 2" }}>{pair.map((p, i) => <img key={i} loading="lazy" src={img(p!, 500)} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />)}</div>
            : <div style={{ aspectRatio: "3 / 2", background: b.key === "charcoal" ? "linear-gradient(#2b2d31, #4a4d52)" : "linear-gradient(#f4f5f6, #d7dade)" }} />}
          <span style={{ padding: "12px 14px", fontSize: 17 }}><b>{b.name}</b></span>
        </Link>;
      })}
    </section>}

    {step === 2 && <section style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))", gap: 16 }}>
      {[["no", "Clean"], ["yes", `${who} branding`]].map(([k, label]) => (
        <Link key={k} href={link({ branding: k })} style={{ ...tile, padding: 0 }}>
          <div style={{ aspectRatio: "3 / 2", position: "relative", background: "linear-gradient(#e9ebee, #cfd3d8)" }}>
            {previews.get(sp.collection === "charcoal" ? "charcoal" : "showroom") && <img src={img(previews.get(sp.collection === "charcoal" ? "charcoal" : "showroom")!, 700)} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />}
            {k === "yes" && <span style={{ position: "absolute", right: 12, bottom: 12, background: "rgba(255,255,255,.9)", color: "#111", borderRadius: 6, padding: "6px 10px", fontWeight: 700, fontSize: 13 }}>{who}</span>}
          </div>
          <span style={{ padding: "12px 14px", fontSize: 17 }}><b>{label}</b></span>
        </Link>))}
    </section>}

    {step === 3 && <section className="ds-panel" style={{ padding: 18, display: "grid", gap: 14 }}>
      <div style={{ display: "flex", gap: 8, overflowX: "auto" }}>
        {chosen.map((g) => <img key={g.tag} src={img(g.cover, 240)} alt={title(g.tag)} title={title(g.tag)} style={{ width: 120, height: 90, objectFit: "cover", borderRadius: 8, flex: "none" }} />)}
      </div>
      <p style={{ margin: 0, fontSize: 17 }}><b>{chosen.length} vehicle{chosen.length === 1 ? "" : "s"}</b> · {exteriors} photos · {BACKGROUNDS.find((b) => b.key === sp.collection)?.name}{!own ? ` · ${sp.branding === "yes" ? "branded" : "clean"}` : ""}</p>
      <p className="small muted" style={{ margin: 0 }}>Free preview first, about {Math.max(1, Math.round(exteriors * 0.6))} min. Full resolution later: about {exteriors} credits (≈ ${(exteriors * 0.1).toFixed(2)} of your plan).</p>
      {!permitted && <div className="ds-note bad">Photoroom permission for {who} is not recorded. <Link href={`/prospects/${w?.c.dealership_id}#permissions`}>Record it</Link></div>}
      {w && !w.c.is_test && !allow?.active && <div className="ds-note">Full-resolution photos for {who} need an approved allowance. <Link href={`/clients/${w.c.id}#allowance`}>Set it up</Link> (the free preview works now).</div>}
      <form action={prepareJob} className="row" style={{ gap: 8 }}>
        <input type="hidden" name="client" value={sp.client} /><input type="hidden" name="collection" value={sp.collection} />
        {chosen.map((g) => <input key={g.tag} type="hidden" name="gallery" value={g.tag} />)}
        <button className="primary" style={{ fontSize: 16, padding: "12px 22px" }} disabled={!permitted || !chosen.length}>Process {exteriors} photos</button>
        <Link className="btn" href={link({ branding: undefined, collection: own ? undefined : sp.collection })}>Back</Link>
      </form>
      <p className="small muted" style={{ margin: 0 }}>Then: <Link href="/studio">Jobs</Link> shows progress; <Link href="/studio/review">Review</Link> is where you approve and download.</p>
    </section>}
  </>);
}
