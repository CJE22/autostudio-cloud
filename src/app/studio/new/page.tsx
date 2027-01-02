// Create: the simple photography workspace. Photos → Background → Branding → Process → Review.
// Pictures instead of descriptions. Behind the scenes AutoStudio handles the Photoroom description, reference
// guidance, matching to each photo, vehicle preservation and quality checks. Every safeguard still applies:
// Photoroom permission, credit allowances, free previews first, and your approval of every photo before delivery.
import Link from "next/link";
import { db } from "@/lib/db";
import { clientWorkspace } from "@/lib/clients";
import { prepareJob } from "./actions";
import { AllVehicles } from "./select-all";
import { recommendPreview, type Surroundings } from "@/lib/photo/autoscene";

export const dynamic = "force-dynamic";
type SP = { client?: string; g?: string | string[]; collection?: string; branding?: string; err?: string };
const STEPS = ["Photos", "Background", "Branding", "Process", "Review"];
// preview collections (free watermarked previews; paid use waits for your validation) and the automatic choice
const BACKGROUNDS = [
  { key: "daylight", name: "Daylight Showroom", sample: "concept-r2-t1v2-honda-g60-hero" },
  { key: "graphite", name: "Graphite Studio", sample: "concept-r4-c1v4-volvo-g60-hero" },
  { key: "loft", name: "Charcoal Loft", sample: "concept-r3-c3v3-musso-g60-hero" },
  { key: "auto", name: "Best match for each car", sample: "" },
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
  // a large photograph of each background: the latest preview you approved, otherwise the strongest tested sample
  // (watermarked sandbox results, shown on this screen only, never to customers)
  const previews = new Map<string, string>();
  for (const b of BACKGROUNDS.filter((x) => x.sample)) {
    const r = (await d.query<{ path: string }>(
      `SELECT v.path FROM photo_versions v JOIN scenes s ON s.id = v.params->>'sceneId'
       JOIN LATERAL (SELECT verdict FROM version_reviews r WHERE r.version_id = v.id ORDER BY created_at DESC LIMIT 1) r ON true
       WHERE v.provider = 'autoscene' AND r.verdict = 'acceptable' AND s.id NOT LIKE 'concept-%' AND s.analysis->'confirmation'->>'note' LIKE $1 ORDER BY v.created_at DESC LIMIT 1`, [`%${b.name}%`]))[0]
      ?? (await d.query<{ path: string }>("SELECT path FROM photo_versions WHERE provider = 'autoscene' AND params->>'expId' = $1 LIMIT 1", [b.sample]))[0];
    if (r) previews.set(b.key, r.path);
  }
  // recommendation from the chosen vehicles' original photos (local analysis, $0): one collection when every vehicle
  // agrees, otherwise "Best match for each car"; photos not analysed yet are queued and the automatic choice is shown
  let recommended: string = "auto"; let recWhy = "";
  if (step === 1 && chosen.length) {
    const rows = await d.query<{ id: string; tag: string; place: string | null; s: Surroundings | null; pat: string | null; has: boolean }>(
      `SELECT p.id, t tag, a.result->>'place' place, a.result->'measures'->'surroundings' s, a.result->'measures'->'highlights'->>'pattern' pat, a.photo_id IS NOT NULL has
       FROM photos p CROSS JOIN LATERAL unnest(p.tags) t LEFT JOIN photo_analysis a ON a.photo_id = p.id AND a.kind = 'compatibility'
       WHERE t = ANY($1) AND p.shot_type = 'exterior'`, [chosen.map((g) => g.tag)]);
    const missing = rows.filter((r) => !r.has);
    if (missing.length) {
      const { enqueue } = await import("@/lib/jobs/queue");
      for (const m of missing.slice(0, 60)) await enqueue(d, "photo.qc_analyse", { photoId: m.id }, { key: `qc_analyse:${m.id}`, maxAttempts: 1, priority: 6 });
    } else {
      const per = chosen.map((g) => recommendPreview(rows.filter((r) => r.tag === g.tag).map((r) => ({ place: r.place, surroundings: r.s, pattern: r.pat }))));
      if (per.length && per.every((x) => x.key === per[0].key)) { recommended = per[0].key; recWhy = per.length === 1 ? per[0].reasons[0].replace(/ \(.*$/, "") : "suits every vehicle you chose"; }
      else recWhy = "your vehicles were photographed in different light";
    }
  }
  const permitted = own || !!w?.perms.find((p) => p.scope === "external_ai")?.granted;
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

    {step === 1 && <section style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(340px, 1fr))", gap: 16 }}>
      {[...BACKGROUNDS].sort((a, b) => (a.key === recommended ? -1 : b.key === recommended ? 1 : 0)).map((b) => {
        const pv = previews.get(b.key);
        const trio = b.key === "auto" ? ["daylight", "graphite", "loft"].map((k) => previews.get(k)).filter(Boolean) as string[] : [];
        const rec = b.key === recommended;
        return <Link key={b.key} href={link({ collection: b.key })} style={{ ...tile, position: "relative", outline: rec ? "3px solid var(--ds-ink, #111)" : undefined }}>
          {pv ? <img loading="lazy" decoding="async" src={img(pv, 1000)} alt={b.name} style={{ width: "100%", aspectRatio: "3 / 2", objectFit: "cover", display: "block" }} />
            : trio.length === 3 ? <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", aspectRatio: "3 / 2" }}>{trio.map((p, i) => <img key={i} loading="lazy" src={img(p, 500)} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />)}</div>
            : <div style={{ aspectRatio: "3 / 2", background: b.key === "daylight" ? "linear-gradient(#f4f5f6, #d7dade)" : "linear-gradient(#2b2d31, #4a4d52)" }} />}
          {rec && <span style={{ position: "absolute", top: 12, left: 12, background: "#111", color: "#fff", borderRadius: 6, padding: "5px 10px", fontWeight: 700, fontSize: 13 }}>Recommended</span>}
          <span style={{ padding: "12px 14px", display: "grid", gap: 2 }}><b style={{ fontSize: 17 }}>{b.name}</b>{rec && recWhy && <span className="small muted">{recWhy}</span>}</span>
        </Link>;
      })}
      <p className="small muted" style={{ gridColumn: "1 / -1", margin: 0 }}>Preview collections: free watermarked previews. Full resolution waits for your validation.</p>
    </section>}

    {step === 2 && <section style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))", gap: 16 }}>
      {[["no", "Clean"], ["yes", `${who} branding`]].map(([k, label]) => (
        <Link key={k} href={link({ branding: k })} style={{ ...tile, padding: 0 }}>
          <div style={{ aspectRatio: "3 / 2", position: "relative", background: "linear-gradient(#e9ebee, #cfd3d8)" }}>
            {previews.get(sp.collection ?? "") && <img src={img(previews.get(sp.collection ?? "")!, 700)} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />}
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
      <p className="small muted" style={{ margin: 0 }}>Free watermarked preview, about {Math.max(1, Math.round(exteriors * 0.6))} min. Full resolution becomes available after you validate the collection.</p>
      {!permitted && <div className="ds-note bad">Photoroom permission for {who} is not recorded. <Link href={`/prospects/${w?.c.dealership_id}#permissions`}>Record it</Link></div>}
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
