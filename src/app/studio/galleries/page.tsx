import Link from "next/link";
import { db } from "@/lib/db";
import { checkGallery, galleries, galleryItems } from "@/lib/photo/gallery";
import { Badge, Card, Empty, Page } from "../../ui";
import { harmonizeGallery } from "../actions";

export const dynamic = "force-dynamic";

const STUDIOS = ["soft-gray-booth", "bright-white-studio", "charcoal-studio", "warm-concrete-loft"];

/** Complete vehicle sets: every angle of one vehicle side by side in one studio, with the consistency check. */
export default async function Galleries({ searchParams }: { searchParams: Promise<{ studio?: string; v?: string }> }) {
  const sp = await searchParams;
  const studio = STUDIOS.includes(sp.studio ?? "") ? sp.studio! : "soft-gray-booth";
  const version = sp.v ? Number(sp.v) : null;
  const d = await db();
  const tags = await galleries(d);
  return (
    <Page title="Complete vehicle sets" sub="Every angle of the same vehicle in one studio. A professional gallery keeps the floor, horizon, camera-height impression, size and shadow the same across angles.">
      <p className="small">Studio: {STUDIOS.map((s) => <Link key={s} href={`?studio=${s}${version ? `&v=${version}` : ""}`} style={{ marginRight: 10, fontWeight: s === studio ? 700 : 400 }}>{s}</Link>)}
        {" · "}Version: <Link href={`?studio=${studio}`}>newest</Link>{[5, 6].map((v) => <Link key={v} href={`?studio=${studio}&v=${v}`} style={{ marginLeft: 8 }}>v{v}</Link>)}</p>
      {!tags.length && <Empty>No complete sets in the library yet.</Empty>}
      {await Promise.all(tags.map(async (t) => {
        const items = await galleryItems(d, t, studio, version);
        const checks = checkGallery(items);
        return (
          <Card key={t} title={`${t.replace("gallery:", "")} · ${items.length} angle(s)`}>
            <form action={harmonizeGallery} className="small" style={{ marginBottom: 6 }}><input type="hidden" name="tag" value={t} /><input type="hidden" name="studio" value={studio} />
              <button title="Local, $0: same studio horizon height for every angle (75% toward the set's median; part of each camera's own height is kept)">Harmonize this set in {studio} ($0)</button></form>
            <ul className="small">{checks.map((c) => <li key={c.code}><Badge tone={c.severity === "warning" ? "warn" : "ok"}>{c.severity}</Badge> {c.text}</li>)}</ul>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", gap: 8 }}>
              {items.map((i) => (
                <div key={i.photoId} className="small">
                  {i.path ? <a href={`/api/files/${i.path}`}><img src={`/api/files/${i.path}?w=520`} alt={i.angle} style={{ width: "100%" }} /></a>
                    : <div className="muted" style={{ aspectRatio: "4/3", display: "grid", placeItems: "center", background: "#eee" }}>not rendered yet</div>}
                  <div><Link href={`/studio/photos/${i.photoId}`}>{i.angle}</Link>{i.sandbox && " · sandbox"}{i.shadowStyle && ` · ${i.shadowStyle}`}</div>
                  {i.m && <div className="muted">width {Math.round(i.m.width * 100)}% · height {Math.round(i.m.height * 100)}% · floor at {Math.round(i.m.ground * 100)}% · horizon {Math.round(i.m.horizon * 100)}%</div>}
                </div>))}
            </div>
          </Card>);
      }))}
    </Page>);
}
