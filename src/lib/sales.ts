// Sales package for a prospect: pricing estimate, call script, email draft and follow-up plan. Ported from the
// original AutoStudio's pricing and sales modules. Built only from recorded facts; anything unverified is labelled,
// and nothing is ever sent or called automatically.
import type { Db } from "@/lib/db";
import { TAG_LABELS } from "@/lib/discover";

export const DEFAULT_PRICING = {
  intro_vehicles: 10, intro_price: 100, price_per_vehicle: 15, photos_included: 20, extra_photo_price: 2,
  monthly_price: 149, monthly_vehicle_allowance: 12, monthly_extra_vehicle: 12, monthly_turnover: 0.6, avg_exterior_photos: 6,
};
export const DEFAULT_BUSINESS = { your_name: "", business_name: "", your_phone: "", your_email: "", turnaround: "" };   // left empty until turnaround is measured: nothing unvalidated is promised
export type Pricing = typeof DEFAULT_PRICING;
export type Business = typeof DEFAULT_BUSINESS;

export async function getSetting<T extends object>(db: Db, key: string, dflt: T): Promise<T> {
  const r = await db.query<{ value: Partial<T> }>("SELECT value FROM app_settings WHERE key = $1", [key]);
  return { ...dflt, ...(r[0]?.value ?? {}) };
}
export async function putSetting(db: Db, key: string, value: object) {
  await db.query("INSERT INTO app_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = now()", [key, JSON.stringify(value)]);
}

export function quote(vehicles: number | null, s: Pricing) {
  const v = Math.max(0, Math.round(vehicles ?? 0));
  const per = s.price_per_vehicle + Math.max(0, s.avg_exterior_photos - s.photos_included) * s.extra_photo_price;
  const full = !v ? 0 : v <= s.intro_vehicles ? s.intro_price : s.intro_price + (v - s.intro_vehicles) * per;
  const arrivals = Math.round(v * s.monthly_turnover);
  const monthly = s.monthly_price + Math.max(0, arrivals - s.monthly_vehicle_allowance) * s.monthly_extra_vehicle;
  return {
    vehicles: v, perVehicle: per, full, arrivals, monthly,
    lines: v ? [
      `First ${Math.min(v, s.intro_vehicles)} vehicles (intro offer): $${s.intro_price}`,
      ...(v > s.intro_vehicles ? [`Remaining ${v - s.intro_vehicles} vehicles × $${per.toFixed(2)} = $${((v - s.intro_vehicles) * per).toLocaleString()}`] : []),
      `Full inventory: $${full.toLocaleString()}`,
      `Recurring: about $${monthly.toFixed(0)}/month for about ${arrivals} new arrivals (estimate: ${Math.round(s.monthly_turnover * 100)}% turnover)`,
    ] : ["Inventory size unknown: confirm it on the call before quoting."],
  };
}

interface Dealer { name: string; city: string | null; state: string | null; phone: string | null; phone_verified: boolean; decision_maker: string | null;
  decision_maker_title: string | null; inventory_size: number | null; photo_assessment: { evidence?: string[]; measured_tags?: string[]; visual_class?: string; clutter_method?: string } | null;
  research: { photo_problem_tags?: string[]; photo_observations?: string[] } | null }

/** Measured problems (verified) first, then research notes (unverified). */
export function problemFacts(d: Dealer): Array<{ text: string; verified: boolean }> {
  const out: Array<{ text: string; verified: boolean }> = [];
  for (const e of d.photo_assessment?.evidence ?? []) out.push({ text: e, verified: true });
  for (const t of d.research?.photo_problem_tags ?? []) if (TAG_LABELS[t]) out.push({ text: TAG_LABELS[t], verified: false });
  for (const o of d.research?.photo_observations ?? []) out.push({ text: o, verified: false });
  return out.filter((x, i) => out.findIndex((y) => y.text === x.text) === i);
}

