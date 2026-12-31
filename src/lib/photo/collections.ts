// AutoStudio signature environment collections (approved design standard, 28 Dec 2026) and the representative test.
// A collection is an adaptive design: a fixed identity (prompt core, palette, materials) plus a variant chosen to match
// the original photo's lighting and reflections. Photoroom generates the room around the photo's own, untouched vehicle.
// Dimensions in the wording are guidelines; the photo's perspective decides the final proportions.

export type CollectionKey = "showroom" | "gray-studio" | "white-booth" | "charcoal" | "outdoor-lot" | "landscape";
export type Variant = { key: string; name: string; text: string };
export type Collection = { key: CollectionKey; name: string; seed: number; variants: Variant[];
  /** prompt wording A (specification) and B (alternative phrasing); {v} = the variant's text */
  prompts: { A: string; B: string } };

const NONE = "no other vehicles, no people, no readable text, no signage, no logos";

/** Prompt revisions (each change is a meaningful change in response to a reviewed result, never a blind retry):
 *  r1  28 Dec 2026  approved specification wording.
 *  r2  29 Dec 2026  s1-showroom-A put a faint second car in a room behind the see-through glass facade, despite "no
 *                   other vehicles". Glass now reads as frosted (showroom) or as reflecting the sky (dealership) so
 *                   there is no visible space behind it for the generator to fill.
 *  r3  29 Dec 2026  other vehicles still appeared in deep outdoor backgrounds (dealership glass and lot, distant park
 *                   road) in 4 of 7 Stage 1 collections. Outdoor scenes now leave nowhere for a car to be: opaque
 *                   tinted dealership glass, a forecourt closed off by planters, lawns with a short path instead of a
 *                   road. Indoor prompts are unchanged from r2. Status: testing (Stage 3). */
export const PROMPT_REVISION = 3;

