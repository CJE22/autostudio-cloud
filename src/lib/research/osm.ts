// Free dealership discovery from OpenStreetMap (ported from the original AutoStudio). Usage policies respected:
// identifying User-Agent, at most 1 request per second, results cached for 24 h, failing servers rested 30 min
// (24 h if blocked). Every lead links to the OpenStreetMap record it came from. Data (c) OpenStreetMap contributors, ODbL.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { dataDir } from "@/lib/env";

const NOMINATIM = "https://nominatim.openstreetmap.org/search";
const OVERPASS = ["https://overpass-api.de/api/interpreter", "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
  "https://overpass.private.coffee/api/interpreter", "https://overpass.kumi.systems/api/interpreter"];
const rest = new Map<string, number>();
let last = 0;
const MAKES = ["acura", "alfa romeo", "audi", "bmw", "buick", "cadillac", "chevrolet", "chevy", "chrysler", "dodge", "fiat", "ford", "genesis", "gmc", "honda", "hyundai",
  "infiniti", "jaguar", "jeep", "kia", "land rover", "lexus", "lincoln", "lucid", "maserati", "mazda", "mercedes", "mini", "mitsubishi", "nissan", "polestar", "porsche",
  "ram", "rivian", "subaru", "tesla", "toyota", "volkswagen", "vw", "volvo"];
const CHAINS = ["carmax", "carvana", "enterprise car sales", "autonation", "drivetime", "hertz car sales", "echopark", "vroom", "america's car-mart", "car-mart",
  "carshop", "off lease only", "auto nation"];
const NON_CAR = /motorcycle|powersport|harley|yamaha|kawasaki|\brv\b|camper|marine|boat|trailer|golf cart|scooter|atv/i;

export type OsmEl = { type: string; id: number; tags: Record<string, string> };
export type Http = (url: string, init?: RequestInit) => Promise<Response>;

