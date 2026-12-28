import Link from "next/link";
import { db } from "@/lib/db";
import { computeValidation, profiles, validationProblems, type Profile } from "@/lib/photo/profiles";
import { Badge, Card, Empty, Page } from "../../ui";
import { activateProfile, draftFromSuggestion, draftWithPart, renderProfile, reviewVersion } from "../actions";
import { autoFindings, compareFindings, suggestionsFor } from "@/lib/photo/suggest";

export const dynamic = "force-dynamic";

type V = { id: string; photo_id: string; path: string; params: { profileVersion?: number; backgroundName?: string; background?: string }; sandbox: boolean; created_at: string };

/** AutoLearn: photography settings as versions. Try a draft next to the active version, approve or reject its results,
 *  activate it only once it passes on photos it was not designed on, and go back to any earlier version at any time. */
export default async function Profiles() {
  const d = await db();
  const all = await profiles(d);
  const active = all.find((p) => p.status === "active");
  const drafts = all.filter((p) => p.status === "draft");
  const old = all.filter((p) => p.status === "retired");
  const cases = await d.query<{ id: number; photo_id: string; flaws: string[]; note: string | null; original_name: string; created_at: string }>(
    "SELECT c.*, p.original_name FROM regression_cases c JOIN photos p ON p.id = c.photo_id ORDER BY c.created_at DESC");
  return (
    <Page title="Photography versions" sub="Every change to the photography settings is a version. Drafts are tried side by side, validated on photos they were not designed on, and can always be undone.">
      <div className="grid two">
        <Card title="In use">
          {active ? <ProfileHead p={active} /> : <Empty>No active version.</Empty>}
          {old.length > 0 && <>
            <p className="small" style={{ marginTop: 10 }}><b>Earlier versions</b> (undo: switch back at any time)</p>
            <ul className="plain small">{old.map((p) => <li key={p.version} className="spread"><span>v{p.version} · {p.name}</span>
              {p.activated_at && <form action={activateProfile}><input type="hidden" name="version" value={p.version} /><button>Switch back</button></form>}</li>)}</ul></>}
        </Card>
        <Card title={`Mistakes that must stay fixed (${cases.length})`}>
          {cases.length ? <ul className="plain small">{cases.map((c) => (
            <li key={c.id}><Link href={`/studio/photos/${c.photo_id}`}>{c.original_name}</Link> · {c.flaws.join(", ") || c.note || "rejected result"}</li>))}</ul>
            : <p className="small muted">When you reject a result and later approve a fixed one for the same photo, it is added here. Every new version must keep these fixed before it can be used.</p>}
        </Card>
      </div>
      {drafts.map((p) => <Draft key={p.version} p={p} activeVersion={active?.version ?? 0} />)}
    </Page>
  );
}

function ProfileHead({ p }: { p: Profile }) {
  const f = p.params.framing ?? {};
  return (<>
    <p><b>v{p.version}</b> · {p.name} <Badge tone={p.status === "active" ? "ok" : p.status === "draft" ? "warn" : ""}>{p.status}</Badge></p>
    {p.reason && <p className="small">{p.reason}</p>}
    <p className="small muted">Vehicle width in frame: {Math.round((f.fill ?? 0.78) * 100)}% · studios: {(p.params.backgrounds ?? []).join(", ")}</p>
  </>);
}

