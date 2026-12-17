# AutoStudio Cloud — technical audit and Phase 1 report (16 Dec 2026)

## 1. Provider access: what the existing accounts actually allow

I checked each provider's official documentation on 16 Dec 2026. A regular subscription was never assumed to include
API access.

| Provider | API available on your account type? | Free testing | What it needs from you | Notes |
|---|---|---|---|---|
| **Photoroom** | Yes, through the API dashboard. This is separate from the app subscription. | Sandbox: 1,000 calls/month, 100/day, watermarked output. Use the key with a `sandbox_` prefix. | An API key | Production calls are billed per image on a monthly API plan. According to Photoroom, images sent through the API are not used for model training. |
| **Adobe** (Photoshop / Firefly APIs) | **No.** These require an Enterprise Term License Agreement that includes Firefly Services. A Creative Cloud subscription does not include API access. | None | Not obtainable without an enterprise contract | The module stays "unavailable". Masking, compositing and background work must come from Photoroom or an in-house compositor. |
| **Canva** (Connect APIs) | Yes, as a **Public** integration in draft state, for your own use. Private integrations need Canva Enterprise. | Free | Client ID and secret, then your approval in Canva (OAuth) | Phase 3. Reviews are only needed to publish in Canva's marketplace. |
| **OpenAI** | Yes, but **billed separately from ChatGPT**. A ChatGPT subscription does not cover API usage. | No free tier to rely on | An API key and prepaid API credit (a spend you must approve) | Blocked by the $0 limit until you raise it. |
| **Supabase** | Yes | Free plan: 2 active projects, 500 MB database, 1 GB file storage, 5 GB egress | Project URL, anon key, connection string | Free projects pause after 7 days without activity. 1 GB storage is too small for photo volumes, so photos stay on the PC for now. |
| **Stripe** | Yes | Sandboxes / test mode: free, no real money | A test secret key (`sk_test_…`) | Live keys are refused in code. |
| **GitHub** | Yes | Private repos are free | n/a | `CJE22/autostudio-cloud`. Read and write access was verified on 16 Dec 2026. |

## 2. The original AutoStudio (inspected read-only through its GET API and source; nothing changed)

- **Data:**
  - 682 dealerships: 46 New, 4 Researching, 628 Awaiting Permission, 1 Interested, 3 Lost;
  - 26 favorites;
  - 532 photos in 13 projects;
  - 43 backgrounds;
  - 33 AutoLearn experiment records.
- **Schema:** 48 SQLite tables. About 10 are worth migrating. The rest are lab, benchmark, AutoTest and cache tables.
- **Reused directly in the new schema:** the six permission scopes (`automated_access`, `photos`, `branding`,
  `ongoing`, `external_ai`, `publishing`) and the four authorization bases (`own_photos`, `dealer_written_permission`,
  `dealer_provided_folder`, `test_image`).
- **Recommended to migrate (only with your approval):**
  - dealerships, deduplicated by domain;
  - saved, liked and rejected decisions;
  - contact log;
  - recorded permissions with evidence;
  - revenue;
  - background assets you own;
  - AutoLearn outcomes as read-only history;
  - photography reference notes.
- **Not migrated:** RF-DETR, SAM, BiRefNet and the OpenVINO lab; benchmark and AutoTest tables; caches.
- `npm run migrate:inspect` repeats this inventory at any time. It writes counts and field names only, with no
  customer records.

## 3. Architecture decisions

- **Next.js 16 + TypeScript**, server components, server actions. There are 5 runtime dependencies: `next`, `react`,
  `react-dom`, `postgres` and `@electric-sql/pglite`. There is no UI framework and no local AI model.
- **One database interface, two backends:**
  - Supabase Postgres through `DATABASE_URL`, used on the server only;
  - an embedded Postgres-compatible database (PGlite) in `.\data`, so the app is usable before any account is
    configured.

  Both run identical SQL migrations. The local database is locked to one process at a time, which prevents damage.
- **Persistent job queue** in the `jobs` table:
  - idempotency keys prevent duplicates;
  - `FOR UPDATE SKIP LOCKED` claiming is safe with several workers;
  - exponential backoff, maximum attempts, checkpoints and stale-job recovery after a crash, restart or sleep;
  - budget errors are not retried automatically.

  The runner lives inside the web server (the work is network-bound, so pages stay fast) or as a separate
  `npm run worker` once the app uses Supabase.
- **Replaceable provider modules:**
  - each has `readiness()`, which works offline and never calls the network;
  - each has an optional `check()`: one free, read-only request, made only when you press Test connection.
- **Spending guard** in front of every external call:
  - the monthly limits default to $0;
  - free sandbox allowances are counted;
  - every call is recorded in `usage_events`.
- **Secrets** live only in `.env.local` (git-ignored):
  - values are redacted from every stored message;
  - an automated check confirms that no secret value appears in the pages or in the browser JavaScript.
- **Row Level Security** is on for every table with no public policies.

## 4. Phase 1 test results (run in a clean build environment)

| Test | Result |
|---|---|
| TypeScript (`tsc --noEmit`) | Pass |
| Unit/integration tests (`npm test`) | 24/24 pass. Covers schema, duplicate prevention, job queue (dedupe, checkpoints, retry/backoff, max attempts, crash recovery, cancel), spending guard, provider readiness, live-Stripe refusal, secret redaction, and mocked connection checks proving that unconfigured providers are never called. |
| Production build (`next build`) | Pass, no warnings |
| End-to-end in a real browser | 28/28 pass. Covers all 8 pages; no secret in pages or bundles; Save moves a dealership to Prospects; tasks complete; live Stripe key blocked; Adobe unavailable; Photoroom sandbox detected; spending limit saved; unbuilt automations can't be switched on; background job runs; backup created; no browser errors. |
| Persistence and locking | Data survives a server restart. A second process is refused while the database is open, and a stale lock is taken over. |
| Page response (server, local DB) | 10–60 ms per page after the first load |

## 5. Genuinely functional now vs. not yet connected

**Working now:**
- the 8-section interface;
- database and migrations;
- Discover Save/Reject, with each decision recorded for learning;
- Prospects list;
- task completion;
- spending limits;
- usage and cost ledger;
- connection tests (they work once you add keys);
- job queue with recovery;
- backups of the local database;
- read-only legacy inspection.

**Not connected yet, and labelled that way in the app:**

| Phase | Capability |
|---|---|
| 2 | Photoroom processing |
| 3 | Canva |
| 4 | Automatic discovery |
| 5 | Sales-package generation and portfolio |
| 6 | Client onboarding and bulk processing |
| 7 | Stripe invoices and subscriptions |
| 9, after approval | Sign-in for cloud hosting |

Every automation switch is off and cannot be turned on until its phase is built.

## 6. Costs, limitations and blockers

- **Cost so far:** $0. Nothing was purchased and no paid API was activated.
- **Adobe APIs are blocked by licensing.** This needs an enterprise agreement. Recommendation: do without Adobe and
  use Photoroom plus an in-house compositor.
- **OpenAI requires prepaid API credit.** Research, analysis and sales materials (Phases 4–5) need you to approve a
  budget.
- **Photoroom sandbox output is watermarked.** It is suitable for evaluating quality, not for delivery. Production
  needs a paid API plan, which needs your approval.
- **Supabase free storage (1 GB) is too small for photo libraries.** Originals and edits stay on the PC until cloud
  storage is approved.
- **Local database:** one process at a time. With Supabase, the web server and a worker can run separately.
- **No sign-in yet.** The app is reachable only from this PC (127.0.0.1). Authentication through Supabase Auth is
  required before any cloud hosting.
