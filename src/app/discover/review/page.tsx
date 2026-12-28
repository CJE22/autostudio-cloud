import Link from "next/link";
import { db } from "@/lib/db";
import { ACCESS_LABELS, inventoryKind, TIERS } from "@/lib/discover";
import { PHOTO_CLASSES, reviewQueue } from "@/lib/visual-review";
import { recordVisualReview } from "../../actions";
import { Badge, Card, Empty, Page } from "../../ui";
import Keys from "./keys";

type X = Record<string, unknown>;
const date = (v: unknown) => (v ? new Date(String(v)).toLocaleDateString() : null);

export default async function VisualReview({ searchParams }: { searchParams: Promise<{ tier?: string; maybe?: string }> }) {
  const sp = await searchParams;
  const q = await reviewQueue(await db(), { tier: sp.tier, maybe: sp.maybe === "1" });
  const d = q.d as (X & { id: string; name: string }) | undefined;
  const tierLabel = Object.fromEntries(TIERS.map(([k, l]) => [k, l]));
  const qs = (o: Record<string, string>) => "?" + new URLSearchParams(Object.entries({ ...sp, ...o }).filter(([, v]) => v) as [string, string][]);
  return (
    <Page title="Visual review" sub="Look at a dealership's listing photos, judge them, decide. The next one opens straight away.">
      <div className="row small" style={{ marginBottom: 10 }}>
        <Link href="/discover">← Discover</Link>
        <span className="tabs" style={{ margin: 0 }}>
          <Link href={qs({ tier: "", maybe: "" })} className={!sp.tier && !sp.maybe ? "active" : ""}>Best first</Link>
          {TIERS.slice(0, 3).map(([k, l]) => <Link key={k} href={qs({ tier: k, maybe: "" })} className={sp.tier === k ? "active" : ""}>{l}</Link>)}
          <Link href={qs({ maybe: "1", tier: "" })} className={sp.maybe === "1" ? "active" : ""}>Maybes</Link>
        </span>
        <span className="muted">{q.remaining} ready · {q.waiting} waiting for website verification{q.medianMs ? ` · your median ${Math.round(q.medianMs / 1000)} s per dealership (last ${q.reviewed})` : ""}</span>
      </div>
      {!d ? <Card><Empty>{sp.maybe ? "No maybes left." : "Nothing ready to review here. Dealerships appear once their website has been verified and listing photos are available."}</Empty></Card> : (() => {
        const inv = inventoryKind(d.inventory_size as number | null, d.inventory_source as string | null);
        const pa = (d.photo_assessment ?? {}) as { photo_source?: { best_width?: number; measured_at?: string }; cluttered_fraction?: number; clutter_method?: string; visual_checked_at?: string };
        const acc = ACCESS_LABELS[String(d.access_status ?? "unknown")] ?? ACCESS_LABELS.unknown;
        const reasons = ((d.recommendation as { reasons?: string[] })?.reasons ?? []).slice(0, 4);
        return (
          <Card>
            <Keys />
            <div className="dhead">
              <div><Link href={`/prospects/${d.id}`} className="dname" target="_blank">{d.name}</Link> <Badge tone={d.tier === "strong" ? "ok" : d.tier === "potential" ? "info" : "warn"}>{tierLabel[String(d.tier)]}</Badge>
                <div className="small muted">{[d.city, d.state].filter(Boolean).join(", ")}{d.website ? <> · <a href={String(d.website)} target="_blank" rel="noreferrer noopener">{String(d.website).replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")}</a></> : null}</div></div>
            </div>
            <div className="dfacts small">
              <span><b>Inventory</b> {inv === "counted" ? <>{String(d.inventory_size)} <Badge tone="info">counted</Badge></> : inv === "estimate" ? <>~{String(d.inventory_size)} <Badge>estimate</Badge></> : <span className="muted">unknown</span>}</span>
              <span><b>Original photos</b> {pa.photo_source?.best_width ? `${pa.photo_source.best_width} px` : <span className="muted">size unknown</span>}</span>
              <span><b>Phone</b> {d.phone ? <>{String(d.phone)} {d.phone_verified ? <Badge tone="ok">on their site</Badge> : <Badge>unverified</Badge>}</> : <span className="muted">none found</span>}</span>
              <span><Badge tone={acc.tone}>{acc.label}</Badge> <span className="muted">{d.verified_at ? `verified ${date(d.verified_at)}` : `information from ${date(d.researched_at) ?? "an unknown date"}`}</span></span>
            </div>
            {d.passed_at ? <p className="small"><Badge tone="warn">back for another look</Badge> You passed on this on {date(d.passed_at)}. New since then: {String((d.inventory_flag as { note?: string; from?: number; to?: number } | null)?.from ?? "?")} → {String((d.inventory_flag as { to?: number } | null)?.to ?? "?")} vehicles. {(d.inventory_flag as { note?: string } | null)?.note}</p> : null}
            <p className="small muted">Earlier photography assessment: {pa.cluttered_fraction != null ? `${Math.round(pa.cluttered_fraction * 100)}% busy backgrounds (${pa.clutter_method === "visual" ? `your check, ${date(pa.visual_checked_at)}` : `original AutoStudio, ${date(d.researched_at) ?? "date unknown"}; not re-checked`})` : "none"}.{reasons.length ? ` Why it may be a good prospect: ${reasons.join(" · ")}.` : ""}</p>
            <div className="vr-photos">{q.photos.map((p, i) => <a key={i} href={p.listing_url ?? "#"} target="_blank" rel="noreferrer noopener"><img loading="lazy" decoding="async" src={p.url} alt={p.title ?? "listing photo"} referrerPolicy="no-referrer" /></a>)}</div>
            <p className="small muted">Photos load from the dealer&apos;s website in your browser, as if you visited it. Nothing is downloaded or stored.</p>
            <form id="vr" action={recordVisualReview} className="stack">
              <input type="hidden" name="id" value={d.id} /><input type="hidden" name="opened_at" value={Date.now()} /><input type="hidden" name="photos_shown" value={q.photos.length} />
              {sp.tier && <input type="hidden" name="tier" value={sp.tier} />}{sp.maybe && <input type="hidden" name="maybe" value="1" />}
              <div className="row vr-classes">{PHOTO_CLASSES.map(([k, l], i) => <label key={k} className="vr-class"><input type="radio" name="photo_class" value={k} /> <span>{i + 1}. {l}</span></label>)}</div>
              <div className="row"><button name="decision" value="save" className="primary">Save prospect (S)</button><button name="decision" value="maybe">Maybe (M)</button><button name="decision" value="pass">Pass (P)</button>
                <span className="small muted">Keys: 1–4 photography, then S, M or P.</span></div>
            </form>
          </Card>);
      })()}
    </Page>
  );
}