async function Draft({ p, activeVersion }: { p: Profile; activeVersion: number }) {
  const d = await db();
  const v = await computeValidation(d, p);
  const problems = validationProblems(p, v);
  const sg = await suggestionsFor(d, p.version, p.params as Record<string, unknown>);
  const af = await autoFindings(d, p.version);
  const cmp = p.based_on ? compareFindings(af.perPhoto, (await autoFindings(d, p.based_on)).perPhoto) : null;
  const vs = await d.query<V & { original_name: string; original_path: string; verdict: string | null }>(
    `SELECT v.id, v.photo_id, v.path, v.params, v.sandbox, v.created_at, ph.original_name, ph.original_path,
       (SELECT r.verdict FROM version_reviews r WHERE r.version_id = v.id ORDER BY r.created_at DESC LIMIT 1) verdict
     FROM photo_versions v JOIN photos ph ON ph.id = v.photo_id
     WHERE v.provider = 'hybrid-photoroom-shadow' AND COALESCE((v.params->>'profileVersion')::int, 4) IN ($1, $2)
     ORDER BY v.created_at DESC`, [p.version, activeVersion]);
  const photoIds = [...new Set(vs.filter((x) => x.params.profileVersion === p.version).map((x) => x.photo_id))];
  return (
    <div style={{ marginTop: 16 }}>
      <Card title={`Draft v${p.version}`}>
        <ProfileHead p={p} />
        <form action={renderProfile} className="row"><input type="hidden" name="version" value={p.version} />
          <button>Render this draft on every photo with Photoroom data ($0, local)</button></form>
        <form action={draftWithPart} className="row small" style={{ marginTop: 6 }}><input type="hidden" name="from" value={p.version} />
          <span>Try one change on its own:</span>
          <select name="part"><option value="framing">framing only</option><option value="backgrounds">studios only</option><option value="shadow">shadow only</option></select>
          <button>Make a separate draft</button></form>
        <p className="small">Validation: <b>{v.approved}</b> new photo(s) approved · {v.rejected} rejected · regression cases: {v.regressionChecked} checked, {v.regressionFailed} not passing{v.note ? ` (${v.note})` : ""}.
          {p.design_photo_ids.length > 0 && ` ${p.design_photo_ids.length} photo(s) were used to design it and do not count.`}</p>
        <div className="small" style={{ marginTop: 6 }}><b>AutoLearn:</b>{" "}
          {sg.reviewed < 3 ? `review at least 3 results of v${p.version} (ticking what is wrong) and suggestions appear here.`
            : sg.suggestions.length ? <ul>{sg.suggestions.map((x, i) => <li key={i}>{Math.round(x.share * 100)}% of {sg.reviewed} reviews: {x.flaw} → <b>{x.change}</b>. <span className="muted">{x.why}</span>
              {x.params && <form action={draftFromSuggestion} style={{ display: "inline" }}><input type="hidden" name="from" value={p.version} /><input type="hidden" name="params" value={JSON.stringify(x.params)} /><input type="hidden" name="label" value={x.change} /> <button>Make a draft with only this change</button></form>}</li>)}</ul>
            : `no flaw is frequent enough in ${sg.reviewed} reviews to suggest a change.`}</div>
        <div className="small" style={{ marginTop: 6 }}><b>Automatic findings</b> on {af.results} result(s) of v{p.version}:{" "}
          {af.recurring.length ? af.recurring.map(([c, n]) => `${c} (${Math.round((n / af.results) * 100)}%)`).join(" · ") : "none recurring"}.
          {cmp && cmp.photos > 0 && <> Compared with v{p.based_on} on the same {cmp.photos} photo(s): <b>new</b> {Object.keys(cmp.added).length ? Object.entries(cmp.added).map(([c, n]) => `${c} ×${n}`).join(", ") : "none"} · <b>fixed</b> {Object.keys(cmp.fixed).length ? Object.entries(cmp.fixed).map(([c, n]) => `${c} ×${n}`).join(", ") : "none"}.</>}</div>
        {problems.length ? <ul className="small">{problems.map((x, i) => <li key={i}>{x}</li>)}</ul>
          : <form action={activateProfile}><input type="hidden" name="version" value={p.version} /><button className="primary">Use v{p.version} for all new results</button></form>}
        {photoIds.length > 0 && (
          <table className="small" style={{ width: "100%", marginTop: 10, borderCollapse: "collapse" }}>
            <thead><tr><th style={{ textAlign: "left" }}>In use (v{activeVersion})</th><th style={{ textAlign: "left" }}>Draft v{p.version}</th></tr></thead>
            <tbody>{photoIds.map((pid) => {
              const pick = (ver: number, bg?: string) => vs.find((x) => x.photo_id === pid && (x.params.profileVersion ?? 4) === ver && (!bg || x.params.background === bg))
                ?? vs.find((x) => x.photo_id === pid && (x.params.profileVersion ?? 4) === ver);
              const draft = pick(p.version, p.params.backgrounds?.[0]);
              const cur = pick(activeVersion, "showroom-gray");
              const design = p.design_photo_ids.includes(pid);
              return (
                <tr key={pid} style={{ verticalAlign: "top" }}>
                  <td style={{ width: "50%" }}>{cur ? <img loading="lazy" decoding="async" src={`/api/files/${cur.path}?w=700`} alt="" style={{ width: "100%" }} /> : <span className="muted">no result with v{activeVersion}</span>}</td>
                  <td>{draft && <>
                    <a href={`/api/files/${draft.path}`} target="_blank"><img loading="lazy" decoding="async" src={`/api/files/${draft.path}?w=700`} alt="" style={{ width: "100%" }} /></a>
                    <div className="row" style={{ justifyContent: "space-between" }}>
                      <span><Link href={`/studio/photos/${pid}`}>{draft.original_name.slice(0, 40)}</Link> {draft.sandbox && <Badge>sandbox</Badge>} {design && <Badge>design photo</Badge>}
                        {draft.verdict && <Badge tone={draft.verdict === "acceptable" ? "ok" : "bad"}>{draft.verdict === "acceptable" ? "approved" : draft.verdict.replace("_", " ")}</Badge>}</span>
                      <form action={reviewVersion} className="row"><input type="hidden" name="version" value={draft.id} />
                        <button name="verdict" value="acceptable">Approve</button><button name="verdict" value="unacceptable">Reject</button></form>
                    </div></>}</td>
                </tr>);
            })}</tbody>
          </table>)}
      </Card>
    </div>);
}
