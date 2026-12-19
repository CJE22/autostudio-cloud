# Photoroom and interior photographs — research notes

Status: researched from Photoroom's public documentation on 2026-12-19. **Not yet tested on interior photos**: the
first sandbox test (two outlines per photo) is prepared and waits for approval. Nothing below is claimed to work
until that test has been reviewed.

## What Photoroom offers that is relevant

| Capability | Endpoint / parameter | Use for interiors |
|---|---|---|
| Default segmentation ("salient object") | `POST /v1/segment`, `channels=alpha` | One outline. On an exterior photo the salient object is the car; on an interior photo it is not documented what Photoroom keeps (the dashboard? the whole cabin?). Must be measured. |
| Text-guided segmentation (preview) | `POST /v2/edit` with `segmentation.prompt` (what to keep), `segmentation.negativePrompt` (what to remove), `segmentation.mode=keepSalientObject` | Second outline: keep "dashboard, seat, steering wheel, door panel, pillar, headliner, screen..."; remove "outdoor scenery, building, sky, tree, parking lot...". Photoroom documents it as a **preview** (breaking changes with 2 weeks' notice) and **less accurate on fine details**; prompts should be singular. |
| Mask-only output | `/v1/segment` only | The segmentation mask skips Photoroom's edge matting (documented), so edges are less precise than cutouts. Text-guided segmentation is documented with cutout results only; we use the cutout's alpha as the outline. |
| Static background replacement | `/v2/edit` `background.imageFile` | **Not used for interiors.** It composites the whole subject onto a new background, re-encoding every pixel; AutoStudio does the compositing itself so vehicle pixels stay bit-identical. |
| AI backgrounds, AI relight, beautify, upscale, expand | `/v2/edit` | **Never used on interiors.** They would change interior lighting, colour, detail or framing, which is not allowed. Photoroom's automotive page advertises "correct reflections and interiors… balance interior lighting" — exactly the kind of change the background-only policy forbids. |
| Mask/region-based object removal | — | Photoroom staff state it is not offered (community forum). |

## Known limitation reported by other users

A Photoroom community thread (car background replacement) reports that scenery can **remain visible through
semi-transparent windows** after background replacement; the staff reply asks for the parameters and gives no fix.
For interiors this matters the other way round too: tinted glass, reflections on the windshield and the scenery
behind them are mixed in the same pixels. No segmentation can separate a reflection from the scene behind it.

## How AutoStudio uses Photoroom for interiors (design)

1. **Two independent outlines** per interior photo (2 sandbox calls): default segmentation + text-guided interior
   outline. A pixel is replaced only where **both** say "outside". Where they disagree, the photo is kept as is and
   the area is shown in orange on the "changed area" overlay.
2. **Local checks** on each outside region before replacing it (no AI): tiny gaps are kept; a compact rectangle low in
   the frame (screen) is kept; regions low in the cabin where windows are not are kept; close-up photo types
   (cluster, infotainment, engine, details) are never edited.
3. **Compositing in AutoStudio**: vehicle pixels copied unchanged (verified count in every report); only the old
   background's share of boundary pixels is swapped for the studio (same decontamination as exteriors); the studio
   is the vehicle's exterior studio, its brightness matched to what the original scenery looked like through the glass
   (so the glass tint/exposure stays plausible). Interior pixels are never re-lit, re-coloured or sharpened.
4. **Unchanged when unsure**: no confirmed region → the original file is returned byte for byte.
5. **Always reviewed**: every replaced windshield/window is flagged `glass_review` (reflections may be affected) and
   needs your approval before delivery.

## What the first test must answer

- Does `/v1/segment` on a dashboard photo keep the cabin and drop the windshield scenery, or keep only the dashboard?
- Does text-guided segmentation keep screens, the rearview mirror, pillars and the headliner?
- How do the two outlines agree at the glass boundary (seals, dot-matrix frit, tint band)?
- Open doors / open tailgate (Creta front seats, Raize/Corolla/BR-V cargo): is the surrounding showroom dropped?
- Photos with nothing outside (Musso seat close-up): both outlines should keep everything → unchanged.

If a case cannot be done safely, it is documented here as a limitation and AutoStudio keeps the original.
