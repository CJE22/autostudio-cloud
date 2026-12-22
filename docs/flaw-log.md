# Photography flaw log

Every flaw found by visual inspection: where, cause, the correction tried, and whether it worked.
Status: open · fixed (kept as a regression case) · not fixable from the photo · rejected idea.

| # | Flaw | Seen on | Cause | Correction tried | Result | Status |
|---|---|---|---|---|---|---|
| 1 | Long, hard, dark shadow in the sun's direction | GR86, Lexus, RAV4, Jeep (v4) | Photoroom automatic shadow follows the light in the original photo | Photoroom documented shadow settings: 5 styles × 4 studios compared at full resolution (batch 8e4c6db4, 5 photos) | auto = long sun shadow (rejected); soft light = vehicle floats; soft studio = good but light; **medium studio = grounded and soft in 3 of 4 studios**; contact = best only on charcoal | fixed in draft v6 (medium studio; contact on charcoal) |
| 2 | Vehicle small in frame (~55–65% width) | GR86, Lexus (v4) | Frame grew to keep the long shadow inside | v5 framing: 86% target, shadow may not shrink the vehicle below 82% | Larger vehicle on Jeep/RAV4; GR86/Lexus still limited by shadow | partly fixed (v5 draft) |
| 3 | Plain gradient background, unlike the benchmark | all (v4) | Untextured studio render | v5 soft gray booth: plaster wall, light floor, soft seam | Closer to the benchmark (design photos only) | v5 draft, needs validation |
| 4 | Wall texture blotchy on 1920 px photos | Lexus (v5) | Texture contrast too high at small sizes | Wall texture 6 → 4 | Subtler in close-ups | v5 draft |
| 5 | AutoStudio's own shadow: blotchy, ground pattern visible | GR86, Lexus, RAV4 | Own shadow model guesses ground contact | Rejected: Photoroom's shadow kept | — | rejected idea |
| 6 | Cobblestone texture under the front bumper | RAV4 | Photoroom HD cutout keeps dark ground under the car | Independent-outline ground check (needs sandbox outline) | Waiting for the RAV4 outline batch | open |
| 7 | Background visible through the windshield | Jeep, RAV4 | Genuine see-through glass; Photoroom has no window setting | Keep original glass, flag for review | Correctly flagged | not fixable automatically |
| 8 | Bright building reflection in the windshield | Lexus | Genuine reflection | Kept (genuine), flagged | — | not a flaw of editing |
| 9 | Second vehicle / cut off / display stand | Honda, Ram | Unsuitable original photo | Photo check marks Retake | Detected | not fixable from the photo |
| 10 | Torn, hard-edged dark asphalt patches under the car (worst after the ground fix) | BMW 320i, Sonata, Silverado (all styles) | Removed ground was refilled with the PHOTO's own sun shade (hard edges, asphalt texture); Photoroom's soft edge around the kept ground and its dark shadow over equally dark ground stayed "vehicle" | v5.1: removed ground gets Photoroom's own shadow continued from below (`extendContactShadow`) and smoothed (`fillShadowHoles`); ground specks/soft edge removed only where the independent outline says "not vehicle" (`groundSpeckles`); half-covered dark pixels the second model rejects become shadow; pinholes filled; seams blended | All 25 rebuilt style results: no torn patches; shadow continuous and soft (full-res BMW before/after). Vehicle pixels still 100% identical. Revert: "Rebuild with the earlier (v4) ground shadow" | fixed (engine v5.1), tests added |
| 11 | False "Retake: cut off" on a correctly framed car | Lincoln Continental, Subaru Outback | A car parked behind is joined to the outline and touches the photo edge | Side-edge contact only above the bumper line = neighbour, "check the outline" (review) instead of retake | 41 dealer photos re-checked locally: 2 false retakes → review; the true cut-off (Nissan Sentra bumper) stays retake | fixed, tests added |
| 12 | Style test failed with HTTP 400 on large photos | Camry XSE (5258 px), Sonata/CR-V before the fix | Padded canvas exceeded Photoroom's 5000 px output limit (padding formula wrong for photos over ~3800 px) | Canvas = photo + 12% each side, scaled to ≤4999 px inside Photoroom's output only; vehicle pixels still come from the full-res original | Later style calls succeeded (CR-V 5265 px); 5 failed calls for one photo need a new approval to retry | fixed |
| 13 | Light edge fringe (old background colour) on half-covered outline pixels | all, most visible on charcoal | Partly covered edge pixels mix the vehicle with the old background | Edge decontamination: replace only the old background's share, out = C + (1−α)(new − old) | Small visible change at 100%; vehicle pixels unchanged | applied (v5.1), keep checking on dark studios |
| 14 | Watermark appears inside the shadow layer | all sandbox results | The sandbox watermark is grey and semi-transparent, so the split reads it as shadow | None needed: sandbox only (production results carry no watermark) | — | sandbox artefact, not a product flaw |
| 15 | Glass never corrected on sandbox results | all sandbox results | The second opinion (sandbox outline) is too coarse to agree on glass | Original glass kept and flagged, as required | Correct behaviour | needs a live second pass to correct; otherwise flagged |
| 16 | Tall vehicle cramped: roof and wheels almost touch the frame | Silverado rear 3/4 (v5/v6 framing) | Framing sized by width only (86%); a high camera makes a pickup tall | v6: vehicle may fill at most 78% of the height (headroom like the references) | To be re-rendered ($0) | fixed in draft v6 |
| 17 | Vehicle looks slightly light underneath (weak contact) with soft styles | Silverado, CR-V (soft studio / soft light) | Photoroom soft styles give little occlusion under the body | Medium studio chosen; contact on charcoal | Grounded in the medium-studio renders | fixed in draft v6 |
| 18 | Edge-halo warning on 98% of results (AutoQuality noise) | all v6 results | The score measured the RISK (old vs new background behind half-covered edge pixels), not what is left after edge decontamination | Score now measures the residual: how far the old-background estimate is from the real old background | BMW charcoal: 15 → 2 (no flag); a flag now means a real edge problem | fixed (AutoQuality) |
| 19 | Small dark speck floating above the roof | BMW 320i (and similar) | A tiny piece of background left in Photoroom's outline, detached from the car | Detached outline pieces under 0.2% of the vehicle that the independent outline does not contain are removed; parts attached to the body (mirrors, antennas) are never touched | Speck gone; vehicle pixels unchanged | fixed (engine) |
| 20 | Dark text/marks in the background far from the car | sandbox results (watermark), any stray dark object | The vehicle/shadow split reads any semi-transparent dark pixels as shadow, wherever they are | Shadow limited to the floor zone around the vehicle with a soft falloff | 13% of the BMW "shadow" (watermark) removed; shadow under the car unchanged | fixed (engine) |
| 21 | Approval did not register (no visible reason) | batch a42d7278 | A refused approval (e.g. box not ticked, or a batch larger than today's free calls) raised an error screen | Refusals are shown on the batch page; a batch larger than today's free allowance can be approved and its extra calls wait for the next days' free allowance | — | fixed (app) |
| 22 | "Possible missing part" new in v6 vs v5 (AutoLearn comparison) | Ram 1500 (display stand), Honda Ridgeline+Pilot (two vehicles) | v6 renders now have the independent outline; on these unsuitable originals it includes the stand / second car | No change: correct flags on photos already screened as unsuitable | — | explained, not a regression |
| 23 | Studio horizon jumps between angles of one set (24% on the Avante) | gallery sets | Each angle placed the studio horizon from its own vehicle height | Gallery harmony: "Harmonize this set ($0)" re-renders each angle with the horizon pulled 75% toward the set's median; 25% of each camera's own height is kept so perspective stays natural |
| 24 | Gallery flagged "height varies" on a normal side vs front difference | all sets | Compared vehicle height, which is real perspective | Compares width framing; angles already at the headroom limit are excluded |
| 25 | Light wall/ceiling flecks floating in the background | Avante rear 3/4 (ghost above the antenna, specks upper left/right) | Both masks kept them, so the v5.1 speck rule (needs the second mask to reject) never fired | v5.2: detached pieces beyond reach of the body are removed regardless; near the body only translucent ghosts (<60% opacity) are removed; opaque nearby parts (antenna, mirror) always kept (test) |
| 26 | Unsuitable original pulled the gallery measurements | Musso rear (another pickup merged in, cut off) | Critical results were compared like the rest | Critical angles are listed as "need a new original" and left out of the comparison and harmony median |
| 27 | Faint ghost wisp attached to the roof by the antenna | Avante rear 3/4 | Attached to the body, so the detached-speck rule cannot see it; opacity ~30–70 and the second mask excludes it | v5.2 removeTranslucentGhosts: only pixels under 60% opacity that the second mask rejects, outside the body (glass is enclosed, never touched), more than 4 px from it (soft edges kept), upper half only (ground steps own the lower edge); opaque antenna kept (test). Real-data check: 5.5k px removed on this photo, nothing along the body edge |
| 28 | 29 approved sandbox calls failed overnight with "fetch failed" | batches a42d7278, 4b484550 | PC/network was offline at the 00:05 UTC reset; the normal retry backoff used up all attempts in minutes. Nothing reached Photoroom (failed calls are recorded with 0 units) | Connection failures now wait 10 min and retry without using an attempt (up to 3 days); timeouts are excluded (a call may have arrived). "Resume approved jobs that could not reach Photoroom" re-queues the SAME jobs, no duplicates |
| 29 | Avante "framing not consistent" warning | Avante set | Compared raw width share; the straight rear view is naturally height-limited | Framing is judged against each angle's own limit (width target for long views, height limit for tall views); equal percentages are never forced. Avante is now consistent (0.95–1.00) |
| 30 | Camry XSE (5258 px) result scrambled: car body grey, neighbour SUV merged | Camry retest (batch 4b484550) | The 400 error is fixed (output under 5000 px), but Photoroom placed the full-size photo in the smaller padded output differently from the documented geometry; the old "registration" compared the cutout with itself (always 99.99%) so nothing stopped it. Flagged critical, never approvable | v5.2: Photoroom gets a copy scaled to the output (photo at 1:1, original untouched); new colour registration (cutout vs original pixels: good 0.96, Camry 0.22) stops any misplaced result before it is built. Camry needs 1 free call to retest |
| 31 | Vertical stripes at the top of generated environments | Photoroom AI photo booth / luxury showroom on Audi, Rogue, Lexus, Tundra | The frame reached past the generated image and its edge rows were repeated | Frame moved/shrunk inside the generated image (vehicle keep box still fits); "Rebuild generated-environment results ($0)" re-renders all stored environments |
| 32 | Photo type classification from the image alone is weak | 46-photo interior library | No vision model; brightness/edge measurements only | File-name hints are reliable (all confident suggestions correct; 34/46 overall); image-only suggestions are kept below the confidence threshold so you confirm them (bulk, per vehicle). A local vision model would need your approval (download) |
| 33 | Stripes still at the top of generated environments after the first fix | Photoroom AI environments (wide padded canvas ~1.9:1) | The generated image is wider than 4:3; when 4:3 cannot hold the vehicle inside it, the frame still ran past it | Such results now use the part that exists (wider picture, flagged environment_aspect) instead of repeating pixels; new environment requests ask Photoroom for a canvas at least 4:3 tall; the environment image must line up with the photo (colour registration) or no result is built |
| 34 | Thin whip antenna missing (Bronco front-left) | Bronco front left | Neither Photoroom outline includes the antenna (checked: Photoroom cutout, final outline and the independent outline all lack it), so AutoStudio's speck/ghost removal did not cause it and the missing-part check cannot see it. A local line detector was tried: it missed this leaning antenna and fired 3 times on building edges, so it was not kept | Open: thin antennas/aerials are a known Photoroom limitation; the roofline crop is the review point. Candidate fix to test: Photoroom text-guided segmentation with "antenna" in the prompt as a third outline (needs approved calls) |

## 35. Interior v1.0 ghosting, v1.2 fixes (2026-12-19)
- v1.0 took the lower of the two soft outlines; Photoroom marks windshield glass ~40% opaque, so ~40% of the old scenery stayed (ghosting). v1.1: text-guided outline is primary, default outline only vetoes where it is clearly solid (>=215); enclosed glass islands filled.
- v1.1 left watermark-shaped fragments: the sandbox watermark is printed into the text-guided outline. v1.2 treats partial text-outline values inside glass as outside.
- Creta front seats: BOTH outlines called the red open-door edge "outside" and it was replaced. Agreement between two outlines is not proof. v1.2 paint guard: a region containing a large smooth strongly coloured area is left unchanged and flagged possible_body_panel. Side effect (safe direction): BR-V dashboard (bright orange shop lights) and one Musso seats window are now left unchanged.
- Still open: people/objects behind the glass that the text-guided outline keeps (BR-V dashboard before the guard; covered car outside the Musso windshield) stay in the photo. Every interior with replaced glass is flagged glass_review and needs a person's approval; reflections on replaced glass are not recreated.

## 36. Exterior v5.3 (2026-12-19)
- Camry XSE retest: Photoroom ignored the documented padded geometry (photo placed at x=0 instead of 600 px: the car touches the photo's left edge). The v5.2 colour registration correctly refused it (23%). v5.3 finds the real placement by matching pixels (Camry: 93% match, then 94% registration). Flag photoroom_moved_photo (warning).
- Tundra "smudge": sharp dark marks on the floor were sandbox watermark strokes inside Photoroom's shadow layer, not shadow. v5.3 smooths sharp dark marks farther than 2% of the vehicle size from it (contact shadows untouched).
- Avante wheel stopper: Photoroom keeps it because it touches the tyre. v5.3 flags ground_object (object at ground level beyond the body's sides); tested on 78 masks: only the Avante flagged. Not removed automatically.
- Approval gate: known missing components (Bronco antenna, any reviewer "missing part") block approval of every result of that photo until the reviewer confirms, on that result, that the part is present. Critical findings, failed preservation and "vehicle altered" also block. Passing checks never approve.

## 37. Approval gate tightened, SigLIP on, hold-out galleries (2026-12-19 afternoon)
- A known missing component (e.g. Bronco antenna) now blocks approval until the result is rebuilt from an outline made AFTER the defect was recorded (corrected mask or new outline) AND the reviewer confirms the part is present. The checkbox alone never clears it (regression test: approval.test.ts).
- Interior v1.3 glass tint: the new studio pixels take the average colour cast of the glass (half strength, max +-6% per channel). Vehicle pixels untouched (all 16 test photos: 0 changed).
- SigLIP enabled by owner (2026-12-19 14:05). Hold-out set added: Kia Ray (74 photos) and Volvo XC40 (48 photos), CC BY-SA 4.0, Damian B Oh, imported WITHOUT types; their labels go in fixtures/holdout-sets.json "truth" and are never used as examples, so the benchmark measures unseen vehicles.

## 38. Reliability and inventory triage (2026-12-19 evening)
- Interrupted calls: each sandbox call is now reserved just before sending (counted from that moment) and settled when the answer arrives. If the PC sleeps or restarts in between, the reservation stays counted as "uncertain" and the job is re-queued once; handlers re-send only if no result was saved. Tests: foundation.test.ts "interrupted calls" (answered = counted once, crash = uncertain + single re-queue, provider error = 0 units).
- Inventory triage ($0): replace background / already suitable / no outside background / person must decide / new photo needed. Photos that must stay unchanged are excluded from every editing batch. Studio-like test measured on 95 dealer-lot originals (0 false "already suitable") and our own studio results (border edge density 0.01-0.06 vs >= 0.18 on dealer lots).

## 39. Photoroom's sandbox day is not the UTC day (2026-12-20 00:05 UTC)
- At 00:05 UTC the 33 approved calls were sent and Photoroom answered HTTP 429 "throttled, available in ~20,800 s" (about 05:53 UTC). Nothing was charged (429 = not processed; recorded with 0 units). The jobs then failed after their retries.
- Fix: a 429 is now read as "wait until Photoroom's stated time": the job is re-queued for that time without using an attempt, and NO other Photoroom call is sent before then (throttle remembered in settings, checked before every call). The 33 jobs are re-queued as the same jobs (nothing sent twice). Tests added.
- Lesson: our local 100/day counter uses UTC days; Photoroom's window differs. Both limits now apply (whichever is stricter).

## 40. Mixed views and complete gallery test (2026-12-19 night)
- Innova open-tailgate rear view was called "cargo" (86%): some photos are both exterior and interior. New type "mixed" (door/tailgate/hood open, interior seen from outside): never routed automatically (SigLIP caps it at 60%), goes through the exterior process only when a person confirms it, and the engine then keeps EVERYTHING enclosed by the vehicle outline as original pixels (seats/trim/cargo seen through openings can never be replaced; surroundings seen through glass may stay, flagged openings_protected). Tests added.
- Bug found and fixed: a regex edit had inverted the "may this photo be sent" condition in the interior and environment batch preparation (a photo was skipped only when BOTH not allowed and not triaged). Now: skipped when not allowed OR triage says no editing.
- Hold-out independence: hold-out photos are never used as SigLIP examples and are always scored, even after their types are applied for the gallery workflow test.
- Follow-up: all batch preparations now use ONE eligibility rule (policy.batchEligible) with regression tests for every batch kind: not authorized -> never; triage "leave unchanged"/retake -> skipped; unconfirmed type -> protected; interiors never in exterior batches, exteriors/close-ups never in interior batches, mixed views only when confirmed by a person. Exterior batches now also require a confirmed exterior type at preparation (before: only at run time).

## 41. End-to-end batch tests; uncertain timeouts (2026-12-20)
- tests/batch-actions.test.ts: every batch-preparation action (exterior, shadow styles, sandbox full test, live trial, interior, crowded-lot, reflection, complete gallery) run against a real in-memory database with 17 photo situations (unauthorized dealership, no client record, unconfirmed / untyped, suggested-only mixed view, triage "no editing", Retake, close-up...). Approval (confirmation box, sandbox key, double approval), the sending step with a simulated Photoroom (one call per photo, duplicates reuse outlines, out-of-batch / unapproved / disallowed / misrouted jobs send nothing), SHA-256 fingerprints and read-only originals, crash and timeout outcomes, missing-component and damaged-original approval blocks.
- Found and fixed: a call that timed out AFTER being sent was recorded as "0 calls" (assumed unsuccessful). It is now counted and marked uncertain; a second uncertain call of the same job stops it (no automatic retry). Refused connections and HTTP error answers stay known outcomes (not counted).

## 42. Mixed views never reached the exterior process (2026-12-21)
- Found from the complete-gallery results: City 56, Innova 55 and 56 (confirmed mixed views) got their outline, then the outline step treated every non-exterior type as an interior, so the approved full test was never queued. Fixed (mixed -> exterior process with openings protected), regression test added; "Resume approved mixed views" re-runs the outline step (saved outline reused, no call) and queues each approved full test once.

## 43. Interior v1.4: genuine vehicle surfaces removed (2026-12-21)
- City #57: both outlines called the trunk-floor carpet "outside" and it was replaced by studio gray (a genuine part removed). City #59: the raised cargo floor board replaced. City #66: a patch of the seat replaced.
- v1.4 rule: a region (>=1% of the photo) whose colour continues without a visible change across most (>=50%) of its edge into the neighbouring vehicle pixels is part of the vehicle: kept, and as for every safety rule the whole original is returned and flagged (possible_vehicle_surface). Blown-out glass next to bright trim does not count (brightness gate).
- Tuned on the City gallery (28 interiors: changes only #57, #59, #66, all three bad replacements). Must be validated on independent photos (Innova interiors, earlier interior sets) before being trusted.

## 44. Exterior v5.4: cabin seen through glass torn into white blotches (2026-12-21)
- City #51, #60, #88, #89: Photoroom's outline cut ragged holes where the cabin (seats, headrests, parcel shelf) is seen through the glass; the studio showed through them as white blotches.
- v5.4: holes enclosed by the vehicle outline are measured. Ragged ones (solidity < 0.8) and tiny ones are given back to the vehicle (original pixels kept: the real cabin through the glass); clean see-through windows (regular shape: the far-side surroundings) are still replaced. Flag cabin_through_glass_kept. Conservative direction only (keeps more original pixels). Validate on independent exteriors.

## 45. Crowded-lot test never ran; reflection test result (2026-12-21)
- The approved crowded-lot batch (256fd538) queued the "main vehicle only" outline only for interior photos: every exterior photo skipped it, so no main-vehicle outline exists and no call was spent on it. Fixed + regression test; "Resume approved steps that never started" queues the approved outlines once (20 calls, within the 24 approved).
- Reflection test (f7bab60b, 15 photos): Photoroom's text-guided "reflection" outline does NOT separate reflections from the scenery behind the glass. It marks whole windows (scenery included) and also dark footwells/floor mats (Raize, Levorg 13, Creta, Corolla Cross, BR-V) and a decoration on the dashboard (Carnival). Not used. Glass keeps the current behaviour: scenery replaced, no reflections recreated, every replaced window flagged for review.
- v1.4 second guard (dark_vehicle_part): a region called "outside" that contains a very dark patch (mean RGB < 55) of >= 1% of the photo is kept (whole original returned, flagged). Found on Innova I21 (rear door card replaced by studio gray) after the first rule missed it.
- Validation of both v1.4 guards: City (tuning set) 4 changes, all bad replacements prevented (#13 person/scenery half-replaced, #57 trunk carpet, #59 cargo board, #66 seat patch); Innova (seen when choosing the dark threshold) 1 change, I21 door card; independent 15 interiors of 7 other vehicles (never used for tuning): 1 change, Creta trunk-open (v1.3 removed the open front door) - 0 false alarms on the other 14. Small sample: keep measuring.

## 46. Complete-gallery visual review (v5.4 exteriors, v1.4 interiors)
Every one of the 197 photographs (City 89, Innova 108) was reviewed by eye, not by automated flags.
- City: 21 successfully edited, 36 correctly unchanged, 12 not yet processed, 6 need correction, 5 manual, 9 unsuitable.
- Innova: 11 successfully edited, 64 correctly unchanged, 16 not yet processed, 9 need correction, 4 manual, 4 unsuitable.
- v5.4 window fix confirmed on C51, C60, C89. C88 front window still shows a white gap (obstructed original).
- New engine faults found: I64 dark tint replaced by grey patches (alters genuine glass, blocked);
  I6 background object left attached to the roof; I56/I58 raised tailgate leaves white patches and
  scenery through the tailgate glass; leftover objects C17, C39, I18, I20, I100.
- Routing: I52 (tailgate-open rear view filed as cargo) needs mixed-view confirmation.
- These galleries were used for tuning; any correction must be validated on independent photographs.

## 47. Interior v1.5 dark-area guard; crowded-lot outlines rejected (2026-12-21)
- Innova I64: the result was described as "tinted glass lost" in the gallery review; the masks show it was the dark
  leather door top, which both outlines called outside. A genuine part was replaced. Interior v1.5 refuses any
  replacement whose area is mostly dark (median luminance < 120, or half of it below 100) and returns the original.
  Survey of all 58 interiors with two outlines: real scenery medians 173-255, dark share <= 0.30; I64 median 83,
  dark share 0.78. Only I64 changes (tuning photo); 0 changes on the 15 independent photos. Not yet validated on an
  independent failure of the same kind. Baseline + regression script: fixtures/interior-baseline.json,
  scripts/regression-interior.mjs.
- Crowded-lot analysis (20 approved "main vehicle only" outlines): Photoroom's text-guided outline keeps only 0-54%
  of the car (usually the windshield and a wheel) on 20/20 photos. Unusable as evidence; not retried. Overlapping
  objects (Innova I6 tailgate, Camry/Bronco/Avante/Kia Ray backgrounds) stay a manual-review flag.
- Failure registry with causes and tuning/validation sets: fixtures/failure-registry.json.

## 48. Update failed on the PC: out of memory during the build; app was down (2026-12-21)
- What happened: "Update AutoStudio Cloud" stopped the app first, then the build ran out of memory
  ("memory allocation of 14199570 bytes failed"), so the app stayed down until the next attempt. Interior v1.5
  never reached the PC.
- Measured in the cloud: next build peaks at about 0.5 GB above idle (Turbopack 997 MB used, webpack 936 MB).
  The PC fails on 1-14 MB allocations, so the whole machine is out of memory at that moment, not the build alone.
- Fix (update architecture): the cloud now publishes the tested build for each commit on branch "prebuilt"
  (scripts/publish-prebuilt.sh). The PC update downloads and unpacks it instead of building (no build memory),
  keeps the running app up until the new version is ready, reinstalls components only when package-lock.json
  changed, and returns to the previous version if the new one does not answer. Without a matching prebuilt it
  builds into a separate folder with webpack and a 1.5 GB Node limit, still without stopping the app first.
- Verified in the cloud: a build made in one folder starts and answers /api/health from another folder.
  Not yet verified on Windows (first run of the new update).
- First run of the new update on the PC (49199e9): the app answered 500 on every page. Cause: a Turbopack build
  keeps server-only packages (local database, sharp, transformers) as symbolic links inside .next/node_modules;
  Windows' tar does not create those links, so the database package was missing. Fix: builds use webpack (no
  links; verified: a build made in one folder answers /api/health, /studio, /studio/report and /studio/galleries
  with 200 from another folder). The start check now requires a healthy answer (curl -f), so a version that
  answers 500 is rolled back instead of being reported as started.

## 49. Diagnostics on the PC; duplicate HD calls stopped (2026-12-21)
- New read-only /api/system/diagnostics. On the PC: 520 photos, every original present and byte-identical
  (re-hashed), 371 masks and 2,718 result versions all present, no stuck jobs, 22 queued interior outlines waiting
  for Photoroom's next free allowance (00:05 UTC). No set of ~150 render jobs exists in the queue history: every
  job kind and count is listed; nothing is queued apart from the 22.
- Found: 21 exterior photos had the sandbox HD full test sent twice (two approved batches, each sent it again).
  Free sandbox calls, but they used the daily allowance. Fix: an HD result with the same shadow style already
  stored for a photo is reused; only the local analysis runs again. Regression test fails without the fix.

## 50. Local segmentation benchmark; independent outline check; routes (2026-12-21)
- Previous AutoStudio lab (read only): BiRefNet-general-lite 14 s per photo on the PC CPU (ISNet 2.2 s); the
  Intel-graphics run used about 14.5 GB and made the PC lag; it measured speed and repeatability, not accuracy.
- New, same 37 photos (20 crowded-lot exteriors + 17 gallery exteriors incl. known failures):
  - BiRefNet-general-lite: could not run within 8 GB (killed at > 6 GB). Not suitable for this PC.
  - ISNet general-use: 1.3-2.3 s per photo on 2 CPU threads, about 1.1 GB for the process, $0.
  - ISNet as a mask source: unsafe. It drops genuine parts (raised tailgates I56/I58, lower bumpers Kia Ray 46,
    Avante 15) and sometimes includes another car (Camry) or a pillar (C36, Musso).
  - ISNet as an independent check (disagreement >= 3% of the vehicle): found 6 of 9 photos whose Photoroom
    outline has a real problem (other cars kept: Sentra, Outback, Jeep; two vehicles: Ridgeline+Pilot; pillar: C36;
    wheel stopper: Avante 15). Missed I6 (other tailgate on the roof) and the kiosks (C87, C88). 5 false alarms
    (Camry, Kia Ray 46, Musso LD 3, I56, I58). Precision 55%, recall 67%: a review trigger only.
- Not testable here: SAM 2.1, SAM 3, RF-DETR (weights are on huggingface.co, which this session cannot reach;
  RF-DETR also needs PyTorch). Adobe Photoshop: paid subscription, not used without approval.
- Built: independent outline check job ($0, local, one photo at a time), outline_checks table, report card;
  processing routes (src/lib/photo/routes.ts) with per-route requirements and failure handling, shown per photo in
  the gallery manifest; Photoroom text-guided batch types retired (reflections 15/15 failed, main vehicle 20/20).

## 51. AutoLearn failure library and AutoQuality metrics in the app (2026-12-21)
- New tables: photo_evaluations (ground truth from looking at results, kept apart from the owner's approvals) and
  failure_cases (category, route, engine, outline evidence incl. Photoroom uncertainty and the independent check,
  correction, outcome, independent validation, regression). Loaded from fixtures/evaluations-2026-12-21.json and
  fixtures/failure-registry.json with "Load the documented review and failure registry" on the report page.
- /api/studio/quality-metrics: editing success rate (edited correctly / (edited correctly + needs correction);
  unchanged photos excluded), correctly unchanged, preservation (0 changed pixels; visual alterations), false
  approvals (least-severe automatic verdict on a defective result), false rejections (critical verdict on a good
  result), manual intervention, outside calls per photo, cost per 1,000 at list prices, by gallery, category and
  route. Job processing time is now recorded (jobs.started_at). Test proves unchanged photos are not counted.

## 52. Corrections could not be reversed without a code change (21 Dec, evening)
AutoLearn now keeps an engine rule registry (migration 0021): each correction has a version, status (proposed / validated / active / reverted) and a history row for every change. Reverting a rule on the report page turns it off for later results only; earlier results are kept. New rules start as "proposed" and are never switched on automatically. Exterior v5.5 adds `removalAudit` (upper body and tyre pixels changed outside the shadow zone are flagged critical), registered as proposed until the regression run.

## 53. Route recommendations need independent evidence
The report page shows, per processing route, tuning vs independent-validation success. A route can only be suggested for lighter review with >= 100 independent edited photos at >= 95% success, no false approval and no visual alteration; the suggestion is for the owner to decide, never applied automatically.

## 54. Validation photos were many angles of a few vehicles
The five whole validation galleries hold 147 standard exteriors but only 5 vehicles, and the automatic classifier labelled many Hilux and Picanto exteriors wrongly (by-eye review of all 366: Hilux 8 and Picanto 5 real standard exteriors). `fixtures/exterior-validation.json` is a capped set: 100 standard exteriors of 27 vehicles (57 new photos of 22 vehicles plus at most 10 per vehicle from the whole galleries). Its types were reviewed by eye; partial crops, open bonnets and window stickers were left out. It is validation only and never used to tune rules (test enforces no overlap with tuning sets).

## 55. A "proposed" check still raised flags
`removalAudit` ran with full effect while its registry status said "proposed". Proposed checks that support it now run in shadow mode (measured and recorded in the analysis, no flag, no effect on the result); other proposed corrections stay off. The report shows how many rebuilt photos the shadow check would have flagged, as evidence before activation.

## 56. Model downloads
Only files listed in `fixtures/models.json` can be downloaded (pinned Hugging Face revision, licence recorded, LFS sha256 or git sha1 verified; mismatches deleted). SAM 2.1 tiny and RF-DETR medium (ONNX, Apache-2.0) and Roboflow's own RF-DETR-Seg medium (safetensors, Apache-2.0). Evaluation only.

## 57. Segmentation model comparison (36 photos, 9 with a real Photoroom outline problem; 21 Dec, evening)
Correction to 50: BiRefNet-lite failed only inside the 8 GB cloud session; on the PC (15.6 GB) it runs (old lab 14 s, app benchmark about 23 s per photo while other jobs run).
Independent check = flag when the largest disagreement with Photoroom's outline is >= 3% of the vehicle:
| Check | Real problems found | False alarms | Missed |
| --- | --- | --- | --- |
| RF-DETR-Seg medium (Roboflow, Apache-2.0) | 7/9 | 2/27 | I6 (tailgate on roof), C88 (kiosk) |
| ISNet | 6/9 | 5/27 | I6, C87, C88 |
| SAM 2.1 tiny, box from RF-DETR detection | 5/9 | 1/27 | Avante 15, I6, C36, C88 |
| SAM 2.1 tiny, box from Photoroom | 3/9 | 0/27 | (follows Photoroom's own box: not independent) |
| RF-DETR detection "other vehicle covered" | 5/9 | 11/27 | too noisy: overlapping boxes |
| SAM 2.1 AND RF-DETR-Seg | 5/9 | 1/27 | |
Agreement between models did not mean correctness: SAM 2.1 and RF-DETR-Seg agreed with Photoroom on I6 and C88, which are wrong. As mask sources none beats Photoroom on correct photos (median IoU with Photoroom 0.93-0.95; RF-DETR-Seg edges are coarse and it fills the glass). Decision: Photoroom stays the mask source; RF-DETR-Seg is the best independent checker (sandbox CPU: 0.5 s per photo) and replaces nothing until it is validated on the exterior validation batches; it needs an ONNX export before it can run inside the app. Scripts: scripts/segbench/. Raw results: fixtures/segmentation-benchmark-2026-12-21.json.

## 58. Validation library: outdoor used cars
`fixtures/outdoor-validation.json`: 97 exteriors of 64 everyday vehicles photographed outdoors (streets and parking lots, sun and shade, asphalt and cobbles, trees, buildings, other parked cars, vans, pickups, SUVs, wagons, luxury; 1992-2027). CC BY-SA 4.0, Mr.choppers. Validation only. Gaps: few genuine dealership lots, few vehicles older than 2010, mostly European models.

## 59. v5.5 removal audit failed its evaluation
Measured in shadow mode on the 64 rebuilt exteriors it would flag 46 (72%). The audit counts every vehicle pixel the local corrections changed above the wheel line, so the intended glass correction (old background seen through the windows) and edge clean-up count as "removed upper body". As a review trigger that is a 72% false-rejection rate. Status stays "proposed" (shadow mode, no effect). Next version must subtract the glass and edge-clean-up zones before it is evaluated again; it is not activated.

## 60. RF-DETR-Seg runs inside the app (experimental)
Converted to ONNX (scripts/segbench/export.py; file recorded in fixtures/models.json "converted", SHA-256 checked when the app joins the parts). Conversion check on the 36 benchmark photos: subject mask vs the original PyTorch model IoU >= 0.9957, 0 changed verdicts. App (JavaScript) path: 7/9 real problems found, 1/27 false alarm (Musso LD 3; its left edge may really hold part of another vehicle: to be checked), 0.8 s and about 600 MB in the cloud session. Combining it with ISNet adds nothing: every problem ISNet finds RF-DETR-Seg also finds, and "either flags" raises false alarms from 1-2 to 5 of 27. ISNet stays only until RF-DETR-Seg is validated on the exterior batches, then one of them is retired so only one checker runs per photo.

## 61. Shadow-mode bug and v5.5 failure cause
The tyre half of the v5.5 audit still raised a critical flag in shadow mode (the "shadow" guard covered only the roof half). Fixed. Cause of the v5.5 failure: the audit compares the outline before and after ALL local corrections; the ground clean-up (floor reflections removed at the tyres, using Photoroom's basic outline as the "not vehicle" vote) and the glass correction legitimately change pixels at the tyres and windows, so 46 of 64 photos were flagged. A valid audit must exclude the zones those corrections are allowed to change. v5.5 stays proposed; flagged results from the earlier run are being rebuilt.

## 62. One Photoroom call instead of two: not yet safe
The second call (basic outline) is used only as the "not vehicle" vote for the ground clean-up. On 17 photos with the same full-pipeline result: without it, floor strips stay attached under sills and bumpers (mask IoU vs two-call down to 0.938, C88); using RF-DETR-Seg as the vote instead brings the masks close (IoU >= 0.9906) but cuts the bottom of tyres (I6, I14, C60, C88) because its outline is coarse at the ground. Removing genuine tyre pixels is not acceptable, so two calls stay. Next idea to test: use the local vote only away from the tyre contact zones. fixtures/one-call-vs-two-call-2026-12-21.json.

## 63. BiRefNet-lite benchmark complete (124 photos on the PC)
21.3 s per photo (median, PC, while other jobs ran); 10 of 124 flagged. On the 35 benchmark photos it found 5/9 real problems (Sentra, Outback, C36, C87, C88) with 2/27 false alarms (Musso LD 3, Kia Ray 46). It is the only checker that caught the kiosk in C88, which RF-DETR-Seg misses. RF-DETR-Seg OR BiRefNet-lite: 8/9 found, 2/27 false alarms - the best combination so far, but the 3% threshold was chosen on these same photos, so this must be confirmed on the independent validation batches before any decision. BiRefNet-lite is 25x slower than RF-DETR-Seg; if kept it should run only where RF-DETR-Seg finds nothing but other risk signs exist (crowded scene, objects near the vehicle), not on every photo. Still missed by every model: I6 (another tailgate seen above the roof).

## 64. Region-by-region inspection (AutoQuality)
`regionAudit` judges each part of the vehicle against its own size (roof, wheels, both ends, body) and finds recognised objects (other vehicles, people, signs) kept inside the outline. On the 35 tuning photos: "foreign object in outline" marks 4 of the 9 real problems (all also found by the overall check) with 1 false mark; region marks add no new catches and 3 false marks. Decision: region findings are shown as numbered boxes on the before/after slider to tell the reviewer WHERE to look; they raise no flag of their own (they would add false alarms without catching more). A thin-part (antenna) detector based on edges above the roof was tried and dropped: background poles and sign borders touching the roof line triggered it on most photos. Thin accessories still need a different method (see 66). Window holes inside the outline are not counted as missing parts.

## 65. v5.6 removal audit: intended corrections separated from accidental changes
Removals the corrections are allowed to make (see-through glass; ground the independent outline also calls "not vehicle") are excluded. On the 17 local test photos: 0 flags (v5.5: tyre flags on 10 of 17). Still proposed (shadow mode). Limitation: if the independent outline itself is wrong at a tyre, the audit cannot see it; tyres are therefore also protected by the existing "never tyres" rules in the ground clean-up.

## 66. One call vs two: tyre protection does not save the one-call route
Protecting the tyre columns from the RF-DETR-Seg ground vote brings back the floor strips the two-call route removes (C1, C60, C88: mask IoU vs two-call 0.977-0.983, the same as one call without any vote). The floor strips and the tyre contact share the same pixels, so a coarse local outline cannot tell them apart. Two calls stay.

## 67. Shadows differ across a gallery
Measured shadow character (offset, spread, darkness under the car, softness) on 17 photos of two galleries: darkness under the car 0.00-0.29 (City) and 0.07-0.47 (Innova), softness 0.37-0.91 - Photoroom's AI shadow is made per photo, so a set does not look like one studio light. The gallery check now reports direction, softness and darkness differences; "Harmonise" brings every angle's floor shadow toward the set's median darkness (shadow layer only, gain 0.7-1.5, the vehicle is never touched).

## 68. Review workflow and measured review time
The photo page shows region boxes on the before/after slider, the independent check verdicts, and "Looks right (test)" for watermarked sandbox results (recorded as a visual verdict, never as a delivery approval). Each decision records the time from opening the page (capped at 30 min) and whether the photo had findings. "Start reviewing" on the report page opens the queue ordered so likely genuine problems come first; each decision opens the next photo. RF-DETR-Seg now checks every new exterior result automatically (about 2 s); BiRefNet-lite only runs when RF-DETR-Seg sees any region finding or a 1-3% disagreement.

## 69. I6 and C88: two targeted heuristics tried and dropped
I6 (another car's open tailgate above the Innova's roof): Photoroom and RF-DETR-Seg both include it in the subject, and RF-DETR-Seg does not segment the car behind, so neither the overall check nor "foreign object in outline" can see it. A "different-coloured protrusion on the upper outline" heuristic missed it (the tailgate is too large to count as a protrusion) and marked two correct Innova photos. C88 (the front of the City hidden behind a kiosk): a "wheel touching the end of the outline" heuristic missed it and marked 5 correct photos. Both removed. These two cases currently depend on the human reviewer; they are kept as regression cases and as the reason review stays mandatory.

## 70. Simple Production Mode (22 Dec)
/studio/simple: import a gallery (files, folder or ZIP, with the permission basis), choose a background, choose Photoroom only (1 request per exterior photo: HD cutout + Photoroom AI shadow placed on the background, no AutoStudio correction) or Photoroom + AutoStudio (2 requests), approve the batch as usual, review before/after with Photoroom's uncertainty score and the independent check as warnings, approve / needs correction / reject / deliver the original unchanged / apply the AutoStudio corrections to the stored Photoroom result ($0), download the approved gallery as a ZIP. Interiors, details and unclassified photos are never sent through the exterior process. All advanced tools stay under Advanced Mode (/studio).

## 71. Business platform, step 1: original AutoStudio research imported (22 Dec)
Settings → "Import dealerships and research" copies the original AutoStudio database (db + wal + shm) into data/migration/legacy-snapshot-<time>/ and reads only the copy (node:sqlite). Measured on a copy staged from the PC: 682 of 682 dealerships, 10,046 website listings, 67 likes/saves/photo ratings, 794 past searches in 3.2 s; 0 field differences, 0 duplicate websites; a second run adds nothing (682 unchanged, 1.3 s). Rows are matched by original id or website domain; existing AutoStudio Cloud values are never overwritten (only empty fields filled). Discover now has filters (state, inventory, measured photography, original size, website access, status), pagination (50/page) and labels measured / estimate / reported / unknown. "Best match for me" uses learned likes and saves (shown separately; the evidence score is unchanged). Prospects: 8-step pipeline, profile with contacts and sources, permissions with evidence, call/email log with next steps, call script, email draft, quote and follow-up plan from recorded facts only (ported from the original's sales and pricing modules). Nothing is sent or called automatically. Ongoing automatic discovery is not switched on yet.

## 72. Business platform, step 2 (22 Dec)
Import verified on the PC: 682 of 682 dealerships, 10,046 listings, 0 field differences, 0 duplicate websites (Node 26.13 on the PC). Research ported and improved: OpenStreetMap discovery with franchise/chain/broker/RV filters and duplicate prevention by domain and name+city; website checks read robots.txt (merged groups, longest rule) and terms before any inventory page, stop at CAPTCHAs/logins/403/429, max 40 requests per site at ≥2 s; contacts verified on the dealer's own site; inventory counted from the dealer's page; listing photos measured locally (size; RF-DETR-Seg background busyness and other vehicles in shot; images deleted after measuring). Only measured photo problems can qualify a dealership. Both website checks and ongoing discovery are OFF until switched on (Settings → Research), with daily caps. Business jobs run in their own lane, so imports and research no longer wait behind photo inspections. Saving a prospect creates the first call task and moves it to "Ready to contact" when a phone is known. "Best match for me" now blends learned preferences with the evidence score and demotes RV/motorcycle/boat dealers (the first version put an RV dealer first). Portfolio (approved, unwatermarked results only; dealer photos need a recorded publishing permission), Clients workspaces (import per vehicle, process only new photos with the saved background, deliveries, agreements, hand-recorded invoices), Business (received revenue, costs incl. API, profit, outstanding, recurring, volume, acquisition), Settings in sections.

## 73. Website verification, first runs (22 Dec)
Run 1 (20 existing dealerships, saved prospects first): 17 of 20 websites allowed checks; 1 robots.txt block, 1 CAPTCHA and 1 timeout were respected and stopped. Phone numbers confirmed on the dealer's own site for 17. Only 7 had photos measured: the vehicle-page detector missed several platforms ("/detail/", "details-…html", "/498699/2024-…"). Fixed (pattern + fallback to vehicle pages recorded earlier); re-run on the 14 allowed sites measured 7 more. Two inventory mistakes found: a loose "N vehicles" text match (Keller's 138 → 14) and first-page counts on paginated inventories (Universal 75 → 15, Variety 29 → 15). Fixed: loose match removed, a first-page count never lowers a larger earlier count, and a stated count far from the earlier count is kept for a hand check; migration 0029 restores the affected counts. Every measured dealership came out 100% busy: agreement with the original AutoStudio (7/7) does not yet show the measure can tell clean from busy, so a calibration run on dealerships the original found already clean follows. A slip on my side: one click started 4 extra checks from the old version (before the update had installed); I stopped them by switching website checks off.

## 74. Automatic background measure failed calibration and was withdrawn (22 Dec)
Calibration run on 8 dealerships the original AutoStudio had measured as clean (0–12% busy): the new measure (edge share outside the RF-DETR-Seg vehicle mask) called 6 of the 7 it could measure 100% busy. Agreement 1 of 6. It cannot tell clean from busy (textured ground, sky and parked cars all count as edges), so the earlier 7/7 agreement on busy lots meant nothing. Withdrawn: website checks now measure photo size and photo count only; background judgements come from the original AutoStudio's measurement or from your own visual check on the dealership page (listing photos load from the dealer's site in your browser; three buttons: busy / mixed / already clean; labelled "your check"). Migration 0030 restores the earlier judgements, scores, stages and recommendations for the ~27 dealerships the withdrawn measure had changed, keeping the newly measured photo sizes. Also: the main job lane no longer takes slow website research, so photo classification of a new gallery is not stuck behind it (found in the workflow test).

## 75. Complete workflow test with TEST records (22 Dec)
Walked the 13 steps on the PC with a clearly marked TEST dealership and client (simulated research and SIMULATED-stamped processing; no website contacted, no API call). Found and fixed: (1) "Deliver the original unchanged" always failed: the photo_versions kind check did not allow 'original' (migration 0031) — this button had never worked; (2) processing new photos re-processed photos that already had a simulated result (the "already processed" test missed the simulated provider) — the same test now covers it; (3) a new gallery's photo types waited behind slow website research in the job queue; (4) a photo whose type was only 60% certain counted as "waiting" but could not be processed, with no explanation — now shown as "to confirm" with one-click confirmation in the review list; (5) Studio's gallery list mixed 111 validation-library galleries with business galleries — now shows your galleries, test library on request; (6) calling a prospect didn't complete the "Call …" task or move the pipeline on an "Interested" outcome; (7) no proposal step — added a printable proposal page with "I sent it" button; (8) simulated results were labelled "AutoStudio". Test records stayed out of Discover, Prospects, Clients, Home and Business throughout.

## 76. Research safeguards, Visual Review, record accounting (22 Dec evening)
Incident review (4 unwanted checks at 12:09): the page had been updated to a version whose form carried a new field ("which"), but the server was still the previous version (its update click had silently failed). The old server action ignored the field and ran its default "saved prospects first" selection. It was not a second scheduler. Fixes: (1) every research job now carries the authorization generation it was queued under; switching website checks or discovery on/off starts a new generation, so anything queued earlier — by any version of the app — is refused at run time; (2) switching research off cancels queued research jobs immediately; (3) the handler re-checks, immediately before any request: setting on, current generation, not a test record, website not previously refused; (4) a database lease allows only one research scheduler; (5) actions must name their plan explicitly (no defaults); (6) /api/health reports the build ID, and I now confirm the PC is running the new build before using a changed form. Regression tests: off by default, switching off, outdated generation, hand-inserted job, test records and refused sites, two schedulers, reuse of recent verification. Accounting: 682 = 653 not yet decided (the four Discover tabs) + 26 saved prospects + 3 not interested; the test dealership is kept apart. Visual Review added to Discover: one dealership at a time, six listing photos from permitted websites, facts with dates (earlier assessments labelled "not re-checked"), four photography classes and save / maybe / pass, keyboard shortcuts, timing per decision; decisions feed the preference learning separately from the factual tiers; "already professional" or "unsuitable" moves a dealership to Low priority.
