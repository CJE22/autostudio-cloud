// US regions for nationwide discovery (from the original AutoStudio). Each run takes a few regions, least recently
// searched first, spread across different states, so the whole country is covered over time.
import type { Db } from "@/lib/db";

export const STATES: Record<string, string> = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut", DE: "Delaware", DC: "District of Columbia",
  FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine",
  MD: "Maryland", MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada",
  NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon",
  PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah", VT: "Vermont", VA: "Virginia",
  WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming",
};
export const METROS: Record<string, string[]> = {
  AL: ["Birmingham", "Huntsville", "Montgomery", "Mobile"], AK: ["Anchorage"], AZ: ["Phoenix", "Tucson", "Mesa", "Glendale"], AR: ["Little Rock", "Fort Smith", "Fayetteville"],
  CA: ["Los Angeles", "San Diego", "San Jose", "Sacramento", "Fresno", "Riverside", "Bakersfield", "Oakland"], CO: ["Denver", "Colorado Springs", "Aurora"],
  CT: ["Hartford", "Bridgeport", "New Haven", "Waterbury"], DE: ["Wilmington", "Dover"], DC: ["Washington"],
  FL: ["Miami", "Tampa", "Orlando", "Jacksonville", "Fort Lauderdale", "West Palm Beach", "Fort Myers"], GA: ["Atlanta", "Augusta", "Savannah", "Macon"], HI: ["Honolulu"],
  ID: ["Boise", "Nampa"], IL: ["Chicago", "Joliet", "Rockford", "Springfield", "Peoria"], IN: ["Indianapolis", "Fort Wayne", "Evansville", "South Bend"],
  IA: ["Des Moines", "Cedar Rapids", "Davenport"], KS: ["Wichita", "Kansas City", "Topeka"], KY: ["Louisville", "Lexington"], LA: ["New Orleans", "Baton Rouge", "Shreveport", "Lafayette"],
  ME: ["Portland", "Bangor"], MD: ["Baltimore", "Silver Spring", "Frederick"], MA: ["Boston", "Worcester", "Springfield", "Lowell"], MI: ["Detroit", "Grand Rapids", "Lansing", "Flint"],
  MN: ["Minneapolis", "Saint Paul", "Rochester"], MS: ["Jackson", "Gulfport"], MO: ["Kansas City", "St. Louis", "Springfield"], MT: ["Billings", "Missoula"], NE: ["Omaha", "Lincoln"],
  NV: ["Las Vegas", "Reno", "Henderson"], NH: ["Manchester", "Nashua"], NJ: ["Newark", "Paterson", "Jersey City", "Trenton", "Camden", "Elizabeth", "Toms River", "Edison"],
  NM: ["Albuquerque", "Las Cruces"], NY: ["Queens", "Brooklyn", "Bronx", "Buffalo", "Rochester", "Syracuse", "Albany", "Long Island"],
  NC: ["Charlotte", "Raleigh", "Greensboro", "Durham", "Fayetteville"], ND: ["Fargo"], OH: ["Columbus", "Cleveland", "Cincinnati", "Toledo", "Akron", "Dayton"],
  OK: ["Oklahoma City", "Tulsa"], OR: ["Portland", "Salem", "Eugene"], PA: ["Philadelphia", "Pittsburgh", "Allentown", "Reading", "Lancaster", "Scranton", "Harrisburg"],
  RI: ["Providence"], SC: ["Columbia", "Charleston", "Greenville"], SD: ["Sioux Falls"], TN: ["Nashville", "Memphis", "Knoxville", "Chattanooga"],
  TX: ["Houston", "Dallas", "San Antonio", "Austin", "Fort Worth", "El Paso", "Arlington"], UT: ["Salt Lake City", "Provo", "Ogden"], VT: ["Burlington"],
  VA: ["Virginia Beach", "Richmond", "Norfolk", "Chesapeake"], WA: ["Seattle", "Spokane", "Tacoma"], WV: ["Charleston", "Huntington"], WI: ["Milwaukee", "Madison", "Green Bay"], WY: ["Cheyenne"],
};
export const allMetros = () => Object.entries(METROS).flatMap(([s, cs]) => cs.map((c) => `${c}, ${s}`));

function crc(s: string) { let h = 0; for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h % 997; }

/** Least recently searched regions first (never searched first), at most one per state; optionally within states. */
export async function nextRegions(db: Db, n = 3, states?: string[]): Promise<string[]> {
  const pool = states?.length ? states.flatMap((s) => (METROS[s] ?? []).map((c) => `${c}, ${s}`)) : allMetros();
  const seen = new Map((await db.query<{ region: string; ts: string }>(
    "SELECT region, max(created_at)::text ts FROM research_runs WHERE status IN ('ok', 'empty') GROUP BY region")).map((r) => [r.region, r.ts]));
  const order = [...pool].sort((a, b) => (seen.get(a) ?? "").localeCompare(seen.get(b) ?? "") || crc(a) - crc(b));
  const picked: string[] = []; const used = new Set<string>();
  for (const r of order) { const st = r.split(", ").pop()!; if (states?.length || !used.has(st)) { picked.push(r); used.add(st); } if (picked.length >= n) break; }
  return picked;
}
