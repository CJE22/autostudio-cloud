# Phase 2 — Photography workspace and Photoroom sandbox (16 Dec 2026)

**Status:** built and tested with a local stand-in for Photoroom. **Not yet run against the real Photoroom sandbox.**
That needs your sandbox key and your approval of a test batch. Nothing here is production-ready until we have both
reviewed the genuine before-and-after results.

## How a photo is processed

1. **Original.**
   - The photo is stored once, by its fingerprint (SHA-256), and made read-only. Duplicates are recognised.
   - It must carry an authorization:
     - *own photos*;
     - *licensed test photo*;
     - *dealer written permission*;
     - *dealer-provided files*.
   - A dealership's photo can go to an outside service only if that dealership has a recorded **external AI**
     permission with evidence.
2. **Approval.**
   - You select photos and press **Prepare Photoroom test**.
   - A batch page lists exactly what would be sent: which files, total size, which Photoroom endpoints, the purpose,
     the number of calls, and the free calls left today.
   - **Nothing leaves the computer until you tick the confirmation and press Approve.** The approval text is stored.
   - Every job checks that its photo is covered by an approved batch before any call.
3. **Mask from Photoroom (sandbox).**
   - The app makes one call to `POST https://sdk.photoroom.com/v1/segment` with `channels=alpha`, `size=full`.
   - Only the vehicle **outline** comes back. Photoroom's `x-uncertainty-score` is recorded.
   - A mask that exists is never requested again.
   - Only a `sandbox_` key is accepted, and the daily limit of 100 free calls is enforced. A production (paid) key is
     refused before any call.
4. **Studio composite (deterministic, on this PC, no AI).**
   - Every pixel the mask marks as vehicle (mask ≥ 250/255) is **copied unchanged** from the original. Only edge
     pixels are blended with the new background.
   - The vehicle is never scaled, sharpened, recoloured, relit or retouched. Framing is done by extending or cropping
     the canvas around the vehicle.
   - The studio is drawn to match the camera. Tyre contact points are found in the mask (dark pixels just above the
     lowest points). They set the ground line and the floor horizon, and from them the app draws:
     - contact shadows;
     - a soft underbody shadow;
     - a light pool;
     - an optional faint floor reflection (the vehicle mirrored, background layer only).
   - A photo that cuts the vehicle off stays flush with the frame edge; the missing part is never invented.
5. **Inspection.**
   - Every result is checked automatically:
     - vehicle pixels compared with the original, one by one;
     - vehicle cut off by the original photo;
     - extra objects or a second vehicle kept in the mask;
     - semi-transparent glass (the old background may show through);
     - holes inside the outline;
     - edge-halo risk (old background colour in the edge pixels);
     - ground contact not confirmed;
     - low resolution;
     - small vehicle;
     - Photoroom uncertainty;
     - sandbox watermark.
   - Close-ups are made of each tyre, the roofline and mirrors, and the worst edge, as original | result pairs.
6. **Your review.**
   - The before/after slider shows the original aligned with the result.
   - Mark each result **acceptable / needs correction / unacceptable**, and tick the flaws you see: missing part, old
     background on the vehicle, background through windows, halo, rough edges, floating, wrong shadow, perspective,
     reflection, extra object, cut off, lighting mismatch, watermark, vehicle altered.
   - **Test report** totals everything: automatic findings, your flaw counts and failed jobs.
7. **Manual correction (Adobe or any editor).**
   - Download the mask, correct it in Photoshop (white = vehicle) and upload it.
   - The result is rebuilt from the original pixels. Nothing is sent anywhere.
8. **Photoroom's own compositing (optional comparison).**
   - One extra call per photo: our empty gray studio as `background.imageFile`, plus `shadow.mode=ai.soft`,
     `outputSize=originalImage`, `referenceBox=originalImage`.
   - Relight, beautify, upscale, expand and AI backgrounds are **not** requested.
   - The app measures how much Photoroom changed the vehicle pixels and flags it.

## Reusable studio backgrounds

These three are stored in the database as settings and drawn to match each photo's camera:

- **Showroom gray:** gallery wall, perspective floor, faint gloss.
- **White cove:** bright seamless sweep.
- **Dark showroom:** charcoal wall, glossy dark floor, stronger reflection.

None contains third-party images.

## The 35 challenge test photos

These are openly licensed photos already stored in the original AutoStudio: CC0, CC BY, CC BY-SA and public domain,
from Wikimedia Commons. The app copies them read-only and checks each one against its fingerprint. They cover:

