import Link from "next/link";
import { db } from "@/lib/db";
import { portfolioCandidates, portfolioItems, VEHICLE_TYPES, VIEWS } from "@/lib/portfolio";
import { SIMPLE_BACKGROUNDS } from "@/lib/jobs/photo-handlers";
import { addPortfolioItem, removePortfolioItem } from "../business-actions";
import { Badge, Card, Empty, Page } from "../ui";

const img = (p: string, w = 600) => `/api/files/${p}?w=${w}`;

export default async function Portfolio({ searchParams }: { searchParams: Promise<{ type?: string; view?: string; bg?: string }> }) {
  const f = await searchParams;
  const d = await db();
  const [items, cands] = await Promise.all([portfolioItems(d, f), portfolioCandidates(d)]);
  const ready = cands.filter((c) => c.publishable);
  return (
    <Page title="Portfolio" sub="Genuine before-and-after examples to show dealerships. Only approved, unwatermarked results.">
      <Card>
        <form className="filters" method="get">
          <select name="type" defaultValue={f.type ?? ""}><option value="">All vehicle types</option>{VEHICLE_TYPES.map((t) => <option key={t} value={t}>{t.toUpperCase() === "SUV" ? "SUV" : t[0].toUpperCase() + t.slice(1)}</option>)}</select>
          <select name="view" defaultValue={f.view ?? ""}><option value="">Exterior and interior</option>{VIEWS.map((v) => <option key={v} value={v}>{v[0].toUpperCase() + v.slice(1)}</option>)}</select>
          <select name="bg" defaultValue={f.bg ?? ""}><option value="">All backgrounds</option>{Object.entries(SIMPLE_BACKGROUNDS).map(([k, b]) => <option key={k} value={k}>{b.name}</option>)}</select>
          <button>Show</button>
          {items.length > 0 && <a className="btn" href={`/api/portfolio-zip?${new URLSearchParams(Object.entries(f).filter(([, v]) => v) as [string, string][])}`}>Download these examples (ZIP)</a>}
        </form>
        {items.length ? (
          <div className="pgrid">{items.map((i) => (
            <figure key={i.id} className="pitem">
              <div className="pair"><img src={img(i.before)} alt="Before" loading="lazy" /><img src={img(i.after)} alt="After" loading="lazy" /></div>
              <figcaption className="small"><b>{i.caption ?? "Example"}</b> {i.vehicle_type && <Badge>{i.vehicle_type}</Badge>} {i.view && <Badge>{i.view}</Badge>} {i.background && <Badge>{SIMPLE_BACKGROUNDS[i.background as keyof typeof SIMPLE_BACKGROUNDS]?.name ?? i.background}</Badge>}
                {i.attribution && <div className="muted">{i.attribution}</div>}
                <form action={removePortfolioItem}><input type="hidden" name="id" value={i.id} /><button className="link">Remove from portfolio</button></form></figcaption>
            </figure>))}</div>
        ) : <Empty>No examples yet. Approve finished (non-test) results in <Link href="/studio/simple">Studio</Link>; they appear below to add here.</Empty>}
      </Card>
      <Card title={`Approved results you can add (${ready.length})`}>
        {cands.length ? (
          <div className="pgrid">{cands.slice(0, 24).map((c) => (
            <figure key={c.version_id} className="pitem">
              <div className="pair"><img src={img(c.before, 400)} alt="Before" loading="lazy" /><img src={img(c.after, 400)} alt="After" loading="lazy" /></div>
              <figcaption className="small">{c.gallery?.slice(8) ?? c.name}{c.client ? ` · ${c.client}` : ""}
                <div className="muted">{c.why}</div>
                {c.publishable ? (
                  <form action={addPortfolioItem} className="row"><input type="hidden" name="version" value={c.version_id} />
                    <select name="vehicle_type" defaultValue="other">{VEHICLE_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}</select>
                    <select name="view" defaultValue={c.shot_type === "exterior" ? "exterior" : "interior"}>{VIEWS.map((v) => <option key={v} value={v}>{v}</option>)}</select>
                    <input name="caption" placeholder="Caption" style={{ width: 140 }} /><button className="primary">Add</button></form>
                ) : <Badge tone="warn">needs permission</Badge>}
              </figcaption>
            </figure>))}</div>
        ) : <Empty>No approved, unwatermarked results yet. Sandbox (watermarked) tests are never offered here.</Empty>}
      </Card>
    </Page>
  );
}
