// Server-side configuration. Secret VALUES never leave this module except to the provider module that needs them;
// the UI only ever learns whether a secret is set. Nothing here is imported by client components.
import path from "node:path";

export type SecretName =
  | "DATABASE_URL"
  | "SUPABASE_URL"
  | "SUPABASE_ANON_KEY"
  | "SUPABASE_SERVICE_ROLE_KEY"
  | "PHOTOROOM_API_KEY"
  | "PHOTOROOM_LIVE_TRIAL_KEY"
  | "PHOTOROOM_PRODUCTION_KEY"
  | "OPENAI_API_KEY"
  | "STRIPE_SECRET_KEY"
  | "STRIPE_WEBHOOK_SECRET"
  | "CANVA_CLIENT_ID"
  | "CANVA_CLIENT_SECRET"
  | "ADOBE_CLIENT_ID"
  | "ADOBE_CLIENT_SECRET";

export const SECRET_NAMES: SecretName[] = [
  "DATABASE_URL", "SUPABASE_URL", "SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY", "PHOTOROOM_API_KEY", "PHOTOROOM_LIVE_TRIAL_KEY", "PHOTOROOM_PRODUCTION_KEY",
  "OPENAI_API_KEY", "STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "CANVA_CLIENT_ID", "CANVA_CLIENT_SECRET",
  "ADOBE_CLIENT_ID", "ADOBE_CLIENT_SECRET",
];

export function secret(name: SecretName): string | undefined {
  const v = process.env[name]?.trim();
  return v ? v : undefined;
}

export function isSet(name: SecretName): boolean {
  return secret(name) !== undefined;
}

/** Where local files live (database, originals, edited photos). Outside the repo's tracked files. */
export function dataDir(): string {
  return path.resolve(process.env.AUTOSTUDIO_DATA_DIR?.trim() || path.join(/*turbopackIgnore: true*/ process.cwd(), "data"));
}

export type DbMode = "postgres" | "embedded";
export function dbMode(): DbMode {
  return isSet("DATABASE_URL") ? "postgres" : "embedded";
}

/** Stripe: only test-mode keys are accepted until live payments are explicitly approved in a later phase. */
export function stripeKeyProblem(): string | null {
  const k = secret("STRIPE_SECRET_KEY");
  if (!k) return null;
  if (k.startsWith("sk_live_") || k.startsWith("rk_live_")) {
    return "A LIVE Stripe key is configured. AutoStudio Cloud only accepts test-mode keys (sk_test_/rk_test_) at this stage.";
  }
  if (!k.startsWith("sk_test_") && !k.startsWith("rk_test_")) return "STRIPE_SECRET_KEY does not look like a Stripe test key.";
  return null;
}

/** Photoroom: sandbox keys are prefixed "sandbox_" (free, watermarked). */
export function photoroomIsSandbox(): boolean {
  return (secret("PHOTOROOM_API_KEY") ?? "").startsWith("sandbox_");
}

/** Remove any configured secret value from a string before it is stored or shown (e.g. provider error messages). */
export function redact(text: string): string {
  let out = text;
  for (const n of SECRET_NAMES) {
    const v = secret(n);
    if (v && v.length >= 6) out = out.split(v).join(`[${n}]`);
  }
  return out.replace(/\b(sk|rk|pk)_(live|test)_[A-Za-z0-9]{6,}/g, "[stripe-key]")
    .replace(/\bsk-[A-Za-z0-9_-]{12,}/g, "[openai-key]")
    .replace(/\bsandbox_[A-Za-z0-9]{8,}/g, "[photoroom-key]");
}