| Challenge | Photos |
|---|---|
| Crowded background | Auto shows: Jeep NYIAS, NAIAS, Ram at Paris, Highlander NYIAS, Geneva. Also a parking lot. |
| Dark vehicles | Elantra Space Black, Equinox Mosaic Black, Explorer Tuxedo Black, Wrangler black, Lexus RX black, Outback Crystal Black |
| White vehicles | Explorer Oxford White, Equinox Summit White, Rogue Glacier White, Optima Snow White, Lexus RX white, 3 × GR86 |
| Trucks | F-150 Super Cab, F-150 SuperCrew, F-150 Crew, Ram Bighorn, Ram Rebel |
| SUVs | RAV4 (3840 px), Explorer, Sorento, Highlander, Wrangler ×3 (mirrors, spare wheel, open frame) |
| Sports cars | Toyota GR86, front, rear and in a showroom |
| Sedans | Elantra, Altima |
| Two vehicles in one photo | Honda Ridgeline + Pilot |

## Tests run (sandbox, with a local Photoroom stand-in that returns pre-made masks; it is NOT Photoroom)

- **Unit and integration tests:** 34/34 pass. The approval and safety gates were each tested; in every case no call
  was made:
  - no approved batch;
  - a production key;
  - a dealer photo without permission;
  - the daily allowance used up.

  Also covered:
  - one mask call per photo, never repeated;
  - 3 results per photo;
  - vehicle pixels identical in every result, re-verified from the saved lossless file;
  - a cut-off vehicle flagged and never extended;
  - extra objects flagged;
  - originals read-only and duplicates recognised;
  - the Canva PKCE URL;
  - the Phase 1 tests.
- **End-to-end Studio test in a real browser:** 17/17 pass.
  - Import: 22 of the 35 files were available in the test environment; the other 13 were reported as "not found",
    honestly.
  - The batch page shows everything before approval, and nothing was sent before approval.
  - 3 photos × 3 studios processed in 64 s, with exactly 3 mask calls, all with a sandbox key.
  - **The website stayed responsive while processing:** health checks had a median of 5 ms (p95 19 ms, max 44 ms over
    248 checks), and the Studio page loaded in a median of 104 ms (max 154 ms).
  - The report showed 9/9 results with identical vehicle pixels. The slider, close-ups, review form and
    full-resolution download all worked, with no browser errors.
- **Phase 1 end-to-end test:** 28/28 still pass.

## Canva (verified from official documentation; your account itself is checked when you press Connect Canva)

| What | Your plan |
|---|---|
| Connect APIs through a **Public** integration in draft, for your own use | Available without an upgrade; no review needed |
| Upload assets, create designs, export (PDF/PNG/JPG), list designs | Available |
| Autofill from brand templates | Canva's documentation conflicts: newer pages say Pro/Teams/Enterprise, older ones say Enterprise only. The app reads your real capabilities (`/v1/users/me/capabilities`) after you connect. |
| Private integrations | Canva Enterprise only (not needed) |

To connect:
1. In Canva's Developer Portal, create a Public integration.
2. Enable the scopes shown in Settings.
3. Add the redirect URL `http://127.0.0.1:3000/api/canva/callback`.
4. Put the client ID and secret in `.env.local` (Edit API keys).
5. Press **Connect Canva**. The app then lists exactly what your plan allows. Nothing is created in Canva in this phase.

## Adobe

The Photoshop and Firefly APIs require an Enterprise agreement, which has not been purchased. Adobe is supported as a
**manual** correction tool through mask download and upload, as described above.

## Known limitations and open problems (honest list)

- **Photoroom masks have not been tested yet.** Quality depends on them, and the sandbox mask may be watermarked.
  Photoroom does not document whether the watermark is in the mask. Glass and wheel handling are unknown until we see
  real results. Photoroom also says that masks skip the edge matting that its cutouts get, so edges may be harder.
- **Shadows and reflections are rule-based.** In my stand-in tests they ground the car much better than before, but
  close-ups still show a shadow wedge beside some tyres. Floor reflections on white cars are faint.
- **The edge-halo check is not calibrated yet.** It warns on most photos. Its threshold will be set from the real
  Photoroom results and your reviews.
- **Speed:** 3–10 s per result on this cloud test machine. Large originals, such as 3571×1855, are the slowest. Your
  PC should be similar. This has not been optimised yet.
- **Sandbox results can never be delivered.** They are watermarked, and the app marks them "not deliverable".
  Delivering real results needs a paid Photoroom API plan, which needs your approval.
- **Photos reach Photoroom in full resolution.** That is up to about 4 MB each for the GR86 files.
- **The launcher has not been tested on Windows.** It is plain `.cmd` scripts (no PowerShell), written for Windows 11
  with Node.js and Git installed. It will be confirmed on your PC.