function cacheFile(k: string) { const d = path.join(dataDir(), "cache"); fs.mkdirSync(d, { recursive: true }); return path.join(d, `${k}_${crypto.createHash("sha1").update(k).digest("hex").slice(0, 16)}.json`); }
async function getJson(f: Http, ua: string, url: string, body?: string) {
  const wait = 1100 - (Date.now() - last); if (wait > 0) await new Promise((r) => setTimeout(r, wait)); last = Date.now();
  const r = await f(url, { method: body ? "POST" : "GET", body, headers: { "User-Agent": ua, Accept: "application/json", ...(body ? { "Content-Type": "application/x-www-form-urlencoded" } : {}) }, signal: AbortSignal.timeout(150_000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

export function normDomain(url: string | null | undefined): string | null {
  if (!url) return null;
  try { return new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).host.toLowerCase().replace(/^www\d?\./, "") || null; } catch { return null; }
}

export async function geocode(f: Http, ua: string, area: string) {
  const key = cacheFile(`geo_${area.toLowerCase()}`);
  if (fs.existsSync(key)) return JSON.parse(fs.readFileSync(key, "utf8"));
  const res = await getJson(f, ua, `${NOMINATIM}?${new URLSearchParams({ q: area, format: "jsonv2", limit: "5", countrycodes: "us" })}`) as Array<Record<string, unknown>>;
  if (!res.length) throw new Error(`Couldn't find the place "${area}".`);
  const p = res[0];
  const out = { osm_type: p.osm_type, osm_id: p.osm_id, lat: p.lat, lon: p.lon, display_name: p.display_name, addresstype: p.addresstype, boundingbox: p.boundingbox };
  fs.writeFileSync(key, JSON.stringify(out));
  return out as { osm_type: string; osm_id: number; lat: string; lon: string; display_name: string; addresstype: string; boundingbox: string[] };
}

export async function overpassDealers(f: Http, ua: string, g: { osm_type: string; osm_id: number; lat: string; lon: string }) {
  const id = Number(g.osm_id);
  const [pre, flt] = g.osm_type === "relation" ? [`area(id:${3600000000 + id})->.a;`, "(area.a)"] : g.osm_type === "way" ? [`area(id:${2400000000 + id})->.a;`, "(area.a)"] : ["", `(around:25000,${g.lat},${g.lon})`];
  const q = `[out:json][timeout:120];${pre}nwr["shop"="car"]${flt};out tags center 800;`;
  const key = cacheFile(`ovp_${q}`);
  if (fs.existsSync(key) && Date.now() - fs.statSync(key).mtimeMs < 86400_000) { const d = JSON.parse(fs.readFileSync(key, "utf8")); return { els: d.elements as OsmEl[], server: `${d._server} (cached today)` }; }
  const errors: string[] = [];
  for (const url of OVERPASS) {
    const h = new URL(url).host;
    if ((rest.get(url) ?? 0) > Date.now()) { errors.push(`${h}: resting after an earlier failure`); continue; }
    try {
      const d = await getJson(f, ua, url, new URLSearchParams({ data: q }).toString()) as { elements?: OsmEl[]; remark?: string };
      if (!d.elements || /error|timed out|out of memory|banned/i.test(String(d.remark ?? ""))) throw new Error(String(d.remark ?? "no data in answer").slice(0, 160));
      fs.writeFileSync(key, JSON.stringify({ ...d, _server: h }));
      return { els: d.elements, server: h };
    } catch (e) { const m = e instanceof Error ? e.message : String(e); rest.set(url, Date.now() + (/banned|403|429/i.test(m) ? 86400_000 : 1800_000)); errors.push(`${h}: ${m.slice(0, 160)}`); }
  }
  throw new Error("All OpenStreetMap Overpass servers failed: " + errors.join("; "));
}

export async function nominatimDealers(f: Http, ua: string, area: string, bb?: string[]): Promise<OsmEl[]> {
  const out: OsmEl[] = []; const seen = new Set<string>();
  for (const phrase of ["used car dealer", "car dealer", "auto sales"]) {
    const p: Record<string, string> = { q: `${phrase} in ${area}`, format: "jsonv2", limit: "50", countrycodes: "us", extratags: "1", addressdetails: "1" };
    if (bb) Object.assign(p, { viewbox: `${bb[2]},${bb[1]},${bb[3]},${bb[0]}`, bounded: "1" });
    const res = await getJson(f, ua, `${NOMINATIM}?${new URLSearchParams(p)}`) as Array<Record<string, unknown>>;
    for (const r of res) {
      const k = `${r.osm_type}/${r.osm_id}`; if (seen.has(k) || r.category !== "shop" || r.type !== "car") continue; seen.add(k);
      const ad = (r.address ?? {}) as Record<string, string>, ex = (r.extratags ?? {}) as Record<string, string>;
      const tags: Record<string, string> = { ...ex, name: String(r.name ?? ex.name ?? ""), "addr:street": ad.road, "addr:housenumber": ad.house_number,
        "addr:city": ad.city ?? ad.town ?? ad.village, "addr:postcode": ad.postcode, "addr:state": (ad["ISO3166-2-lvl4"] ?? "").replace("US-", "") || ad.state };
      out.push({ type: String(r.osm_type), id: Number(r.osm_id), tags: Object.fromEntries(Object.entries(tags).filter(([, v]) => v)) });
    }
  }
  return out;
}

/** Keeps likely independent used-car dealers with a website; returns why anything was skipped. */
export function classify(el: OsmEl): { keep: boolean; why: string; priority: number } {
  const t = el.tags; const name = (t.name ?? "").trim(); const web = t.website ?? t["contact:website"] ?? t.url;
  if (!name || !web) return { keep: false, why: "no website", priority: 0 };
  const dom = normDomain(web) ?? ""; const low = `${name.toLowerCase()} ${dom}`;
  if (t.second_hand === "no") return { keep: false, why: "sells new cars only", priority: 0 };
  if (CHAINS.some((c) => low.includes(c))) return { keep: false, why: "national chain", priority: 0 };
  if (/leas(e|ing)|broker/.test(low)) return { keep: false, why: "leasing broker", priority: 0 };
  if (low.includes("auction")) return { keep: false, why: "auction", priority: 0 };
  if (NON_CAR.test(low)) return { keep: false, why: "motorcycle / RV / boat dealer", priority: 0 };
  if (t.brand) return { keep: false, why: "franchise", priority: 0 };
  const make = MAKES.find((m) => new RegExp(`(^|[^a-z])${m}([^a-z]|$)`).test(name.toLowerCase()) || dom.split(".")[0].includes(m.replace(" ", "")));
  if (make && !/used|pre-?owned|auto sales|motors?\b/.test(name.toLowerCase())) return { keep: false, why: "franchise", priority: 0 };
  let pr = 1;
  if (["only", "yes"].includes(t.second_hand ?? "")) pr += 3;
  if (/auto|motor|car|used|sales/.test(name.toLowerCase())) pr += 2;
  if (t.phone || t["contact:phone"]) pr += 1;
  if (t["addr:street"]) pr += 1;
  if (/classic/.test(low)) pr -= 2;
  return { keep: true, why: ["only", "yes"].includes(t.second_hand ?? "") ? "independent used-car dealer" : "possible independent dealer", priority: pr };
}

export function toLead(el: OsmEl, area: string, provider: string) {
  const t = el.tags; const osm = `https://www.openstreetmap.org/${el.type}/${el.id}`;
  const phones = (t.phone ?? t["contact:phone"] ?? "").split(/[;,]/).map((p) => p.trim()).filter(Boolean).map((number) => ({ number, label: "OpenStreetMap", source_url: osm }));
  return { name: t.name, website: t.website ?? t["contact:website"] ?? t.url, address: [t["addr:housenumber"], t["addr:street"]].filter(Boolean).join(" ") || null,
    city: t["addr:city"] ?? null, state: t["addr:state"] ?? null, zip: t["addr:postcode"] ?? null, phones, sources: [osm],
    notes: `Found via ${provider} in ${area} (data © OpenStreetMap contributors, ODbL).` };
}
