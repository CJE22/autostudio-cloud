import Link from "next/link";
import { isV2 } from "@/lib/ui-mode";
import { db } from "@/lib/db";
import { openLicence, portfolioCandidates, portfolioItems, VEHICLE_TYPES, VIEWS } from "@/lib/portfolio";
import { SIMPLE_BACKGROUNDS } from "@/lib/jobs/photo-handlers";
import { DEFAULT_BUSINESS, DEFAULT_PRICING, getSetting } from "@/lib/sales";
import { addPortfolioGallery, addPortfolioItem, removePortfolioItem } from "../business-actions";
import { Badge, Card, Empty, Page } from "../ui";
import { PrintButton } from "./print";
import { BackgroundCollection } from "./collection";
import { ENVIRONMENTS, envState } from "@/lib/photo/environments";

const img = (p: string, w = 600) => `/api/files/${p}?w=${w}`;
const bgName = (b: string | null) => (b ? SIMPLE_BACKGROUNDS[b as keyof typeof SIMPLE_BACKGROUNDS]?.name ?? b : null);
type Item = Awaited<ReturnType<typeof portfolioItems>>[number];

export default async function Portfolio({ searchParams }: { searchParams: Promise<{ type?: string; view?: string; bg?: string; present?: string; gallery?: string; msg?: string; collection?: string }> }) {
  const f = await searchParams;
  const d = await db();
  if (f.present === "1") return <Presentation />;
  const [items, cands] = await Promise.all([portfolioItems(d, f), portfolioCandidates(d)]);
  const v2 = await isV2();
  const experimental = v2 ? Number((await d.query<{ n: number }>(`SELECT count(*)::int n FROM photo_versions v WHERE v.provider = 'environment'
    AND NOT EXISTS (SELECT 1 FROM version_reviews r WHERE r.version_id = v.id AND r.verdict = 'acceptable')`))[0]?.n ?? 0) : 0;
  if (v2 && f.collection) return (
    <Page title="Photography styles" sub="Traditional Showroom and Luxury Charcoal Studio are offered to dealerships. Every other style here is experimental and is never shown as finished work.">
      <BackgroundCollection gallery={f.gallery} msg={f.msg} />
    </Page>);
  const ready = cands.filter((c) => c.publishable);
  const galleries = [...new Set(ready.map((c) => c.gallery).filter((g): g is string => !!g))];
  return (
    <Page title="Portfolio" sub={v2 ? "Sample work to show dealerships: only photographs you approved, with the photographer credited where the licence requires it." : "Genuine before-and-after examples to show dealerships. Only approved, unwatermarked results with publishing rights."}>
      <div className="row" style={{ marginBottom: 12 }}>
        <Link className="btn primary" href="/portfolio?present=1" target="_blank">Open presentation for a dealer</Link>
        {items.length > 0 && <a className="btn" href={`/api/portfolio-zip?${new URLSearchParams(Object.entries(f).filter(([, v]) => v) as [string, string][])}`}>Download examples (ZIP)</a>}
        <span className="small muted">{items.length} example{items.length === 1 ? "" : "s"} in the portfolio</span>
      </div>
      {v2 && <div className="ds-kpis three" style={{ marginBottom: 16 }}>
        <div className="ds-kpi"><div className="ds-kpi-label"><span className="badge ok">Approved sample work</span></div><div className="ds-kpi-value">{items.length}</div><div className="ds-kpi-note">approved, unwatermarked, with publishing rights: shown to dealers</div></div>
        <div className="ds-kpi"><div className="ds-kpi-label"><span className="badge warn">Experimental</span></div><div className="ds-kpi-value">{experimental}</div><div className="ds-kpi-note">environment and test results not approved for customers</div></div>
        <div className="ds-kpi"><div className="ds-kpi-label"><span className="badge">Conceptual references</span></div><div className="ds-kpi-value">—</div><div className="ds-kpi-note">design references are never presented as AutoStudio results</div></div>
      </div>}
      {!v2 && <BackgroundCollection gallery={f.gallery} msg={f.msg} />}
      <Card>
        <form className="filters" method="get">
          <select name="type" defaultValue={f.type ?? ""}><option value="">All vehicle types</option>{VEHICLE_TYPES.map((t) => <option key={t} value={t}>{t === "suv" ? "SUV" : t[0].toUpperCase() + t.slice(1)}</option>)}</select>
          <select name="view" defaultValue={f.view ?? ""}><option value="">Exterior and interior</option>{VIEWS.map((v) => <option key={v} value={v}>{v[0].toUpperCase() + v.slice(1)}</option>)}</select>
          <select name="bg" defaultValue={f.bg ?? ""}><option value="">All backgrounds</option>{Object.entries(SIMPLE_BACKGROUNDS).map(([k, b]) => <option key={k} value={k}>{b.name}</option>)}</select>
          <button>Show</button>
        </form>
        {items.length ? (
          <div className="pgrid">{items.map((i) => (
            <figure key={i.id} className="pitem">
              <div className="pair"><img src={img(i.before)} alt="Before" loading="lazy" /><img src={img(i.after)} alt="After" loading="lazy" /></div>
              <figcaption className="small"><b>{i.caption ?? i.gallery_tag?.slice(8).replace(/-/g, " ") ?? "Example"}</b> {i.vehicle_type && <Badge>{i.vehicle_type}</Badge>} {i.view && <Badge>{i.view}</Badge>} {i.background && <Badge>{bgName(i.background)}</Badge>}
                {i.attribution && <div className="muted">{i.attribution}</div>}
                <form action={removePortfolioItem}><input type="hidden" name="id" value={i.id} /><button className="link">Remove from portfolio</button></form></figcaption>
            </figure>))}</div>
        ) : <Empty>No examples yet. Approve finished paid (unwatermarked) results in <Link href="/studio/simple">Studio</Link>; they appear below to add here.</Empty>}
      </Card>
      {galleries.length > 0 && <Card title="Add a complete vehicle">
        {galleries.map((g) => (
          <form key={g} action={addPortfolioGallery} className="row small" style={{ marginBottom: 6 }}><input type="hidden" name="gallery" value={g} />
            <span style={{ minWidth: 260 }}>{g.slice(8).replace(/-/g, " ")} <span className="muted">({ready.filter((c) => c.gallery === g).length} approved results)</span></span>
            <select name="vehicle_type" defaultValue="other">{VEHICLE_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}</select><button>Add all</button></form>))}
      </Card>}
      <Card title={`Approved results you can add (${ready.length})`}>
        {cands.length ? (
          <div className="pgrid">{cands.slice(0, 36).map((c) => (
            <figure key={c.version_id} className="pitem">
              <div className="pair"><img src={img(c.before, 400)} alt="Before" loading="lazy" /><img src={img(c.after, 400)} alt="After" loading="lazy" /></div>
              <figcaption className="small">{c.gallery?.slice(8) ?? c.name}{c.client ? ` · ${c.client}` : ""}
                <div className="muted">{c.why}</div>
                {c.publishable ? (
                  <form action={addPortfolioItem} className="row"><input type="hidden" name="version" value={c.version_id} />
                    <select name="vehicle_type" defaultValue="other">{VEHICLE_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}</select>
                    <select name="view" defaultValue={c.shot_type === "exterior" ? "exterior" : "interior"}>{VIEWS.map((v) => <option key={v} value={v}>{v}</option>)}</select>
                    <input name="caption" placeholder="Caption" style={{ width: 140 }} /><button className="primary">Add</button></form>
                ) : <Badge tone="warn">no publishing rights</Badge>}
              </figcaption>
            </figure>))}</div>
        ) : <Empty>No approved, unwatermarked results yet. Sandbox (watermarked) tests are never offered here.</Empty>}
      </Card>
    </Page>
  );
}

