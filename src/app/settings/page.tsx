import { settingsData } from "@/lib/data";
import { saveBusinessPrefs, importFromOriginal, backupNow, checkTrialBalance, removeLiveTrialKey, removeOpenAIKey, removePhotoroomKey, runSelfTest, saveLiveTrialKey, saveOpenAIKey, savePhotoroomKey, testConnection, updateAutomation, updateLimit } from "../actions";
import { db } from "@/lib/db";
import { isSet } from "@/lib/env";
import { liveState } from "@/lib/photo/live-trial";
import { Badge, Card, Empty, Page } from "../ui";
import { AUTOMATIONS, BUILT_PHASE } from "@/lib/automation";
import { lastImportReport } from "@/lib/legacy/import";
import { DEFAULT_BUSINESS, DEFAULT_PRICING, getSetting } from "@/lib/sales";

const STATE: Record<string, { tone: "" | "ok" | "warn" | "bad" | "info"; label: string }> = {
  not_configured: { tone: "", label: "Not configured" },
  configured: { tone: "info", label: "Configured - not verified" },
  needs_authorization: { tone: "warn", label: "Needs your authorization" },
  unavailable: { tone: "bad", label: "API not available on this account" },
  blocked: { tone: "bad", label: "Blocked" },
};
const AUTOMATION = AUTOMATIONS.map((a) => [a.key, a.label, a.phase] as const);

