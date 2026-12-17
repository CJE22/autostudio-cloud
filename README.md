# AutoStudio Cloud

Private business platform for an automotive digital-merchandising company: dealership discovery, prospects and
sales packages, clients and permissions, studio photography through established AI services, quality control with
human approval, billing and business reporting.

This is a **separate project** from the original AutoStudio app. It never changes the original. It only reads from it,
through `npm run migrate:inspect`.

## Run it on Windows

You need Node.js 20.9 or newer. Check with `node -v` in PowerShell.

```powershell
cd $HOME\Documents
git clone https://github.com/CJE22/autostudio-cloud AutoStudioCloud
cd AutoStudioCloud
npm install
copy .env.example .env.local      # optional; the app runs with every value empty
npm run build
npm start                         # then open http://127.0.0.1:3000
```

For development with live reload, use `npm run dev` instead of `build` and `start`.

The app listens only on `127.0.0.1`, so other devices on your network can't reach it.

## Credentials (never in chat, never in git)

Put keys **only** in `.env.local`. Git ignores that file. The app reads it on the server and never sends values to the
browser. The Settings page shows only *whether* a key is set.

`npm run check:env` prints the same overview in the terminal without printing any value.

| Service | What to create | Cost |
|---|---|---|
| Supabase | A free project → `DATABASE_URL` (Connect → URI), `SUPABASE_URL`, `SUPABASE_ANON_KEY` | Free plan; pauses after 7 days idle |
| Photoroom | An API key in the API dashboard. Add `sandbox_` in front for free, watermarked tests | Sandbox free (1,000/month, 100/day) |
| OpenAI | An API key at platform.openai.com | Separate from ChatGPT; needs prepaid API credit |
| Stripe | A **sandbox** secret key (`sk_test_…`) | Free; live keys are refused |
| Canva | A *Public* integration in the Developer Portal, kept in draft (Phase 3) | Free |
| Adobe | Not possible without an Enterprise agreement; leave empty | n/a |

After adding keys, restart the app. In **Settings**, press **Test connection**. Each test makes one free, read-only
request.

## Switching from the local database to Supabase

With `DATABASE_URL` empty, the app stores data in a built-in Postgres-compatible database in `.\data`. To move to
Supabase:

1. Set `DATABASE_URL` (plus the URL and anon key) in `.env.local`.
2. Run `npm run db:migrate`.
3. Restart the app.

The same SQL in `supabase/migrations/` builds both databases. Every table has Row Level Security on with no public
policies, so the public key can read nothing.

## Safety built in

- **Spending limits** are $0 per service by default. Every external call is checked against the limit first, and every
  call is recorded in the AI usage costs.
- **Stripe** runs in test mode only. A live key is blocked.
- **Background jobs** are stored in the database. A duplicate request (same idempotency key) is not queued twice.
  Failed jobs are retried with backoff. A job interrupted by a restart or crash resumes from its last checkpoint.
- **Photography rules:** originals are stored once and never overwritten, and every edit is a separate file. Branding
  is a separate layer. Human approval is always required before delivery. Watermarked sandbox output can never be
  delivered.
- **Permissions:** a client's photos may go to an outside AI service only with a recorded `external_ai` permission
  that has evidence.

## Commands

| Command | What it does |
|---|---|
| `npm run dev` / `npm start` | The website (with its background job runner) |
| `npm run db:migrate` | Apply database migrations |
| `npm run check:env` | Show which keys are set (names only) |
| `npm run migrate:inspect` | Read-only inventory of the original AutoStudio (it must be running) |
| `npm run worker` | Separate worker process (with Supabase and `JOB_RUNNER=external`) |
| `npm test` | Unit and integration tests |
| `npm run typecheck` | TypeScript checks |

See `docs/AUDIT.md` for the technical audit, provider findings and the phase plan.
