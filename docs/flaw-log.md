# Photography flaw log

Every flaw found by visual inspection: where, cause, the correction tried, and whether it worked.
Status: open · fixed (kept as a regression case) · not fixable from the photo · rejected idea.

| # | Flaw | Seen on | Cause | Correction tried | Result | Status |
|---|---|---|---|---|---|---|
| 1 | Long, hard, dark shadow in the sun's direction | GR86, Lexus, RAV4, Jeep (v4) | Photoroom automatic shadow follows the light in the original photo | Photoroom documented shadow settings (5 styles) | Testing (style batch) | open |
| 2 | Vehicle small in frame (~55–65% width) | GR86, Lexus (v4) | Frame grew to keep the long shadow inside | v5 framing: 86% target, shadow may not shrink the vehicle below 82% | Larger vehicle on Jeep/RAV4; GR86/Lexus still limited by shadow | partly fixed (v5 draft) |
| 3 | Plain gradient background, unlike the benchmark | all (v4) | Untextured studio render | v5 soft gray booth: plaster wall, light floor, soft seam | Closer to the benchmark (design photos only) | v5 draft, needs validation |
| 4 | Wall texture blotchy on 1920 px photos | Lexus (v5) | Texture contrast too high at small sizes | Wall texture 6 → 4 | Subtler in close-ups | v5 draft |
| 5 | AutoStudio's own shadow: blotchy, ground pattern visible | GR86, Lexus, RAV4 | Own shadow model guesses ground contact | Rejected: Photoroom's shadow kept | — | rejected idea |
| 6 | Cobblestone texture under the front bumper | RAV4 | Photoroom HD cutout keeps dark ground under the car | Independent-outline ground check (needs sandbox outline) | Waiting for the RAV4 outline batch | open |
| 7 | Background visible through the windshield | Jeep, RAV4 | Genuine see-through glass; Photoroom has no window setting | Keep original glass, flag for review | Correctly flagged | not fixable automatically |
| 8 | Bright building reflection in the windshield | Lexus | Genuine reflection | Kept (genuine), flagged | — | not a flaw of editing |
| 9 | Second vehicle / cut off / display stand | Honda, Ram | Unsuitable original photo | Photo check marks Retake | Detected | not fixable from the photo |
