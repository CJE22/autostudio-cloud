// Create demonstration: a guided workflow from a prospect's page. Vehicle → photographs → permission → style → free
// preview → check the preview → paid demonstration (within the approved allowance) → review and download.
// The same safeguards apply as everywhere else; this page only puts the steps in order.
import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { demoAuth, demoVehicle, sceneIdFor } from "@/lib/demos";
import { recordPermission } from "../../../actions";
import { GallerySteps } from "../../../studio/gallery-steps";
import { startDemoCheck } from "./actions";

export const dynamic = "force-dynamic";
type SP = { tag?: string; p?: string | string[]; pick?: string; scene?: string; err?: string; msg?: string };
const vname = (tag: string) => tag.slice(8).replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
const img = (p: string, w: number) => `/api/files/${p}?w=${w}`;

function Step({ n, title, state, children, edit }: { n: number; title: string; state: "done" | "on" | "later"; children?: React.ReactNode; edit?: string }) {
  return <section className="ds-panel" style={{ padding: "14px 18px", opacity: state === "later" ? 0.6 : 1 }}>
    <h2 style={{ display: "flex", gap: 10, alignItems: "center", margin: 0 }}><span className={`ds-pill ${state === "done" ? "ok" : state === "on" ? "info" : ""}`}>{state === "done" ? "✓" : n}</span>{title}
      {edit && <Link className="small" href={edit} style={{ marginLeft: "auto", fontWeight: 400 }}>Change</Link>}</h2>
    {state !== "later" && children ? <div style={{ marginTop: 12, display: "grid", gap: 10 }}>{children}</div> : null}
  </section>;
}