export const COLLECTIONS: Collection[] = [
  { key: "showroom", name: "Traditional Showroom", seed: 28120601,
    variants: [
      { key: "daylight-grid", name: "Daylight grid ceiling", text: "a luminous daylight grid ceiling" },
      { key: "spotlight-grid", name: "Warm spotlight grid", text: "a dense grid of small warm ceiling spotlights" },
      { key: "tube-ceiling", name: "Linear tube ceiling", text: "long parallel linear light tubes across the ceiling" },
    ],
    prompts: {
      A: `Spacious modern car showroom, empty, ceiling about 7 metres high with {v}, light satin porcelain floor tiles, white walls, a wall of frosted translucent glass panels with slim dark frames on one side, nothing visible through the glass, deep perspective, ${NONE}, realistic architectural photograph`,
      B: `Large bright car dealership showroom interior lit by {v}, polished light stone floor with soft reflections, white walls and tall frosted glass panels that show nothing behind them, open and uncluttered, ${NONE}, realistic photograph`,
    } },
  { key: "gray-studio", name: "Classic Gray Studio", seed: 28120602,
    variants: [
      { key: "mid", name: "Mid-gray walls", text: "mid-gray walls with a gentle gradient lightening behind the car" },
      { key: "lighter", name: "Lighter walls (dark cars)", text: "light gray walls with a soft gradient" },
      { key: "darker", name: "Darker walls (white and silver cars)", text: "darker charcoal-gray walls with a soft gradient" },
    ],
    prompts: {
      A: `Seamless photo studio with {v}, curved wall-to-floor join, satin gray floor, a single very large overhead soft light, no equipment visible, empty, ${NONE}, realistic automotive studio photograph`,
      B: `Professional car photography studio, seamless gray cyclorama with {v}, smooth satin floor, soft even light from a huge overhead softbox, minimal and clean, ${NONE}, realistic photograph`,
    } },
  { key: "white-booth", name: "Premium White Booth", seed: 28120603,
    variants: [
      { key: "high-key", name: "High-key", text: "bright soft diffuse light" },
      { key: "contrast", name: "Contrast (white and silver cars)", text: "soft diffuse light, a slightly darker light gray floor band and a gentle gray gradient on the curves" },
    ],
    prompts: {
      A: `Bright white photography booth with large curved cyclorama walls meeting a light gray floor, {v}, clean and minimal, empty, no equipment, ${NONE}, realistic premium automotive photograph`,
      B: `Premium white car photo booth, smooth curved white walls wrapping around, satin light gray floor, {v}, airy and clean, ${NONE}, realistic photograph`,
    } },
  { key: "charcoal", name: "Luxury Charcoal Studio", seed: 28120604,
    variants: [
      { key: "neutral", name: "Neutral panels", text: "neutral white rectangular ceiling light panels" },
      { key: "warm", name: "Warm panels", text: "warm white rectangular ceiling light panels" },
    ],
    prompts: {
      A: `Dark luxury car studio with matte charcoal wall panels, recessed {v} in a regular rhythm, matte dark gray stone tile floor, empty, sophisticated, ${NONE}, realistic photograph`,
      B: `Understated luxury car studio, dark charcoal architectural wall panels, {v} set into a dark ceiling, matte gray stone floor that stays clearly visible, calm and refined, ${NONE}, realistic photograph`,
    } },
  { key: "outdoor-lot", name: "Professional Outdoor Lot", seed: 28120605,
    variants: [
      { key: "modern-dealership", name: "Modern Dealership", text: "Modern car dealership exterior, single-storey showroom set back behind the car with dark tinted opaque glass in charcoal frames, a closed empty forecourt of clean asphalt bordered by low planters, a few young trees, nothing parked anywhere" },
      { key: "minimalist-outdoor", name: "Minimalist Outdoor", text: "Minimalist outdoor setting, low neutral gray concrete walls set back behind the car, seamless clean concrete pavement, uncluttered, nothing parked anywhere" },
    ],
    prompts: {
      A: `{v}, open sky, {w}, ${NONE}, realistic photograph`,
      B: `{v}, natural sky above, {w}, calm and professional, ${NONE}, realistic automotive photograph`,
    } },
  { key: "landscape", name: "Natural Landscape", seed: 28120606,
    variants: [
      { key: "park-road", name: "Park road", text: "Quiet park with wide green lawns and mature trees, a short stretch of paved path under the car, no road, no traffic, nothing parked anywhere" },
      { key: "brick-path", name: "Brick path", text: "Short brick-paved garden lane lined with mature trees and green lawns, no road, no traffic, nothing parked anywhere" },
    ],
    prompts: {
      A: `{v}, natural depth with a softly out-of-focus background, {w}, ${NONE}, realistic automotive photograph`,
      B: `{v}, believable real place with genuine depth and softly blurred trees, {w}, natural colours, ${NONE}, realistic photograph`,
    } },
];
/** Collections offered for sale (Casey, 30 Dec 2026): Traditional Showroom and Luxury Charcoal Studio. The others stay
 *  in development: they can be tested in the free sandbox but are never suggested for a customer gallery. */
export const LAUNCH_COLLECTIONS: readonly CollectionKey[] = ["showroom", "charcoal"];
export const isLaunch = (k: string) => (LAUNCH_COLLECTIONS as readonly string[]).includes(k);
export const COLLECTION = Object.fromEntries(COLLECTIONS.map((c) => [c.key, c])) as Record<CollectionKey, Collection>;

export const WEATHER: Record<string, string> = {
  sun: "clear sunny day with the sun direction matching the shadows already under the car",
  overcast: "bright overcast sky with soft even daylight and no hard shadows",
  partly: "partly cloudy sky with soft sunlight",
  golden: "warm low evening sun",
};