/** Clean view for showing a dealership: no app controls, whole photos (never cropped), your contact and price. */
async function Presentation() {
  const d = await db();
  const [items, biz, price] = await Promise.all([portfolioItems(d), getSetting(d, "business", DEFAULT_BUSINESS), getSetting(d, "pricing", DEFAULT_PRICING)]);
  const exteriors = items.filter((i) => i.view === "exterior");
  // the strongest pairs first: one per vehicle
  const seen = new Set<string>(); const hero: Item[] = [];
  for (const i of exteriors) { const k = i.gallery_tag ?? i.photo_id; if (!seen.has(k)) { seen.add(k); hero.push(i); } }
  const byGallery = new Map<string, Item[]>();
  for (const i of items) if (i.gallery_tag) byGallery.set(i.gallery_tag, [...(byGallery.get(i.gallery_tag) ?? []), i]);
  const galleries = [...byGallery].filter(([, xs]) => new Set(xs.map((x) => x.photo_id)).size >= 4);
  const byPhoto = new Map<string, Item[]>();
  for (const i of exteriors) byPhoto.set(i.photo_id, [...(byPhoto.get(i.photo_id) ?? []), i]);
  const options = [...byPhoto.values()].find((xs) => new Set(xs.map((x) => x.background)).size >= 3);
  const credits = [...new Set(items.map((i) => i.attribution).filter((a): a is string => !!a))];
  // environments: one approved, unwatermarked vehicle shown in every environment you validated
  const es = await envState(d);
  const valid = ENVIRONMENTS.filter((e) => es.validated[e.key]);
  let envShow: { original: string; items: { background: string; path: string; name: string }[] } | null = null;
  if (valid.length) {
    const rows = await d.query<{ photo_id: string; original_path: string; background: string; path: string; attribution: string | null }>(
      `SELECT DISTINCT ON (v.photo_id, v.params->>'background') v.photo_id, p.original_path, v.params->>'background' background, v.path, p.attribution
       FROM photo_versions v JOIN photos p ON p.id = v.photo_id WHERE v.provider = 'environment' AND NOT v.sandbox AND v.params->>'background' = ANY($1)
         AND (p.authorization_basis = 'own_photos' OR (p.authorization_basis = 'test_image' AND p.attribution ~* '(CC BY|CC0|public domain)' AND p.attribution !~* '(\\mNC\\M|\\mND\\M)'))
         AND EXISTS (SELECT 1 FROM version_reviews r WHERE r.version_id = v.id AND r.verdict = 'acceptable')
       ORDER BY v.photo_id, v.params->>'background', v.created_at DESC`, [valid.map((e) => e.key)]);
    const byP = new Map<string, typeof rows>(); for (const r of rows) byP.set(r.photo_id, [...(byP.get(r.photo_id) ?? []), r]);
    const best = [...byP.values()].sort((a, b) => b.length - a.length)[0];
    if (best && best.length >= 2) { envShow = { original: best[0].original_path, items: best.map((r) => ({ background: r.background, path: r.path, name: ENVIRONMENTS.find((e) => e.key === r.background)!.name })) };
      for (const r of best) if (r.attribution) credits.push(r.attribution); }
  }
  const one = (i: Item) => { const g = new Map(items.filter((x) => x.photo_id === i.photo_id).map((x) => [x.background, x])); return [...g.values()][0] ?? i; };
  return (
    <div className="present">
      <header className="present-head">
        <h1>{biz.business_name || "Dealership photography"}</h1>
        <p>Studio-quality backgrounds for your inventory photos. Only the background changes: your actual vehicle, with its real paint, wheels and condition, stays exactly as photographed.</p>
      </header>
      {!items.length ? <p className="muted">No examples have been approved for the portfolio yet.</p> : (<>
        <section><h2>Before and after</h2>
          <div className="present-grid">{hero.slice(0, 6).map((i) => (
            <figure key={i.id} className="present-pair"><div><img loading="lazy" decoding="async" src={img(i.before, 1200)} alt="Before" /><span>Before</span></div><div><img loading="lazy" decoding="async" src={img(one(i).after, 1200)} alt="After" /><span>After</span></div></figure>))}</div>
        </section>
        {envShow && <section><h2>Choose your environment</h2>
          <div className="present-options">
            <figure><img loading="lazy" decoding="async" src={img(envShow.original, 900)} alt="Original" /><figcaption>The original photograph</figcaption></figure>
            {envShow.items.map((r) => <figure key={r.background}><img loading="lazy" decoding="async" src={img(r.path, 900)} alt={r.name} /><figcaption>{r.name}</figcaption></figure>)}</div>
          <p className="small muted">The same real vehicle in each environment. Only the background changes; the vehicle and its shadow come from the original photo.</p>
        </section>}
        {options && <section><h2>Choose your background</h2>
          <div className="present-options">{[...new Map(options.map((o) => [o.background, o])).values()].map((o) => (
            <figure key={o.id}><img loading="lazy" decoding="async" src={img(o.after, 900)} alt={bgName(o.background) ?? ""} /><figcaption>{bgName(o.background)}</figcaption></figure>))}</div>
        </section>}
        {hero[0] && <section><h2>Your branding, if you want it</h2>
          <p className="small muted">Examples with a fictional dealership&apos;s logo. Your own logo is used exactly as you supply it, added after editing, and never placed over the vehicle. You always get the unbranded photos too.</p>
          <div className="present-options">{(["wall", "corner", "banner", "frame"] as const).map((st) => (
            <figure key={st}><img loading="lazy" decoding="async" src={`/api/portfolio/brand-example?item=${one(hero[0]).id}&style=${st}`} alt={`Example: ${st}`} /><figcaption>Example: {({ wall: "logo on the studio wall", corner: "corner logo", banner: "bottom banner", frame: "branded frame" })[st]}</figcaption></figure>))}</div>
        </section>}
        {galleries.slice(0, 3).map(([tag, xs]) => { const uniq = [...new Map(xs.map((x) => [x.photo_id, x])).values()]; return (
          <section key={tag}><h2>Complete vehicle: {tag.slice(8).replace(/-/g, " ")}</h2>
            <div className="present-gallery">{uniq.map((x) => <img loading="lazy" decoding="async" key={x.id} src={img(x.after, 700)} alt={x.view ?? ""} />)}</div>
            <p className="small muted">{uniq.filter((x) => x.view === "exterior").length} exterior views on a consistent studio background; interiors delivered as photographed.</p>
          </section>); })}
        <section><h2>How it works</h2>
          <ol className="present-steps">
            <li><b>Send your photos.</b> The photos you already take on the lot, or we work from your existing listing photos with your permission.</li>
            <li><b>We replace only the background.</b> Exteriors go on a consistent studio background with a natural shadow. For interiors, only the scenery seen through the windows is replaced. Paint, wheels, scratches, dents, upholstery and screens stay exactly as photographed.</li>
            <li><b>A person checks every photo.</b> Anything that can&apos;t be edited safely is left as it was and flagged, never guessed.</li>
            <li><b>Download your finished inventory.</b> One folder per vehicle, ready for your website and listing sites. New arrivals can be done every month.</li>
          </ol>
        </section>
        <section className="present-offer"><h2>Simple pricing</h2>
          <p><b>${price.price_per_vehicle} per vehicle</b>, up to {price.photos_included} photos. Introductory offer: your first {price.intro_vehicles} vehicles for ${price.intro_price}. New arrivals every month: ${price.monthly_price}/month for up to {price.monthly_vehicle_allowance} vehicles.{biz.turnaround ? ` Turnaround ${biz.turnaround}.` : ""} Every photo is checked by a person before delivery.</p>
          {(biz.your_name || biz.your_phone || biz.your_email) && <p>{[biz.your_name, biz.your_phone, biz.your_email].filter(Boolean).join(" · ")}</p>}
        </section>
        {credits.length > 0 && <footer className="small muted">Example photos: {[...new Set(credits.map((c) => c.replace(/\s+/g, " ")))].join("; ")}. Edited versions of {[...new Set(credits.map(openLicence).filter(Boolean))].join(" / ")} photos are shared under the same licence.</footer>}
      </>)}
      <p className="noprint small"><Link href="/portfolio">← Back to managing the portfolio</Link> · <PrintButton /></p>
    </div>);
}
