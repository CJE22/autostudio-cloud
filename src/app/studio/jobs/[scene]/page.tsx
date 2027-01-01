// One photography job (a vehicle gallery): the same guided steps as a demonstration, for clients and your own photos.
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { db } from "@/lib/db";
import { GallerySteps, type Mode } from "../../gallery-steps";

export const dynamic = "force-dynamic";

export default async function JobPage({ params, searchParams }: { params: Promise<{ scene: string }>; searchParams: Promise<{ msg?: string; err?: string }> }) {
  const { scene } = await params; const sp = await searchParams;
  if (!/^[a-z0-9-]{1,160}$/.test(scene)) notFound();
  const d = await db();
  const sc = (await d.query<{ vehicle: string; photo_ids: string[] }>("SELECT vehicle, photo_ids FROM scenes WHERE id = $1", [scene]))[0];
  if (!sc) notFound();
  const o = (await d.query<{ client_id: string | null; dealership_id: string | null; name: string | null; demo: boolean | null; tag: string | null }>(
    `SELECT c.id client_id, c.dealership_id, x.name, c.preferences ? 'demo_record' demo, (SELECT t FROM unnest(p.tags) t WHERE t LIKE 'gallery:%' LIMIT 1) tag
     FROM photos p LEFT JOIN clients c ON c.id = p.client_id LEFT JOIN dealerships x ON x.id = c.dealership_id WHERE p.id = $1`, [sc.photo_ids[0]]))[0];
  if (o?.demo && o.dealership_id && o.tag) redirect(`/prospects/${o.dealership_id}/demo?${new URLSearchParams({ tag: o.tag, scene })}`);
  const mode: Mode = o?.client_id ? "client" : "own";
  return (<>
    <div className="ds-head"><div><h1>{sc.vehicle}</h1><p>{o?.name ? <>For <Link href={`/clients/${o.client_id}`}>{o.name}</Link>. </> : "Your own photos. "}Five steps: nothing is processed before you choose the style, and nothing is delivered before you approve it.</p></div>
      <Link className="btn" href="/studio">All jobs</Link></div>
    {sp.err ? <div className="ds-note bad">{sp.err}</div> : sp.msg ? <div className="ds-note ok">{sp.msg}</div> : null}
    <div style={{ display: "grid", gap: 12 }}><GallerySteps sceneId={scene} mode={mode} back={`/studio/jobs/${scene}`} first={1} vehicle={sc.vehicle} /></div>
  </>);
}
