# Photography providers in AutoStudio

AutoStudio coordinates; specialised providers do the image processing.

| Owned by AutoStudio (provider-neutral)            | Done by the provider                 |
|---------------------------------------------------|--------------------------------------|
| Intake, originals kept untouched, attribution     | Background removal / replacement     |
| Free photo check (retake vs. usable)              | Shadow                               |
| Spending limits, approval before any upload       | Window correction (if offered)       |
| Authenticity check of the returned image          | Studio / backdrop rendering          |
| Review, approval, delivery, billing, audit        |                                      |

* Contract: `src/lib/photography/providers.ts` (`PhotographyProvider`, `ProviderInput`, `ProviderOutput`).
* One adapter per provider. Only Photoroom has one today. CarCutter and Spyne are listed as `evaluating` and get an
  adapter only if the side-by-side test (standard 6-photo set) shows they are better.
* Authenticity check for providers that re-frame the car (e.g. angle-matched showrooms): the output must be aligned to
  the original before vehicle pixels can be compared. If a provider can return a mask/cutout layer or the placement,
  use it; otherwise alignment by image registration is needed. Decide this per provider after the test.
* Provider choice will be a setting (per business, later per client). Until then the active provider is Photoroom.