/** The exact prompt for one render. Outdoor collections need a weather clause; indoor ones ignore it. */
export function collectionPrompt(key: CollectionKey, variant: string, wording: "A" | "B", weather?: string): string {
  const c = COLLECTION[key]; if (!c) throw new Error(`Unknown collection ${key}`);
  const v = c.variants.find((x) => x.key === variant); if (!v) throw new Error(`Unknown variant ${variant} for ${c.name}`);
  const outdoor = key === "outdoor-lot" || key === "landscape";
  const w = outdoor ? WEATHER[weather ?? "overcast"] : "";
  if (outdoor && !w) throw new Error(`Unknown weather ${weather}`);
  return c.prompts[wording].replace("{v}", v.text).replace("{w}", w);
}

// ---------------------------------------------------------------------------------------------------------------
// Representative test (approved 28 Dec 2026, Stage 2 revised 29 Dec 2026): three stages.

export type TestItem = { id: string; stage: 1 | 2 | 3; photoId: string; photo: string; collection: CollectionKey; variant: string;
  wording: "A" | "B"; weather?: string; purpose: string; expect?: "avoid" | "blocked" };

const P = {
  city1: ["e4091ca5-6fd7-42b1-8f7a-188fcd9d54d1", "2018 Honda City Hybrid (1)"], city5: ["33f184df-92ee-4d3e-be5b-977129edf7e1", "2018 Honda City Hybrid (5)"],
  city36: ["30821a73-8ada-4e02-9aa3-9c98e67f7ed1", "2018 Honda City Hybrid (36)"], city51: ["57772d97-d0aa-4625-92ab-b4aa99bd5951", "2018 Honda City Hybrid (51)"],
  city60: ["33082d58-aecf-4fe6-b71b-59bd4b820b2e", "2018 Honda City Hybrid (60)"], city87: ["c55aeb86-ccc0-458b-9c3e-cddfb85ccb89", "2018 Honda City Hybrid (87)"],
  city89: ["360713c5-542c-4a02-9e92-cdb011ecdb28", "2018 Honda City Hybrid (89)"],
  xtrail12: ["df4412b1-781f-4252-8e77-5e2e7f524d99", "2018 Nissan X-Trail 2.0 2WD (12)"], xtrail1: ["249b0cee-7211-427b-b388-d32b76b9d23e", "2018 Nissan X-Trail 2.0 2WD (1)"],
  elantra40: ["5e347fe3-7650-42ce-b004-36bb8fc95275", "2019 Hyundai Elantra 2.0 Executive (40)"], k8: ["cc937d69-5d22-488a-b9a7-00e7b877e696", "Kia K8 3.5 4X Platinum GL3 Interstellar Gray (10)"],
  acura: ["ba7a5737-7895-46cf-9695-06be516f3875", "2024 Acura ZDX Type S in Cosmic Black Metallic, front right"], xc60: ["870aeff6-784d-4f5d-a1b7-804b5c6e2b25", "2016 Volvo XC60 D3 in Savile Grey, front left"],
  partner: ["c4c181da-a70e-4da8-90ee-86c06f2b8c9f", "2019 Peugeot Partner 1.5 BlueHDi Long, front left"], creta: ["d9649d50-ef17-407c-aaf1-cc16b9b243c8", "2018 Hyundai Creta facelift (rear view)"],
  forester: ["7d3f318a-93f4-4b08-98fb-bac7891e6f38", "2018 Subaru Forester 2.0 i-P (4)"], gv80: ["3610e129-d2a5-4721-8b48-40564287d7db", "Genesis GV80 3.0D Uyuni White (3)"],
  tucson: ["3e563382-f209-4f72-a79f-2914b94ec095", "Hyundai Tucson 1.6T XRT Phantom Black Pearl (17)"], cx3: ["716a2067-74b5-464b-aa30-00ac3ee03ae9", "2019 Mazda CX-3 2.0 SkyActiv-G (1)"],
  raize: ["41d02ecb-28bd-45bf-bca9-e76c46201526", "2021 Toyota Raize 1.0 Turbo GR Sport 01"], up: ["f0ce169e-00cd-46d1-b223-0f459fffa613", "2014 Volkswagen High Up!, front left"],
  xt4: ["88bdd63f-f54e-488d-b070-66c5d3add209", "2023 Cadillac XT4 in Wave Metallic, front left"], gr: ["1224978b-0778-430f-9412-5f66862919dd", "2024 Toyota GR Corolla Core in Ice Cap, front left"],
  captur: ["ffdf7f87-a88e-4f7a-b508-5c4361289b4e", "2014 Renault Captur in Captur-Orange and Black, front left"], ceed: ["20ee9ae9-9f50-4706-bc7a-64e2c57cf089", "2020 Kia Ceed Sportswagon in Phantom Black, front left"],
  levorg: ["be868378-9170-43eb-80b7-44a11501dadf", "2nd generation Subaru Levorg GT-H EX (1)"],
} as const;
const it = (id: string, stage: 1 | 2 | 3, p: readonly [string, string], collection: CollectionKey, variant: string, wording: "A" | "B", purpose: string, weather?: string, expect?: "avoid" | "blocked"): TestItem =>
  ({ id, stage, photoId: p[0], photo: p[1], collection, variant, wording, weather, purpose, expect });

