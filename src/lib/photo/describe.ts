// A short plain description of the main vehicle ("blue sedan") from the photo's tags or file name, used only to tell
// a text-guided outline which vehicle is the subject.
const COLOURS = ["white", "black", "silver", "gray", "grey", "blue", "red", "green", "brown", "beige", "yellow", "orange", "gold"];
const BODIES = ["sedan", "suv", "pickup", "hatchback", "wagon", "van", "minivan", "coupe", "convertible", "truck", "crossover"];
export function vehicleDescription(tags: string[], name: string): string {
  const t = tags.map((x) => x.toLowerCase());
  const n = name.toLowerCase();
  const colour = COLOURS.find((c) => t.includes(c)) ?? COLOURS.find((c) => n.includes(c)) ?? "";
  const body = BODIES.find((b) => t.includes(b)) ?? BODIES.find((b) => n.includes(b)) ?? "car";
  return [colour === "grey" ? "gray" : colour, body === "suv" ? "SUV" : body].filter(Boolean).join(" ");
}