export function salesPackage(d: Dealer, b: Business, s: Pricing, portfolioReady: boolean, today = new Date()) {
  const me = b.your_name || "[YOUR NAME]";
  const meLine = b.business_name ? `${me} with ${b.business_name}` : me;
  const contact = b.your_email || "[YOUR EMAIL]";
  const dm = d.decision_maker?.split(/\s+/)[0] ?? null;
  const area = d.city || d.state || "your area";
  const verified = problemFacts(d).filter((p) => p.verified).map((p) => p.text);
  // only your own look at their photos (Visual Review) is stated as an observation; older automatic measurements are not
  const vc = d.photo_assessment?.visual_class;
  const prob = vc === "busy" ? "Looking at your online listings, a lot of your cars are photographed with busy backgrounds behind them"
    : vc === "mixed" ? "Looking at your online listings, your cars are shown against a mix of different backgrounds"
    : "I took a look at how your cars are presented online";
  void verified;
  const q = quote(d.inventory_size, s);
  const script = `CALL – ${d.name}
Number: ${d.phone ?? "[no number found]"}${d.phone && !d.phone_verified ? "  (not verified – confirm first)" : ""}
Ask for: ${d.decision_maker ?? "the owner or the person who handles online listings"}${d.decision_maker_title ? ` (${d.decision_maker_title})` : ""}

1. Opener
"${dm ? `Hi, is this ${dm}? ` : "Hi, "}${dm ? "This" : "this"} is ${meLine}. I'll be quick. I help independent dealers in ${area} make their online inventory photos look professional."

2. Reason for the call
"${prob}. I put cars like yours on a clean, consistent background. The car itself isn't changed at all, not even a scratch or a sticker. Only the background behind it is replaced."

3. The ask
"Would you be OK with me making a free sample from the photos of one of your cars? Or you could email me the photos of any car you choose at ${contact}."
   If yes: "Could you send a one-line email to ${contact} saying it's OK to use those photos? I like to have it in writing. ${b.turnaround ? `You'll have it back within ${b.turnaround}.` : "I'll send it back as soon as it's ready."}"
   → Record the permission on this prospect's page.

4. If they ask about price
"The first sample is free. After that, your first ${s.intro_vehicles} vehicles are $${s.intro_price} in total, then $${s.price_per_vehicle} per vehicle. New arrivals are $${s.monthly_price}/month for up to ${s.monthly_vehicle_allowance} vehicles.${q.vehicles ? ` Your current inventory would come to about $${q.full.toLocaleString()}.` : ""}" (Suggested starting prices – adjust before you quote.)

5. Objections
- "We already have someone who takes photos." → "Perfect, I work from their photos and just make every background consistent. The sample's free, so you can compare."
- "Is this AI? Will it change the car?" → "The car is never redrawn. Only the background behind it is replaced, and every photo is checked before you get it."
- "Just send me something." → "Happy to. What's the best email? I'll include a before-and-after."
- "Not interested." → "No problem. Mind if I email one before-and-after so you have it if anything changes?"

6. Voicemail (under 25 seconds)
"Hi${dm ? ` ${dm}` : ""}, this is ${meLine}. I make independent dealers' online photos look studio-quality without changing the car itself. I'd like to make a free sample of one of your cars. I'll send a short email too. My number is ${b.your_phone || "[YOUR PHONE]"}. Thanks."`;
  const subject = `Free studio-background sample for ${d.name}`;
  const email = `Hi ${dm ?? "there"},

${prob}. I help independent dealers put their cars on a clean, consistent background, without changing anything on the car itself. Every scratch, badge and sticker stays exactly as photographed.

I'd like to make you a free sample. Could I use the photos of one of the cars from your listings? Or reply with the photos of any car you choose.

A one-line "yes, go ahead" reply is all I need. ${b.turnaround ? `You'll have the before-and-after within ${b.turnaround}.` : "I'll send you the before-and-after as soon as it's ready."}${portfolioReady ? "\n\nI've included a few examples from other vehicles so you can see the style (they're not from your lot)." : ""}

${[me, b.business_name, b.your_phone, b.your_email].filter(Boolean).join("\n")}`;
  const day = (n: number) => { const x = new Date(today); x.setDate(x.getDate() + n); while ([0, 6].includes(x.getDay())) x.setDate(x.getDate() + 1); return x.toISOString().slice(0, 10); };
  const followUp = [
    { date: day(0), action: "Call using the script; leave the voicemail if no answer. Send the email the same day." },
    { date: day(2), action: "Second call at a different time of day (late morning is usually best)." },
    { date: day(5), action: "Short follow-up email: \"Just checking you saw the sample offer.\"" },
    { date: day(9), action: "Third call. Ask for the best time to reach the decision-maker." },
    { date: day(16), action: "Final polite check-in, then mark Not interested or Follow-up needed." },
  ];
  const warnings = [
    ...(!b.your_name || !b.your_email ? ["Add your name, phone and email in Settings → Business so they appear in the script and email."] : []),
    ...(!verified.length ? ["No measured photo problems yet: the script stays general. Look at their listings yourself before calling."] : []),
    ...(d.phone && !d.phone_verified ? ["The phone number is not verified on the dealer's own website."] : []),
  ];
  return { script, subject, email, followUp, quote: q, warnings };
}
