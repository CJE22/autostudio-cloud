// Provider-neutral photography contract.
//
// AutoStudio owns the workflow: intake, the free photo check, spending safeguards, approval before anything is sent,
// the authenticity check on what comes back, human review and delivery. A photography provider only turns an approved
// original into a finished image (and, where it can, separate layers). Swapping providers means writing one adapter
// that satisfies `PhotographyProvider`; nothing else in the app should name a provider.
//
// Only Photoroom has an adapter today. CarCutter and Spyne are listed so the evaluation and settings can refer to them,
// but deliberately have no integration until a side-by-side test shows which provider is worth integrating.

export type Capability =
  | "outline"              // vehicle mask / cutout
  | "background_replace"   // studio or flat background
  | "ai_shadow"            // generated ground shadow
  | "shadow_controls"      // softness / strength / direction settings
  | "window_correction"    // replaces background seen through glass
  | "plate_masking"
  | "studio_templates"     // branded showrooms / backdrops
  | "angle_matched_studio" // studio rendered to match the camera angle
  | "separate_layers"      // returns cutout/shadow as layers, so the original vehicle pixels can be kept
  | "free_testing";

export interface ProviderInput {
  photoId: string; originalPath: string; width: number; height: number;
  look: { background: string; shadowStyle?: string };
  mode: "sandbox" | "trial" | "production";
}
export interface ProviderOutput {
  finalPath: string;                                  // what the provider delivered, stored separately from the original
  layers?: { cutoutPath?: string; shadowPath?: string; maskPath?: string };
  placement?: { scale: number; offsetX: number; offsetY: number }; // where the original sits in the output, if known
  billedUnits: number; durationMs: number; providerRef?: string;
}
export interface PhotographyProvider {
  id: string; name: string;
  status: "integrated" | "evaluating";
  capabilities: Capability[];
  pricing: string;                 // published price, or how to get one
  process?(input: ProviderInput, f: typeof fetch): Promise<ProviderOutput>;
}

export const PROVIDERS: PhotographyProvider[] = [
  { id: "photoroom", name: "Photoroom", status: "integrated",
    capabilities: ["outline", "background_replace", "ai_shadow", "shadow_controls", "separate_layers", "free_testing"],
    pricing: "Published: $0.02/image background removal, $0.10/image with AI shadows; free watermarked sandbox" },
  { id: "carcutter", name: "CarCutter", status: "evaluating",
    // claimed by CarCutter, not yet verified by us
    capabilities: ["background_replace", "window_correction", "studio_templates", "angle_matched_studio", "free_testing"],
    pricing: "On request; free trial account for the first 10 cars; public demo web page and keyless demo API" },
  { id: "spyne", name: "Spyne", status: "evaluating",
    // claimed by Spyne, not yet verified by us (window correction is not listed in its plans)
    capabilities: ["background_replace", "plate_masking", "studio_templates", "free_testing"],
    pricing: "On request (Lite/Pro via sales); free trial; API key from its console" },
];

/** Checks that AutoStudio applies to EVERY provider's output, whoever made it. */
export const PROVIDER_INDEPENDENT_CHECKS = [
  "free photo check of the original before any paid call",
  "spending limit and per-batch approval before sending",
  "vehicle authenticity: output compared with the original vehicle pixels (needs the output aligned to the original)",
  "windows, ground and framing findings flagged for review",
  "human approval before customer delivery",
] as const;

export const providerById = (id: string) => PROVIDERS.find((p) => p.id === id);
