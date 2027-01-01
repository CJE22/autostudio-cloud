import { settingsData } from "@/lib/data";
import { saveBusinessPrefs, importFromOriginal, backupNow, checkTrialBalance, removeLiveTrialKey, removeOpenAIKey, saveProductionKey, removeProductionKey, checkProductionAccount, confirmProductionPlan, disableProduction, removePhotoroomKey, runSelfTest, saveLiveTrialKey, saveOpenAIKey, savePhotoroomKey, testConnection, updateAutomation, updateLimit } from "../actions";
import { db } from "@/lib/db";
import { isSet } from "@/lib/env";
import { liveState } from "@/lib/photo/live-trial";
import { Badge, Card, Empty, Page } from "../ui";
import { AUTOMATIONS, BUILT_PHASE } from "@/lib/automation";
import { lastImportReport } from "@/lib/legacy/import";
import { researchSettings, type ResearchSettings } from "@/lib/research";
import { createTestDealership, saveResearchPrefs } from "../actions";
import { DEFAULT_BUSINESS, DEFAULT_PRICING, getSetting } from "@/lib/sales";
import { isV2, uiTheme } from "@/lib/ui-mode";

const STATE: Record<string, { tone: "" | "ok" | "warn" | "bad" | "info"; label: string }> = {
  not_configured: { tone: "", label: "Not configured" },
  configured: { tone: "info", label: "Configured - not verified" },
  needs_authorization: { tone: "warn", label: "Needs your authorization" },
  unavailable: { tone: "bad", label: "API not available on this account" },
  blocked: { tone: "bad", label: "Blocked" },
};
const V2_TITLES: Record<string, string> = { system: "Advanced settings", business: "Business profile", appearance: "Appearance", advanced: "Integrations", photography: "Photography preferences",
  research: "Automation", quality: "Quality control", spending: "Spending & credit limits", storage: "Storage & backups", permissions: "Privacy & security" };
const V2_SUBS: Record<string, string> = { system: "Technical settings and diagnostics. Nothing here is needed for everyday work.", business: "Your details, used in call scripts, quotes and emails, and your prices.", appearance: "Theme and interface.",
  advanced: "Connected services and workflow tools. Keys are stored on this PC and never shown.", photography: "Photoroom connection, paid production and safeguards.",
  research: "Dealership discovery, website verification and AutoLearn.", quality: "How photographs are checked before delivery.",
  spending: "Monthly limits for every paid service.", storage: "Local database, files and backups.", permissions: "Dealership permissions you have recorded." };

async function CreditCard() {
  const d = await db();
  const rows = Object.fromEntries((await d.query<{ key: string; value: { used: number; max: number; perDealer?: number; maxDealers?: number; caps?: Record<string, number>; startsAt?: string } }>(
    "SELECT key, value FROM app_settings WHERE key IN ('collection_paid_authorization', 'demo_paid_authorization')")).map((r) => [r.key, r.value]));
  const t = rows.collection_paid_authorization, dm = rows.demo_paid_authorization;
  return (
    <Card title="Credit allowances you approved">
      <ul className="plain small">
        {t && <li className="spread"><span>Photography testing</span><b>{t.used} of {t.max} credits used</b></li>}
        {dm && <li className="spread"><span>Dealership demonstrations ({dm.maxDealers} dealerships × {dm.perDealer} credits, from {new Date(dm.startsAt ?? "").toLocaleDateString()})</span><b>{dm.used} of {dm.max} used · {Object.keys(dm.caps ?? {}).length} dealerships</b></li>}
        {!t && !dm && <li className="muted">No credit allowances recorded.</li>}
      </ul>
      <p className="small muted" style={{ marginBottom: 0 }}>Allowances are counted by AutoStudio, one credit per successful Photoroom call, and checked before every paid call. They are part of your Photoroom subscription, not an extra cost. Changing an allowance needs your instruction.</p>
    </Card>);
}
async function QualityCard() {
  const { activeProfile } = await import("@/lib/photo/profiles");
  const p = await activeProfile(await db());
  return (<>
    <Card title="Approval rules">
      <ul className="plain small">
        <li>Every photograph needs your approval before delivery or the portfolio.</li>
        <li>Watermarked sandbox tests can be judged but are never approved.</li>
        <li>A photo with a recorded missing part, or a damaged vehicle, needs your explicit confirmation that all parts are present.</li>
        <li>Photos where Photoroom is unsure of the outline (above 0.15) or the independent outline check disagrees are flagged for a closer look.</li>
      </ul></Card>
    <Card title="Active processing profile" right={<a href="/studio/profiles" className="small">AutoLearn →</a>}>
      <p className="small" style={{ margin: 0 }}>{p.name} (version {p.version}){p.activated_at ? `, active since ${new Date(p.activated_at).toLocaleDateString()}` : ""}. Changes to the profile are tested against every earlier mistake you rejected before they can be activated.</p>
    </Card>
  </>);
}
const AUTOMATION = AUTOMATIONS.map((a) => [a.key, a.label, a.phase] as const);

