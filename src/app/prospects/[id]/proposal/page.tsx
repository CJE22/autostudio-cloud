import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { DEFAULT_BUSINESS, DEFAULT_PRICING, getSetting, quote } from "@/lib/sales";
import { SIMPLE_BACKGROUNDS } from "@/lib/jobs/photo-handlers";
import { markProposalSent } from "../../../actions";
import { Badge, usd } from "../../../ui";
import PrintButton from "./print";

/** A one-page proposal you can print to PDF and send yourself. Prices come from Settings → Business. */
export default async function Proposal({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ vehicles?: string }> }) {
  const { id } = await params; const sp = await searchParams;
  const d = await db();
  const [x] = await d.query<{ name: string; city: string | null; state: string | null; inventory_size: number | null; decision_maker: string | null; is_test: boolean }>(
    "SELECT name, city, state, inventory_size, decision_maker, is_test FROM dealerships WHERE id = $1", [id]);
  if (!x) notFound();
  const [b, p] = await Promise.all([getSetting(d, "business", DEFAULT_BUSINESS), getSetting(d, "pricing", DEFAULT_PRICING)]);
  const vehicles = Number(sp.vehicles) > 0 ? Math.round(Number(sp.vehicles)) : x.inventory_size;
  const q = quote(vehicles, p);
  const today = new Date(); const valid = new Date(today); valid.setDate(valid.getDate() + 30);
  return (
    <div className="proposal">
      <div className="noprint row" style={{ marginBottom: 16 }}>
        <Link href={`/prospects/${id}`}>← Back to {x.name}</Link>
        <form method="get" className="row"><label className="small">Vehicles <input type="number" name="vehicles" defaultValue={vehicles ?? ""} min={1} style={{ width: 80 }} /></label><button>Update</button></form>
        <PrintButton />
        <form action={markProposalSent}><input type="hidden" name="id" value={id} /><input type="hidden" name="amount" value={q.full} /><button className="primary">I sent it: mark proposal sent</button></form>
        {x.is_test && <Badge tone="warn">TEST RECORD</Badge>}
      </div>
      {(!b.business_name || !b.your_name) && <p className="noprint small"><Badge tone="warn">note</Badge> Add your name and business details in Settings → Business; they appear on the proposal.</p>}
      <header><h1>{b.business_name || "[Your business name]"}</h1><p className="muted">{[b.your_name, b.your_phone, b.your_email].filter(Boolean).join(" · ") || "[Your contact details]"}</p></header>
      <h2>Photography proposal for {x.name}</h2>
      <p className="muted">{[x.city, x.state].filter(Boolean).join(", ")} · {today.toLocaleDateString()} · valid until {valid.toLocaleDateString()}</p>
      {x.decision_maker && <p>Prepared for {x.decision_maker}</p>}
      <h3>What you get</h3>
      <ul>
        <li>Every exterior vehicle photo placed on a clean, consistent studio background ({Object.values(SIMPLE_BACKGROUNDS).map((s) => s.name.toLowerCase()).join(", ")}, or your choice).</li>
        <li>The vehicle itself is never altered: paint, wheels, badges, stickers, scratches and damage stay exactly as photographed. Only the background is replaced.</li>
        <li>Every photo is checked by hand before delivery; interiors are delivered unchanged unless agreed otherwise.</li>
        <li>Delivered as a download within {b.turnaround}, named and ready to upload to your website and listing sites.</li>
      </ul>
      <h3>Price</h3>
      <table><tbody>{q.lines.filter((l) => !l.startsWith("Recurring") && !l.startsWith("Full inventory")).map((l) => <tr key={l}><td>{l}</td></tr>)}</tbody></table>
      {q.vehicles > 0 && <p><b>Total for {q.vehicles} vehicles: {usd(q.full)}</b></p>}
      <p>New arrivals afterwards: {usd(p.monthly_price)} per month including up to {p.monthly_vehicle_allowance} vehicles, then {usd(p.monthly_extra_vehicle)} per extra vehicle.</p>
      <h3>Next step</h3>
      <p>Reply to approve, or send the photos of any car for a free sample first.</p>
    </div>
  );
}
