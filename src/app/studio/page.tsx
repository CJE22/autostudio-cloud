import Link from "next/link";
import { db } from "@/lib/db";
import { stats } from "@/lib/jobs/queue";
import { isSet, photoroomIsSandbox } from "@/lib/env";
import { freeCallsToday } from "@/lib/spend";
import { importTestPhotos, prepareBatch, prepareLiveTrialBatch } from "./actions";
import { Badge, Card, Empty, Page } from "../ui";

const BASIS: Record<string, string> = {
  own_photos: "My own photos", test_image: "Licensed test photo", dealer_written_permission: "Dealer gave written permission",
  dealer_provided_folder: "Dealer provided the files",
};

export default async function Studio() {
  (await import("@/lib/secrets-store")).reloadEnvValue("PHOTOROOM_API_KEY");
  (await import("@/lib/secrets-store")).reloadEnvValue("PHOTOROOM_LIVE_TRIAL_KEY");
  const d = await db();
  const [photos, batches, jobs, used, versions] = await Promise.all([
    d.query<{ id: string; original_name: string; original_path: string; tags: string[]; status: string; authorization_basis: string;
      masked: boolean; versions: number }>(
      `SELECT p.id, p.original_name, p.original_path, p.tags, p.status, p.authorization_basis,
         EXISTS (SELECT 1 FROM masks m WHERE m.photo_id = p.id) masked,
         (SELECT count(*)::int FROM photo_versions v WHERE v.photo_id = p.id) versions
       FROM photos p ORDER BY p.created_at DESC LIMIT 300`),
    d.query<{ id: string; status: string; photo_ids: string[]; calls_planned: number; created_at: string }>(
      "SELECT id, status, photo_ids, calls_planned, created_at FROM photo_batches ORDER BY created_at DESC LIMIT 8"),
    stats(d), freeCallsToday(d, "photoroom"),
    d.query<{ n: number }>("SELECT count(*)::int n FROM photo_versions"),
  ]);
  const prReady = isSet("PHOTOROOM_API_KEY") && photoroomIsSandbox();
  const liveReady = isSet("PHOTOROOM_LIVE_TRIAL_KEY");
  return (
    <Page title="Studio" sub="Photography test workspace: authorized photos, Photoroom extraction, studio backgrounds, inspection and review.">
      <div className="grid">
        <Card title="Photoroom">
          {prReady ? <Badge tone="ok">Sandbox key ready</Badge> : <Badge tone="warn">{isSet("PHOTOROOM_API_KEY") ? "Not a sandbox key: blocked" : "No key yet"}</Badge>}
          <p className="small">Free sandbox calls used today: <b>{used}</b> of 100. Results carry a watermark and are for testing only.</p>
          <p className="small muted">No photo is sent until you approve a batch.</p>
        </Card>
        <Card title="Processing">
          <p className="small">{jobs.running} running · {jobs.queued} waiting · {jobs.failed} failed</p>
          <p className="small"><b>{versions[0].n}</b> studio results made</p>
          <Link href="/studio/report">Test report →</Link>
        </Card>
        <Card title="Add photos">
          <form action="/api/studio/upload" method="post" encType="multipart/form-data">
            <input type="file" name="files" accept="image/jpeg,image/png,image/webp,image/heic" multiple required />
            <div className="row" style={{ marginTop: 8 }}>
              <select name="basis" required defaultValue="">
                <option value="" disabled>How are they authorized?</option>
                {Object.entries(BASIS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
              <input type="text" name="tags" placeholder="tags, e.g. truck, dark" style={{ width: 170 }} />
            </div>
            <button className="primary" style={{ marginTop: 8 }}>Upload</button>
          </form>
          <form action={importTestPhotos} style={{ marginTop: 10 }}>
            <button>Copy the 35 challenge test photos from AutoStudio</button>
            <p className="small muted">Openly licensed photos already in the original AutoStudio (read-only copy, fingerprint-checked).</p>
          </form>
        </Card>
      </div>

      <div style={{ marginTop: 16 }}>
        <Card title={`Photo library (${photos.length})`}>
          {photos.length ? (
            <form action={prepareBatch}>
              <div className="thumbs">
                {photos.map((p) => (
                  <label key={p.id} className="thumb">
                    <input type="checkbox" name="photo" value={p.id} disabled={!prReady && !liveReady} />
                    <Link href={`/studio/photos/${p.id}`}><img src={`/api/files/${p.original_path}?w=320`} alt={p.original_name} loading="lazy" /></Link>
                    <div className="small">{p.tags.slice(0, 3).map((t) => <Badge key={t}>{t}</Badge>)}</div>
                    <div className="small muted">{BASIS[p.authorization_basis] ?? p.authorization_basis} · {p.masked ? `${p.versions} result(s)` : p.status}</div>
                  </label>))}
              </div>
              <div className="row" style={{ marginTop: 12 }}>
                <label className="row small"><input type="checkbox" name="ai_shadow" /> Also try Photoroom&apos;s own AI shadow on the gray studio (1 extra call per photo, comparison only)</label>
                <button className="primary" disabled={!prReady}>Prepare Photoroom test for selected photos…</button>
              </div>
              <div className="row" style={{ marginTop: 8 }}>
                <select name="live_test" defaultValue="compare" disabled={!liveReady}>
                  <option value="compare">Comparison: cutout + native (2 free images per photo)</option>
                  <option value="padded">Padded shadow test (1 free image per photo, up to 4 photos)</option>
                </select>
                <button formAction={prepareLiveTrialBatch} disabled={!liveReady}
                  title="At most 4 free images; nothing is sent until you approve on the next page">Prepare LIVE free-trial test (max 4 free images)…</button>
                {!liveReady && <span className="small muted">Needs the live-trial key in Settings.</span>}
              </div>
              <p className="small muted">The next page shows exactly what would be sent. Nothing leaves this computer until you approve it there.</p>
            </form>
          ) : <Empty>No photos yet. Upload your own or copy the challenge test photos.</Empty>}
        </Card>
      </div>

      {batches.length > 0 && (
        <div style={{ marginTop: 16 }}>
          <Card title="Photoroom batches">
            <ul className="plain">{batches.map((b) => (
              <li key={b.id} className="spread"><Link href={`/studio/batches/${b.id}`}>{b.photo_ids.length} photo(s), {b.calls_planned} call(s)</Link>
                <span className="small muted">{new Date(b.created_at).toLocaleString()} <Badge tone={b.status === "approved" ? "ok" : b.status === "declined" ? "bad" : "warn"}>{b.status.replace(/_/g, " ")}</Badge></span></li>))}</ul>
          </Card>
        </div>)}
    </Page>
  );
}