export default async function Settings({ searchParams }: { searchParams: Promise<{ photoroom?: string; openai?: string; live?: string; tab?: string; import_error?: string; prod?: string }> }) {
  const imp = lastImportReport();
  const { reloadEnvValue } = await import("@/lib/secrets-store");
  reloadEnvValue("PHOTOROOM_API_KEY"); // picks up a key added to .env.local by hand, without a restart
  reloadEnvValue("OPENAI_API_KEY");
  reloadEnvValue("PHOTOROOM_LIVE_TRIAL_KEY");
  const live = await liveState(await db());
  const liveKey = isSet("PHOTOROOM_LIVE_TRIAL_KEY");
  const acct = live?.last_account as null | { plan?: string; images?: { available?: number; subscription?: number }; evaluation?: { ok: boolean; reasons: string[] } };
  const sp = await searchParams;
  const tab = sp.tab ?? (sp.photoroom || sp.live ? "photography" : sp.openai ? "advanced" : "business");
  const prMsg = sp.photoroom, oaMsg = sp.openai, lvMsg = sp.live;
  const v2 = await isV2(); const theme = await uiTheme();
  const s = await settingsData();
  const auto = s.settings.automation ?? {};
  const biz = await getSetting(await db(), "business", DEFAULT_BUSINESS);
  const research = await researchSettings(await db());
  const runs = await (await db()).query<{ region: string; status: string; added: number | null; created_at: string; provider: string | null }>(
    "SELECT region, status, added, created_at, provider FROM research_runs ORDER BY created_at DESC LIMIT 8");
  const perms = await (await db()).query<{ id: number; dealership_id: string; name: string; scope: string; granted: boolean; evidence: string; recorded_at: string }>(
    "SELECT p.id, p.dealership_id, x.name, p.scope, p.granted, p.evidence, p.recorded_at FROM permissions p JOIN dealerships x ON x.id = p.dealership_id ORDER BY p.recorded_at DESC LIMIT 100");
  const price = await getSetting(await db(), "pricing", DEFAULT_PRICING);
  const PRICE_LABELS: Record<keyof typeof DEFAULT_PRICING, string> = { intro_vehicles: "Intro offer: vehicles", intro_price: "Intro offer: price ($)",
    price_per_vehicle: "Per vehicle ($)", photos_included: "Photos included per vehicle", extra_photo_price: "Each extra photo ($)",
    monthly_price: "Monthly plan ($)", monthly_vehicle_allowance: "Vehicles included per month", monthly_extra_vehicle: "Each extra vehicle per month ($)",
    monthly_turnover: "Share of inventory replaced per month (0–1)", avg_exterior_photos: "Typical exterior photos per vehicle" };
  return (
    <Page title={v2 ? (V2_TITLES[tab] ?? "Settings") : "Settings"} sub={v2 ? (V2_SUBS[tab] ?? "") : "Business, photography, Photoroom, research, spending, storage, permissions and advanced tools."}>
      {v2 && tab === "appearance" && <Card title="Theme">
        <div className="ds-seg" style={{ maxWidth: 320, margin: 0 }}>{(["light", "dark", "system"] as const).map((t) =>
          <a key={t} href={`/api/ui?theme=${t}&to=${encodeURIComponent("/settings?tab=appearance")}`} className={theme === t ? "on" : ""}>{t[0].toUpperCase() + t.slice(1)}</a>)}</div>
        <p className="small muted">System follows your computer&apos;s light or dark setting.</p></Card>}
      {v2 && tab === "appearance" && <Card title="Interface">
        <p className="small">This is the standard interface. The previous (classic) interface is kept as a fallback: switch to it here, and back again from its sidebar. Your data is the same in both.</p>
        <a className="btn" href="/api/ui?mode=classic&to=/settings">Switch to the classic interface</a></Card>}
      {v2 && tab === "quality" && <QualityCard />}
      {v2 && ["system", "research", "quality", "storage", "permissions"].includes(tab) && <nav className="tabs" aria-label="Advanced sections" style={{ marginBottom: 14 }}>
        {([["system", "Overview"], ["quality", "Quality control"], ["research", "Automation & AutoLearn"], ["storage", "Storage & backups"], ["permissions", "Privacy & permissions"]] as const).map(([k, l]) =>
          <a key={k} href={`/settings?tab=${k}`} className={tab === k ? "active" : ""}>{l}</a>)}
        <a href="/studio/testing">Studio testing tools</a><a href="/api/system/diagnostics">System diagnostics</a></nav>}
      {v2 && tab === "spending" && <CreditCard />}
      {!v2 && <nav className="tabs">{([["business", "Business"], ["photography", "Photography and Photoroom"], ["research", "Research"], ["spending", "Spending"], ["storage", "Storage and backups"], ["permissions", "Permissions"], ["advanced", "Advanced"]] as const).map(([k, l]) =>
        <a key={k} href={`/settings?tab=${k}`} className={tab === k ? "active" : ""}>{l}</a>)}</nav>}
      {tab === "business" && <Card title="Business preferences" id="business">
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
      </Card>}
      {tab === "research" && <><ResearchCard r={research} runs={runs} /><AutoLearnCard /></>}
      {tab === "permissions" && <Card title="Permissions recorded">
        {perms.length ? <table><thead><tr><th>Dealership</th><th>Permission</th><th>Status</th><th>Based on</th><th>Recorded</th></tr></thead><tbody>{perms.map((p) => (
          <tr key={p.id}><td><a href={`/prospects/${p.dealership_id}`}>{p.name}</a></td><td>{p.scope.replace(/_/g, " ")}</td><td>{p.granted ? <Badge tone="ok">granted</Badge> : <Badge tone="bad">refused</Badge>}</td><td className="small">{p.evidence}</td><td className="small">{new Date(p.recorded_at).toLocaleDateString()}</td></tr>))}</tbody></table>
          : <Empty>No permissions recorded yet. Record them on a prospect&apos;s or client&apos;s page, with what they are based on.</Empty>}
        <p className="small muted">Photos are only sent to Photoroom with a recorded permission basis, and nothing is published or delivered without your approval.</p>
      </Card>}
      {(tab === "photography" || tab === "advanced") && <><h2>{tab === "photography" ? "Photoroom" : "Other integrations"}</h2>
      <div className="grid two">
        {s.integrations.filter((i) => (tab === "photography") === (i.id === "photoroom")).map((i) => {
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
      </div></>}


      {tab === "photography" && <div style={{ marginTop: 16 }}>
        <ProductionCard msg={sp.prod} />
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
        <Card title="Photography rules">
          <ul className="small">
            <li>Background-only editing: the vehicle is never regenerated, relit or retouched: <Badge tone="ok">always on</Badge></li>
            <li>Human approval before delivery: <Badge tone="ok">always on</Badge></li>
            <li>Uncertain results are flagged, never auto-approved (a low uncertainty score is not proof the car is unchanged): <Badge tone="ok">on</Badge></li>
            <li>Originals kept separately and never modified; branding as a separate layer: <Badge tone="ok">on</Badge></li>
            <li>Interiors and detail shots are delivered unchanged unless you choose otherwise: <Badge tone="ok">on</Badge></li>
          </ul>
          <p className="small"><a href="/studio/report">Advanced photography tools →</a> (models, quality checks, engine rules; optional)</p>
        </Card>
      </div>}

      <div className="grid two" style={{ marginTop: 22 }}>
        {tab === "spending" && <Card title="Spending limits (per month)" id="spending">
          <table><tbody>{s.limits.map((l) => (
            <tr key={l.provider}><td>{l.provider}</td><td>
              <form action={updateLimit} className="row"><input type="hidden" name="provider" value={l.provider} />
                $<input type="number" name="limit" min={0} max={10000} step="1" defaultValue={l.monthly_limit_usd} /><button>Save</button></form>
              {l.daily_free_calls !== null && <span className="muted small">free sandbox calls: {l.daily_free_calls}/day</span>}</td></tr>))}</tbody></table>
          <p className="muted small">Every external call is checked against these limits first. At $0 nothing billable can run. Dealership research uses only free sources and costs $0.</p>
        </Card>}

        {((tab === "advanced" && !v2) || (tab === "system" && v2)) && <><Card title="Workflow test records">
          <p className="small">Creates a clearly marked TEST dealership with simulated research, to walk through the whole workflow (prospect → client → gallery → simulated processing → review → download → delivery → invoice). Test records are kept out of Discover, Prospects, Clients, Home and Business.</p>
          <div className="row"><form action={createTestDealership}><button>Create a test dealership</button></form>
            <a href="/prospects?test=1">Test prospects</a> · <a href="/clients?test=1">Test clients</a></div>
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


        <Card title="Background jobs" right={<form action={runSelfTest}><button>Run self-test</button></form>}>
          <p className="small">{s.jobs.queued} queued · {s.jobs.running} running · {s.jobs.succeeded} done · {s.jobs.failed} failed</p>
          <p className="muted small">Jobs are stored in the database, retried safely and resumed after a restart. Business work (research, imports) runs in its own lane, separate from photography.</p>
          <p className="small"><a href="/api/system/diagnostics">Diagnostics (technical)</a></p>
        </Card></>}

        {tab === "storage" && <><Card title="Storage and backups" id="storage" right={s.dbMode === "embedded" ? <form action={backupNow}><button>Back up now</button></form> : null}>
          <p className="small">Database: <b>{s.dbMode === "postgres" ? "Supabase (Postgres)" : "local, on this PC"}</b></p>
          <p className="small">Data folder: <code>{s.dataDir}</code></p>
          {s.dbMode === "embedded" && (s.backups.length ? <ul className="small">{s.backups.map((b) => <li key={b}>{b}</li>)}</ul> : <Empty>No backups yet.</Empty>)}
        </Card>

        <Card title="Import from the original AutoStudio" id="migration" right={<form action={importFromOriginal}><button className="primary">{imp ? "Import again (adds only what is new)" : "Import dealerships and research"}</button></form>}>
          {sp.import_error && <p className="small"><Badge tone="bad">Import failed</Badge> {sp.import_error}. Nothing was changed.</p>}
          <p className="small muted">Copies the original AutoStudio database into this app&apos;s data folder and reads the copy. The original app and its files are never changed. Dealerships already here are matched by website and never overwritten; running it again only adds what is new.</p>
          {imp ? (<>
            <p className="small">Last import {new Date(imp.at).toLocaleString()}: {imp.dealerships.inserted} dealerships added, {imp.dealerships.merged} merged with existing records, {imp.dealerships.unchanged} already up to date · {imp.listings.inserted} website listings added ({imp.listings.existing} already here) · {imp.feedback.inserted} likes and saves · {imp.searches.inserted} past searches.</p>
            <p className="small">Verification: {imp.verification.checked} of {imp.source.dealerships} original dealerships present · {imp.verification.mismatches.length} field differences · {imp.verification.duplicateDomains} duplicate websites · {imp.verification.countsMatch ? <Badge tone="ok">verified</Badge> : <Badge tone="warn">check the report</Badge>}</p>
          </>) : <Empty>Not imported yet.</Empty>}
        </Card></>}
      </div>
    </Page>
  );
}

function ResearchCard({ r, runs }: { r: ResearchSettings; runs: Array<{ region: string; status: string; added: number | null; created_at: string; provider: string | null }> }) {
  return (
    <Card title="Dealership research" id="research" right={r.discovery ? <Badge tone="warn">Ongoing discovery ON</Badge> : <Badge>Ongoing discovery off</Badge>}>
      <form action={saveResearchPrefs} className="stack">
        <label className="small"><input type="checkbox" name="website_checks" defaultChecked={r.website_checks} /> <b>Website checks</b>: when you save a dealership (and when its information is older than the refresh period), read its public website to confirm contact details, count inventory and measure listing photos. robots.txt and the terms of use are checked first; sites that forbid automated access, CAPTCHAs and logins are never bypassed. At most one request every 2 seconds per site, 40 per site.</label>
        <label className="small"><input type="checkbox" name="verify_plan" defaultChecked={r.verify_plan} /> <b>Work through existing dealerships</b>: verify Strong, then Potential, then Awaiting verification, up to the daily limit below (needs website checks on).</label>
        <label className="small"><input type="checkbox" name="discovery" defaultChecked={r.discovery} /> <b>Ongoing nationwide discovery</b>: find new independent used-car dealerships on OpenStreetMap (free), a few regions a day, least recently searched first. New dealerships appear in Discover; website checks (if on) then measure them.</label>
        <div className="row">
          <label className="small">Regions per day<br /><input type="number" name="regions_per_day" min={0} max={20} defaultValue={r.regions_per_day} /></label>
          <label className="small">New dealerships per region<br /><input type="number" name="per_region" min={1} max={50} defaultValue={r.per_region} /></label>
          <label className="small">Website checks per day<br /><input type="number" name="sites_per_day" min={0} max={200} defaultValue={r.sites_per_day} /></label>
          <label className="small">Refresh information older than (days)<br /><input type="number" name="refresh_days" min={7} max={365} defaultValue={r.refresh_days} /></label>
          <label className="small">Only these states (blank = nationwide)<br /><input type="text" name="states" defaultValue={r.states.join(", ")} placeholder="e.g. NJ, PA, NY" style={{ width: 180 }} /></label>
        </div>
        <div><button className="primary">Save research preferences</button></div>
      </form>
      <p className="small muted">Cost: $0 (OpenStreetMap and the dealers&apos; public websites; photo measurement runs on this PC). Nothing is ever sent to a dealership.</p>
      {runs.length > 0 && <><h3>Recent searches</h3><ul className="small plain">{runs.map((x, i) => <li key={i}>{new Date(x.created_at).toLocaleDateString()} · {x.region} · {x.status}{x.added ? ` · ${x.added} added` : ""}</li>)}</ul></>}
    </Card>
  );
}

async function AutoLearnCard() {
  const { evaluate, PROFILE, PROFILE_LABELS } = await import("@/lib/autolearn");
  const ev = await evaluate(await db());
  const pct = (a: { auc: number; low: number; high: number } | null) => (a ? `${Math.round(a.auc * 100)}% (${Math.round(a.low * 100)}–${Math.round(a.high * 100)}%)` : "—");
  const label = (k: string) => PROFILE_LABELS[k] ?? k.replace(/^tag:/, "").replace(/_/g, " ");
  return (
    <Card title="AutoLearn: does it put the right dealerships first?" id="autolearn">
      <p className="small"><b>{ev.verdict}</b></p>
      <p className="small muted">Tested on {ev.n} dealerships you decided on ({ev.saved} saved or liked, {ev.rejected} rejected or passed). Each one is scored using only your other decisions (leave-one-out). The figure is how often a saved dealership ranks above a rejected one: 50% is chance, 100% perfect; the range is a 95% interval.</p>
      <table className="list small"><tbody>
        <tr><td>Your stated profile alone</td><td>{pct(ev.profile)}</td></tr>
        <tr><td>Learned from your decisions alone</td><td>{pct(ev.learned)}</td></tr>
        <tr><td>Profile + learned</td><td>{pct(ev.combined)}</td></tr>
        <tr><td className="muted">For comparison: the evidence score</td><td className="muted">{pct(ev.evidence)}</td></tr>
        {ev.topHalf != null && <tr><td>Saved, among the top half by profile + learned</td><td>{Math.round(ev.topHalf * 100)}% vs {Math.round((ev.bottomHalf ?? 0) * 100)}% in the bottom half</td></tr>}
      </tbody></table>
      <p className="small muted">Your profile: {Object.entries(PROFILE).map(([k, v]) => `${v > 0 ? "+" : "−"} ${label(k)}`).join(" · ")}.</p>
      {ev.weights.length > 0 && <p className="small muted">What your decisions lean towards: {ev.weights.filter(([k, v]) => Math.abs(v) >= 0.3 && !k.startsWith("state:")).slice(0, 8).map(([k, v]) => `${v > 0 ? "more" : "less"} ${label(k)}`).join(" · ") || "nothing clear yet"}.</p>}
      <p className="small muted">Your Visual Review decisions are added automatically. AutoLearn only changes the order; it never qualifies or rejects a dealership.</p>
    </Card>);
}

async function ProductionCard({ msg }: { msg?: string }) {
  const { reloadEnvValue } = await import("@/lib/secrets-store");
  reloadEnvValue("PHOTOROOM_PRODUCTION_KEY");
  const { productionPlan, productionCallsThisMonth } = await import("@/lib/photo/production");
  const d = await db();
  const key = isSet("PHOTOROOM_PRODUCTION_KEY");
  const plan = await productionPlan(d);
  const used = await productionCallsThisMonth(d);
  const last = (await d.query<{ value: { plan: string | null; available: number | null; subscription: number | null; at: string } }>("SELECT value FROM app_settings WHERE key = 'photoroom_production_last'"))[0]?.value;
  const st = await liveState(d);
  return (
    <Card id="production" title="Paid production (Photoroom Plus)" right={plan ? <Badge tone="info">ready: each batch needs your approval</Badge> : <Badge tone="ok">paid processing OFF</Badge>}>
      <ol className="small">
        <li>Save your paid Photoroom key here. It is stored only on this PC and never shown again.</li>
        <li>Check the account (this reads your plan and remaining images; it uses no image).</li>
        <li>Confirm the subscription you bought. Every paid call is compared with it: a different plan, a larger allocation (an upgrade) or too few images stops processing.</li>
        <li>Approve each paid batch yourself. Its page shows the maximum number of calls; it can never use more, never retries and never sends a photo twice.</li>
      </ol>
      {msg === "saved" && <p className="small"><Badge tone="ok">Saved</Badge> Key saved on this computer. Paid processing is still off.</p>}
      {msg === "removed" && <p className="small"><Badge>Removed</Badge> Key removed; paid processing is off.</p>}
      {msg === "checked" && <p className="small"><Badge tone="ok">Checked</Badge> Read from Photoroom (no image used).</p>}
      {msg === "confirmed" && <p className="small"><Badge tone="ok">Confirmed</Badge> Paid batches can now be approved one by one.</p>}
      {msg === "off" && <p className="small"><Badge>Off</Badge> Paid processing switched off.</p>}
      {msg && !["saved", "removed", "checked", "confirmed", "off"].includes(msg) && <p className="small"><Badge tone="bad">Problem</Badge> {msg}</p>}
      {!key ? (
        <form action={saveProductionKey} autoComplete="off">
          <label className="small" htmlFor="prodkey">Paste your paid Photoroom API key (from the API dashboard of the team with the Plus plan)</label>
          <div className="row" style={{ marginTop: 4 }}>
            <input id="prodkey" type="password" name="key" required autoComplete="new-password" spellCheck={false} placeholder="production key" style={{ width: 280 }} />
            <button className="primary">Save production key</button>
          </div>
          <p className="small muted">Saved only in .env.local on this computer; never shown, logged or uploaded to GitHub. Your sandbox key and sandbox batches stay separate.</p>
        </form>
      ) : (<>
        <div className="row"><span className="small">Production key stored on this computer (hidden).</span>
          <form action={checkProductionAccount}><button>Check account</button></form>
          <form action={removeProductionKey}><button>Remove key</button></form></div>
        {last && <p className="small">Last check {new Date(last.at).toLocaleString()}: plan <b>{last.plan ?? "not reported"}</b>, <b>{last.available ?? "?"}</b> of {last.subscription ?? "?"} images left.</p>}
        {plan ? (<>
          <p className="small"><b>Confirmed:</b> {plan.attestation} Your monthly maximum here: <b>{plan.monthly_max_calls}</b> calls ({used} used this month).
            {st?.armed_batch_id ? <> <Badge tone="warn">a paid batch is running</Badge></> : null}</p>
          <form action={disableProduction}><button>Switch paid processing off</button></form>
        </>) : last?.plan ? (
          <form action={confirmProductionPlan} className="stack">
            <div className="row small"><label>Monthly price you pay ($) <input name="price" type="number" step="0.01" min="1" defaultValue={100} style={{ width: 90 }} /></label>
              <label>Monthly maximum in AutoStudio (calls) <input name="monthly_max" type="number" min="1" max={last.subscription ?? 1000} defaultValue={last.subscription ?? 1000} style={{ width: 90 }} /></label></div>
            <label className="row small"><input type="checkbox" name="bought" required /> I bought the Photoroom {last.plan} API plan with {last.subscription} images per period myself.</label>
            <label className="row small"><input type="checkbox" name="no_auto" required /> I checked the Photoroom dashboard: no automatic upgrade, top-up or extra usage is switched on.</label>
            <div><button className="primary">Confirm subscription</button></div>
          </form>
        ) : <p className="small muted">Check the account first; the confirmation uses Photoroom&apos;s own answer.</p>}
      </>)}
    </Card>);
}