export default async function Settings({ searchParams }: { searchParams: Promise<{ photoroom?: string; openai?: string; live?: string }> }) {
  const imp = lastImportReport();
  const { reloadEnvValue } = await import("@/lib/secrets-store");
  reloadEnvValue("PHOTOROOM_API_KEY"); // picks up a key added to .env.local by hand, without a restart
  reloadEnvValue("OPENAI_API_KEY");
  reloadEnvValue("PHOTOROOM_LIVE_TRIAL_KEY");
  const live = await liveState(await db());
  const liveKey = isSet("PHOTOROOM_LIVE_TRIAL_KEY");
  const acct = live?.last_account as null | { plan?: string; images?: { available?: number; subscription?: number }; evaluation?: { ok: boolean; reasons: string[] } };
  const sp = await searchParams;
  const prMsg = sp.photoroom, oaMsg = sp.openai, lvMsg = sp.live;
  const s = await settingsData();
  const auto = s.settings.automation ?? {};
  const biz = await getSetting(await db(), "business", DEFAULT_BUSINESS);
  const price = await getSetting(await db(), "pricing", DEFAULT_PRICING);
  const PRICE_LABELS: Record<keyof typeof DEFAULT_PRICING, string> = { intro_vehicles: "Intro offer: vehicles", intro_price: "Intro offer: price ($)",
    price_per_vehicle: "Per vehicle ($)", photos_included: "Photos included per vehicle", extra_photo_price: "Each extra photo ($)",
    monthly_price: "Monthly plan ($)", monthly_vehicle_allowance: "Vehicles included per month", monthly_extra_vehicle: "Each extra vehicle per month ($)",
    monthly_turnover: "Share of inventory replaced per month (0–1)", avg_exterior_photos: "Typical exterior photos per vehicle" };
  return (
    <Page title="Settings" sub="Business, photography, Photoroom, research, spending, storage, permissions and advanced tools.">
      <nav className="tabs"><a href="#business">Business</a><a href="#photoroom">Photoroom</a><a href="#spending">Spending</a><a href="#automation">Research and automation</a><a href="#storage">Storage and backups</a><a href="#migration">Original AutoStudio</a><a href="/studio/report">Advanced photography tools</a><a href="/api/system/diagnostics">Diagnostics</a></nav>
      <Card title="Business preferences" id="business">
        <form action={saveBusinessPrefs} className="stack">
          <div className="row">
            <label className="small">Your name<br /><input type="text" name="your_name" defaultValue={biz.your_name} style={{ width: 180 }} /></label>
            <label className="small">Business name<br /><input type="text" name="business_name" defaultValue={biz.business_name} style={{ width: 200 }} /></label>
            <label className="small">Phone<br /><input type="text" name="your_phone" defaultValue={biz.your_phone} style={{ width: 150 }} /></label>
            <label className="small">Email<br /><input type="text" name="your_email" defaultValue={biz.your_email} style={{ width: 220 }} /></label>
            <label className="small">Turnaround<br /><input type="text" name="turnaround" defaultValue={biz.turnaround} style={{ width: 120 }} /></label>
          </div>
          <p className="small muted">Used in call scripts, email drafts and quotes. Starting prices (from the original AutoStudio; edit freely):</p>
          <div className="row">{(Object.keys(PRICE_LABELS) as Array<keyof typeof DEFAULT_PRICING>).map((k) => (
            <label key={k} className="small">{PRICE_LABELS[k]}<br /><input type="number" step="any" min="0" name={`p_${k}`} defaultValue={price[k]} /></label>))}</div>
          <div><button className="primary">Save business preferences</button></div>
        </form>
      </Card>
      <h2>AI and service integrations</h2>
      <div className="grid two">
        {s.integrations.map((i) => {
          const st = STATE[i.readiness.state];
          const verified = i.lastCheck?.status === "connected";
          return (
            <Card key={i.id} id={i.id} title={i.name} right={verified ? <Badge tone="ok">Connected</Badge> : <Badge tone={st.tone}>{st.label}</Badge>}>
              <p className="muted small" style={{ marginTop: 0 }}>{i.role}</p>
              <p className="small">{i.readiness.note}</p>
              {i.readiness.missing.length > 0 && <p className="small">Needs: {i.readiness.missing.map((m) => <code key={m}>{m}</code>).reduce<React.ReactNode[]>((a, c) => a.length ? [...a, " ", c] : [c], [])} in <code>.env.local</code></p>}
              {i.lastCheck && <p className="small">Last test {new Date(i.lastCheck.checked_at).toLocaleString()}: <Badge tone={i.lastCheck.status === "connected" ? "ok" : "bad"}>{i.lastCheck.status}</Badge> {i.lastCheck.message}</p>}
              {i.id === "photoroom" && (<div style={{ margin: "8px 0" }}>
                {prMsg === "saved" && <p className="small"><Badge tone="ok">Saved</Badge> Sandbox key saved on this computer. Press Test connection.</p>}
                {prMsg === "removed" && <p className="small"><Badge>Removed</Badge> The key was removed.</p>}
                {prMsg && prMsg !== "saved" && prMsg !== "removed" && <p className="small"><Badge tone="bad">Not saved</Badge> {prMsg}</p>}
                {i.readiness.state === "not_configured" || i.readiness.state === "blocked" ? (
                  <form action={savePhotoroomKey} autoComplete="off">
                    <label className="small" htmlFor="prkey">Paste your Photoroom <b>sandbox</b> key (starts with sandbox_)</label>
                    <div className="row" style={{ marginTop: 4 }}>
                      <input id="prkey" type="password" name="key" required autoComplete="new-password" spellCheck={false}
                        placeholder="sandbox_…" style={{ width: 280 }} />
                      <button className="primary">Save key</button>
                    </div>
                    <p className="small muted">Saved only in .env.local on this computer (never uploaded to GitHub, never shown again, never logged). Paid keys are refused.</p>
                  </form>
                ) : (
                  <form action={removePhotoroomKey} className="row"><span className="small">Sandbox key stored on this computer (hidden).</span><button>Remove key</button></form>
                )}
              </div>)}
              {i.id === "openai" && (<div style={{ margin: "8px 0" }}>
                {oaMsg === "saved" && <p className="small"><Badge tone="ok">Saved</Badge> OpenAI key saved on this computer. OpenAI usage stays disabled until a later phase.</p>}
                {oaMsg === "removed" && <p className="small"><Badge>Removed</Badge> The OpenAI key was removed.</p>}
                {oaMsg && oaMsg !== "saved" && oaMsg !== "removed" && <p className="small"><Badge tone="bad">Not saved</Badge> {oaMsg}</p>}
                {i.readiness.state === "not_configured" ? (
                  <form action={saveOpenAIKey} autoComplete="off">
                    <label className="small" htmlFor="oakey">Paste your OpenAI API key (starts with sk-)</label>
                    <div className="row" style={{ marginTop: 4 }}>
                      <input id="oakey" type="password" name="key" required autoComplete="new-password" spellCheck={false} placeholder="sk-…" style={{ width: 280 }} />
                      <button className="primary">Save key</button>
                    </div>
                    <p className="small muted">Saved only in .env.local on this computer, never shown again or logged. No OpenAI call is made in this phase.</p>
                  </form>
                ) : (
                  <form action={removeOpenAIKey} className="row"><span className="small">OpenAI key stored on this computer (hidden).</span><button>Remove key</button></form>
                )}
              </div>)}
              {i.id === "canva" && i.readiness.state !== "not_configured" && <p><a className="btn" href="/api/canva/connect">{i.readiness.state === "needs_authorization" ? "Connect Canva" : "Reconnect Canva"}</a></p>}
              {i.canTest && i.id !== "openai" && (
                <form action={testConnection}><input type="hidden" name="provider" value={i.id} />
                  <button disabled={i.readiness.state !== "configured"} title="Makes one free, read-only request">Test connection</button></form>)}
            </Card>);
        })}
      </div>


      <div style={{ marginTop: 16 }}>
        <Card id="live-trial" title="Photoroom live free trial (test batches only)"
          right={live?.armed_batch_id ? <Badge tone="warn">Live processing ON for one approved batch</Badge> : <Badge tone="ok">Live processing OFF</Badge>}>
          <p className="small">A separate key for Photoroom&apos;s free live trial images (no watermark). Saving it switches nothing on. Live calls happen only inside a
            live-trial batch you approve one by one (at most 4 free images); each call is checked against the free plan first, never retried, and live processing switches
            itself off when the batch ends.</p>
          {lvMsg === "saved" && <p className="small"><Badge tone="ok">Saved</Badge> Live-trial key saved on this computer. Live processing is still off.</p>}
          {lvMsg === "removed" && <p className="small"><Badge>Removed</Badge> The live-trial key was removed and live processing is off.</p>}
          {lvMsg === "checked" && <p className="small"><Badge tone="ok">Checked</Badge> Free-trial balance read from Photoroom (no image used).</p>}
          {lvMsg && !["saved", "removed", "checked"].includes(lvMsg) && <p className="small"><Badge tone="bad">Problem</Badge> {lvMsg}</p>}
          {!liveKey ? (
            <form action={saveLiveTrialKey} autoComplete="off">
              <label className="small" htmlFor="lvkey">Paste your Photoroom <b>live</b> key (the one WITHOUT sandbox_)</label>
              <div className="row" style={{ marginTop: 4 }}>
                <input id="lvkey" type="password" name="key" required autoComplete="new-password" spellCheck={false} placeholder="live key" style={{ width: 280 }} />
                <button className="primary">Save live-trial key</button>
              </div>
              <p className="small muted">Saved only in .env.local on this computer, never shown again, logged or uploaded to GitHub.</p>
            </form>
          ) : (<>
            <form action={removeLiveTrialKey} className="row"><span className="small">Live-trial key stored on this computer (hidden).</span><button>Remove key</button></form>
            <form action={checkTrialBalance} style={{ marginTop: 8 }}><button title="Reads the plan and remaining images; uses no image and sends no photo">Check free-trial balance</button></form>
          </>)}
          {acct && (<p className="small" style={{ marginTop: 8 }}>
            Last check {live?.last_account_at && new Date(live.last_account_at).toLocaleString()}: plan <b>{acct.plan ?? "not reported"}</b>,
            {" "}<b>{acct.images?.available ?? "?"}</b> of {acct.images?.subscription ?? "?"} free images left.{" "}
            {acct.evaluation?.ok ? <Badge tone="ok">free trial rules met</Badge> : <><Badge tone="bad">refused</Badge> {acct.evaluation?.reasons.join(" ")}</>}</p>)}
          {live?.last_reason && <p className="small muted">Last change: {live.last_reason}</p>}
        </Card>
      </div>

      <div className="grid two" style={{ marginTop: 22 }}>
        <Card title="Spending limits (per month)" id="spending">
          <table><tbody>{s.limits.map((l) => (
            <tr key={l.provider}><td>{l.provider}</td><td>
              <form action={updateLimit} className="row"><input type="hidden" name="provider" value={l.provider} />
                $<input type="number" name="limit" min={0} max={10000} step="1" defaultValue={l.monthly_limit_usd} /><button>Save</button></form>
              {l.daily_free_calls !== null && <span className="muted small">free sandbox calls: {l.daily_free_calls}/day</span>}</td></tr>))}</tbody></table>
          <p className="muted small">Every external call is checked against these limits first. At $0 nothing billable can run.</p>
        </Card>

        <Card title="Automation" id="automation">
          <form action={updateAutomation}>
            {AUTOMATION.map(([k, label, phase]) => (
              <label key={k} className="row" style={{ padding: "5px 0" }}>
                <input type="checkbox" name={k} defaultChecked={!!auto[k]} disabled={phase > BUILT_PHASE} /> {label}
                {phase > BUILT_PHASE && <span className="muted small">(available from Phase {phase})</span>}</label>))}
            <button className="primary" style={{ marginTop: 8 }} disabled={AUTOMATION.every(([, , ph]) => ph > BUILT_PHASE)}>Save</button>
          </form>
          <p className="muted small">A switch can only be turned on once its automation is built and tested. All are off.</p>
        </Card>

        <Card title="Photography rules">
          <ul className="small">
            <li>Human approval before delivery: <Badge tone="ok">always on</Badge></li>
            <li>Uncertain results are flagged, never auto-approved: <Badge tone="ok">on</Badge></li>
            <li>Branding as a separate layer: <Badge tone="ok">on</Badge></li>
            <li>Vehicle pixels preserved, vehicle never regenerated: <Badge tone="ok">on</Badge></li>
          </ul>
        </Card>

        <Card title="Background jobs" right={<form action={runSelfTest}><button>Run self-test</button></form>}>
          <p className="small">{s.jobs.queued} queued · {s.jobs.running} running · {s.jobs.succeeded} done · {s.jobs.failed} failed</p>
          <p className="muted small">Jobs are stored in the database, retried safely and resumed after a restart.</p>
        </Card>

        <Card title="Storage and backups" id="storage" right={s.dbMode === "embedded" ? <form action={backupNow}><button>Back up now</button></form> : null}>
          <p className="small">Database: <b>{s.dbMode === "postgres" ? "Supabase (Postgres)" : "local, on this PC"}</b></p>
          <p className="small">Data folder: <code>{s.dataDir}</code></p>
          {s.dbMode === "embedded" && (s.backups.length ? <ul className="small">{s.backups.map((b) => <li key={b}>{b}</li>)}</ul> : <Empty>No backups yet.</Empty>)}
        </Card>

        <Card title="Import from the original AutoStudio" id="migration" right={<form action={importFromOriginal}><button className="primary">{imp ? "Import again (adds only what is new)" : "Import dealerships and research"}</button></form>}>
          <p className="small muted">Copies the original AutoStudio database into this app&apos;s data folder and reads the copy. The original app and its files are never changed. Dealerships already here are matched by website and never overwritten; running it again only adds what is new.</p>
          {imp ? (<>
            <p className="small">Last import {new Date(imp.at).toLocaleString()}: {imp.dealerships.inserted} dealerships added, {imp.dealerships.merged} merged with existing records, {imp.dealerships.unchanged} already up to date · {imp.listings.inserted} website listings added ({imp.listings.existing} already here) · {imp.feedback.inserted} likes and saves · {imp.searches.inserted} past searches.</p>
            <p className="small">Verification: {imp.verification.checked} of {imp.source.dealerships} original dealerships present · {imp.verification.mismatches.length} field differences · {imp.verification.duplicateDomains} duplicate websites · {imp.verification.countsMatch ? <Badge tone="ok">verified</Badge> : <Badge tone="warn">check the report</Badge>}</p>
          </>) : <Empty>Not imported yet.</Empty>}
        </Card>
      </div>
    </Page>
  );
}