export default async function CreateDemo({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<SP> }) {
  const { id } = await params; const sp = await searchParams;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const d = await db();
  const x = (await d.query<{ name: string; city: string | null; state: string | null; client_id: string | null; demo: boolean | null }>(
    "SELECT x.name, x.city, x.state, c.id client_id, c.preferences ? 'demo_record' demo FROM dealerships x LEFT JOIN clients c ON c.dealership_id = x.id WHERE x.id = $1", [id]))[0];
  if (!x) notFound();
  const perm = (await d.query<{ granted: boolean; evidence: string; recorded_at: string }>("SELECT granted, evidence, recorded_at::text FROM permissions WHERE dealership_id = $1 AND scope = 'external_ai' ORDER BY recorded_at DESC LIMIT 1", [id]))[0];
  const galleries = x.client_id ? await d.query<{ tag: string; photos: number; exterior: number }>(
    `SELECT t tag, count(*)::int photos, count(*) FILTER (WHERE p.shot_type = 'exterior')::int exterior FROM photos p, unnest(p.tags) t
     WHERE p.client_id = $1 AND t LIKE 'gallery:%' GROUP BY t ORDER BY min(p.created_at) DESC`, [x.client_id]) : [];
  const tag = sp.tag && /^gallery:[a-z0-9-]+$/.test(sp.tag) && galleries.some((g) => g.tag === sp.tag) ? sp.tag : "";
  const da = await demoAuth(d);
  const stage = `demo:${id}`;
  const left = da ? Math.max(0, Math.min(da.perDealer - (da.stageUsed[stage] ?? 0), da.max - da.used)) : 0;
  const photos = tag ? await d.query<{ id: string; original_name: string; original_path: string; shot_type: string | null }>(
    "SELECT id, original_name, original_path, shot_type FROM photos WHERE client_id = $1 AND $2 = ANY(tags) ORDER BY original_name", [x.client_id, tag]) : [];
  const picked = ([] as string[]).concat(sp.p ?? []).filter((p) => photos.some((q) => q.id === p));
  const scene = sp.scene && tag && sp.scene === sceneIdFor(demoVehicle(tag, x.name)) ? sp.scene : "";
  const step = scene ? 3 : !tag ? 0 : sp.pick && picked.length ? 2 : 1;
  const st = (i: number) => (i < step ? "done" : i === step ? "on" : "later") as "done" | "on" | "later";
  const self = `/prospects/${id}/demo`;
  const back = `${self}?${new URLSearchParams({ tag, scene })}`;
  const earlier = x.client_id ? await d.query<{ id: string; vehicle: string; status: string }>(
    "SELECT s.id, s.vehicle, s.status FROM scenes s WHERE s.status <> 'retired' AND EXISTS (SELECT 1 FROM photos p WHERE p.id = ANY(s.photo_ids) AND p.client_id = $1) ORDER BY s.updated_at DESC LIMIT 5", [x.client_id]) : [];
  const scenePhotos = scene ? ((await d.query<{ n: number }>("SELECT cardinality(photo_ids)::int n FROM scenes WHERE id = $1", [scene]))[0]?.n ?? 0) : 0;
  const exterior = photos.filter((p) => p.shot_type !== "interior" && p.shot_type !== "detail");
  const preselect = picked.length ? picked : exterior.slice(0, Math.max(1, left || 6)).map((p) => p.id);

  return (<>
    <div className="ds-head"><div><h1>Create a demonstration for {x.name}</h1>
      <p>Eight steps. You check a free preview before any credit is used, and nothing goes to {x.name} until you approve it and send it yourself.</p></div>
      <Link className="btn" href={`/prospects/${id}`}>Back to {x.name}</Link></div>
    {sp.err ? <div className="ds-note bad">{sp.err}</div> : sp.msg ? <div className="ds-note ok">{sp.msg}</div> : null}
    {da && <p className="small muted">Demonstration allowance: {left} of {da.perDealer} credits left for {x.name} · {da.max - da.used} of {da.max} in total · {Object.keys(da.caps).length} of {da.maxDealers} dealerships used{Date.now() < new Date(da.startsAt).getTime() ? " · paid demonstrations start 1 January 2027 (free previews work now)" : ""}.</p>}
    {step === 0 && earlier.length > 0 && <section className="ds-panel" style={{ padding: "12px 18px" }}><b className="small">Continue a demonstration you started</b>
      <ul className="ds-rows">{earlier.map((s) => { const g = galleries.find((gg) => sceneIdFor(demoVehicle(gg.tag, x.name)) === s.id); return g ? <li key={s.id}><Link className="ds-row-main" href={`${self}?${new URLSearchParams({ tag: g.tag, scene: s.id })}`}><b>{vname(g.tag)}</b></Link><span className="ds-pill">{s.status === "locked" ? "style chosen" : "choose style"}</span></li> : null; })}</ul></section>}

    <div style={{ display: "grid", gap: 12 }}>
      <Step n={1} title="Select vehicle" state={st(0)} edit={step > 0 ? self : undefined}>
        {step > 0 ? <p className="small" style={{ margin: 0 }}>{vname(tag)}</p> : <>
          {galleries.length > 0 && <div className="ds-choice">{galleries.map((g) => <Link key={g.tag} href={`${self}?${new URLSearchParams({ tag: g.tag })}`}><b>{vname(g.tag)}</b><span>{g.photos} photos{g.exterior ? ` · ${g.exterior} exterior` : ""}</span></Link>)}</div>}
          <form action="/api/studio/upload" method="post" encType="multipart/form-data" style={{ display: "grid", gap: 8, maxWidth: 560 }}>
            <b className="small">{galleries.length ? "Or add another vehicle" : `Add the photos ${x.name} sent you`}</b>
            <input type="hidden" name="dealer_id" value={id} /><input type="hidden" name="return" value={self} />
            <input name="gallery_name" required placeholder="Vehicle, e.g. 2019 Honda Accord silver" />
            <input type="file" name="files" multiple accept="image/*,.zip" required />
            <select name="basis" required defaultValue="dealer_provided_folder"><option value="dealer_provided_folder">The dealership sent me these photos</option><option value="dealer_written_permission">The dealership gave written permission to use them</option></select>
            <div><button className="primary">Add photos</button></div>
            <p className="small muted" style={{ margin: 0 }}>Only use photos the dealership gave you or gave written permission for. Originals are stored unchanged.</p>
          </form></>}
      </Step>

      <Step n={2} title="Select photographs" state={st(1)} edit={step > 1 ? `${self}?${new URLSearchParams({ tag })}` : undefined}>
        {step > 1 ? <p className="small" style={{ margin: 0 }}>{scene ? scenePhotos : picked.length} photograph{(scene ? scenePhotos : picked.length) === 1 ? "" : "s"}</p> : <form method="get" action={self} style={{ display: "grid", gap: 10 }}>
          <input type="hidden" name="tag" value={tag} /><input type="hidden" name="pick" value="1" />
          <p className="small" style={{ margin: 0 }}>Tick the outside views of the car that show it best (no interior or close-up shots). Ticking a photo confirms it is an exterior photo. Each photo uses one demonstration credit later{da ? `; you have ${left} left for ${x.name}` : ""}.</p>
          {photos.length === 0 ? <p className="small muted">This vehicle has no photos yet.</p> :
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: 10 }}>{photos.map((p) => {
              const inside = p.shot_type === "interior" || p.shot_type === "detail";
              return <label key={p.id} className="small" style={{ display: "grid", gap: 4, opacity: inside ? 0.5 : 1 }}>
                <img loading="lazy" decoding="async" src={img(p.original_path, 320)} alt="" style={{ width: "100%", borderRadius: 6 }} />
                <span><input type="checkbox" name="p" value={p.id} defaultChecked={!inside && preselect.includes(p.id)} disabled={inside} /> {inside ? "Interior or detail: not used" : p.original_name.replace(/\.\w+$/, "").slice(0, 28)}</span></label>;
            })}</div>}
          <div><button className="primary">Continue</button></div>
        </form>}
      </Step>

      <Step n={3} title="Confirm permission" state={st(2)}>
        {perm?.granted ? <>
          <p className="small" style={{ margin: 0 }}><span className="ds-pill ok">recorded</span> {x.name} allowed their photos to be processed through Photoroom: {perm.evidence} ({new Date(perm.recorded_at).toLocaleDateString()}).</p>
          {step === 2 && <form action={startDemoCheck} className="row" style={{ gap: 10, alignItems: "center" }}>
            <input type="hidden" name="dealer" value={id} /><input type="hidden" name="tag" value={tag} />{picked.map((p) => <input key={p} type="hidden" name="p" value={p} />)}
            <button className="primary">Continue</button><span className="small muted">Next, AutoStudio checks the photos on this PC (free) and suggests a style.</span>
          </form>}
        </> : <>
          <p className="small" style={{ margin: 0 }}><span className="ds-pill bad">not recorded</span> Before anything can be processed, {x.name} must agree to their photos being edited through Photoroom, an outside AI service. Ask them (the call script and email on their page cover it), then record what they said here.</p>
          {step === 2 && <form action={recordPermission} className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            <input type="hidden" name="id" value={id} /><input type="hidden" name="scope" value="external_ai" />
            <select name="granted"><option value="yes">They agreed</option><option value="no">They said no</option></select>
            <input name="evidence" required placeholder="Based on… e.g. email from the owner, 2 Jan" style={{ minWidth: 280 }} />
            <button>Record</button>
          </form>}
        </>}
      </Step>

      {step === 3 ? <GallerySteps sceneId={scene} mode="demo" back={back} first={4} vehicle={vname(tag)} />
        : ["Choose photography style", "Generate free preview", "Review preview", "Generate paid demonstration", "Review and download"].map((t, i) => <Step key={t} n={i + 4} title={t} state="later" />)}
    </div>
  </>);
}