export const TEST_PLAN: TestItem[] = [
  // Stage 1: one photo per collection (and outdoor variation), two wordings each
  ...(["A", "B"] as const).flatMap((w) => [
    it(`s1-showroom-${w}`, 1, P.city1, "showroom", "spotlight-grid", w, "Mall spotlight grid in the paint (follows the 28 Dec experiment)"),
    it(`s1-gray-${w}`, 1, P.xtrail12, "gray-studio", "darker", w, "Diffuse indoor light, silver car, side view"),
    it(`s1-white-${w}`, 1, P.elantra40, "white-booth", "high-key", w, "Diffuse light on a dark blue car"),
    it(`s1-charcoal-${w}`, 1, P.k8, "charcoal", "neutral", w, "Dark car under overhead garage lights"),
    it(`s1-lot-modern-${w}`, 1, P.acura, "outdoor-lot", "modern-dealership", w, "Black car, buildings in the reflections, bright overcast", "overcast"),
    it(`s1-lot-minimal-${w}`, 1, P.xc60, "outdoor-lot", "minimalist-outdoor", w, "Soft outdoor light, simple reflections", "overcast"),
    it(`s1-landscape-${w}`, 1, P.partner, "landscape", "park-road", w, "Trees and greenery in the reflections, sun", "sun"),
  ]),
  // Stage 2 (revised 29 Dec 2026): gallery identity, the Honda City photos that pass the suitability check, in the two
  // selected configurations; one environment per gallery (same collection, variation, strongest wording and seed).
  // City (36) (pillar in front) and City (87) (kiosk in front) are unsuitable: they are kept as gate tests and must be
  // stopped before any call.
  ...([P.city1, P.city5, P.city51, P.city60, P.city89] as const).flatMap((p, i) => [
    it(`s2-showroom-${i + 1}`, 2, p, "showroom", "spotlight-grid", "B", "Honda City gallery in one showroom"),
    it(`s2-gray-${i + 1}`, 2, p, "gray-studio", "mid", "A", "Honda City gallery in one gray studio"),
  ]),
  it("s2-gate-city36", 2, P.city36, "showroom", "spotlight-grid", "B", "Gate test: pillar in front of the car, must be stopped before any call", undefined, "blocked"),
  it("s2-gate-city87", 2, P.city87, "showroom", "spotlight-grid", "B", "Gate test: information kiosk in front of the car, must be stopped before any call", undefined, "blocked"),
  // Stage 3: representative cross-section, each photo in its top two collections, plus two deliberate mismatches
  it("s3-creta-showroom", 3, P.creta, "showroom", "spotlight-grid", "A", "Mall spotlights, rear view"),
  it("s3-creta-gray", 3, P.creta, "gray-studio", "mid", "A", "Mall spotlights, rear view"),
  it("s3-forester-showroom", 3, P.forester, "showroom", "spotlight-grid", "A", "White car, mall lighting"),
  it("s3-forester-gray", 3, P.forester, "gray-studio", "darker", "A", "White car, mall lighting"),
  it("s3-gv80-showroom", 3, P.gv80, "showroom", "daylight-grid", "A", "Bright showroom, white car"),
  it("s3-gv80-gray", 3, P.gv80, "gray-studio", "darker", "A", "Bright showroom, white car"),
  it("s3-tucson-showroom", 3, P.tucson, "showroom", "daylight-grid", "A", "Black car, showroom with windows"),
  it("s3-tucson-charcoal", 3, P.tucson, "charcoal", "neutral", "A", "Black car, showroom with windows"),
  it("s3-cx3-gray", 3, P.cx3, "gray-studio", "darker", "A", "High camera close to the car"),
  it("s3-cx3-white", 3, P.cx3, "white-booth", "contrast", "A", "High camera close to the car"),
  it("s3-raize-showroom", 3, P.raize, "showroom", "daylight-grid", "A", "Two-tone car, bright indoor"),
  it("s3-raize-gray", 3, P.raize, "gray-studio", "mid", "A", "Two-tone car, bright indoor"),
  it("s3-up-lot", 3, P.up, "outdoor-lot", "minimalist-outdoor", "A", "Sunny lot, silver car", "sun"),
  it("s3-up-landscape", 3, P.up, "landscape", "park-road", "A", "Sunny lot, silver car", "sun"),
  it("s3-xt4-lot", 3, P.xt4, "outdoor-lot", "modern-dealership", "A", "Sunny lot; the first analyzer misread it", "sun"),
  it("s3-xt4-landscape", 3, P.xt4, "landscape", "brick-path", "A", "Sunny lot; the first analyzer misread it", "sun"),
  it("s3-gr-lot", 3, P.gr, "outdoor-lot", "modern-dealership", "A", "White car, sunny lot", "sun"),
  it("s3-gr-landscape", 3, P.gr, "landscape", "park-road", "A", "White car, sunny lot", "sun"),
  it("s3-captur-landscape", 3, P.captur, "landscape", "park-road", "A", "Greenery, colourful car", "sun"),
  it("s3-captur-lot", 3, P.captur, "outdoor-lot", "minimalist-outdoor", "A", "Greenery, colourful car", "sun"),
  it("s3-ceed-lot", 3, P.ceed, "outdoor-lot", "modern-dealership", "A", "Black car, urban street", "overcast"),
  it("s3-ceed-gray", 3, P.ceed, "gray-studio", "lighter", "A", "Black car, urban street"),
  it("s3-levorg-gray", 3, P.levorg, "gray-studio", "darker", "A", "Crowd around the car (tests the window check)"),
  it("s3-avoid-up-showroom", 3, P.up, "showroom", "daylight-grid", "A", "Deliberate mismatch: sunny photo in a showroom", undefined, "avoid"),
  it("s3-avoid-xtrail-lot", 3, P.xtrail1, "outdoor-lot", "modern-dealership", "A", "Deliberate mismatch: mall spotlights outdoors", "overcast", "avoid"),
];

/** The two-vehicle photo that must be stopped before any render. */
export const MUST_FLAG = { photoId: "1e935ee7-600b-4da1-b9d8-6b2b986ef459", photo: "2017 Honda Ridgeline and Pilot (two vehicles)" };

/** Review criteria shown for every collection test result (flaw codes in flaws.ts). */
export const CRITERIA: [string, string][] = [
  ["not_realistic", "Photographic realism"], ["scale_wrong", "Proportions and architectural scale"], ["perspective", "Camera perspective"],
  ["depth_flat", "Environmental depth"], ["reflection_mismatch", "Lighting and reflections"], ["shadow_wrong", "Shadows"], ["floating", "Tyre contact"],
  ["vehicle_altered", "Vehicle preservation"], ["extra_object", "Unwanted objects"], ["inconsistent_gallery", "Consistency across the gallery"],
];
