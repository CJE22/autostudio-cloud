import type { Db } from "@/lib/db";

export type ProviderId = "supabase" | "photoroom" | "openai" | "stripe" | "canva" | "adobe";

export type ReadinessState =
  | "not_configured"   // credentials missing
  | "configured"       // credentials present, not yet verified by a real call
  | "needs_authorization" // e.g. Canva: you must approve access in your browser (OAuth)
  | "unavailable"      // the account type does not include API access
  | "blocked";         // configured in a way the app refuses (e.g. a LIVE Stripe key)

export interface Readiness {
  state: ReadinessState;
  note: string;
  sandbox?: boolean;
  /** Environment variable NAMES (never values) that still need to be set. */
  missing: string[];
}

export interface CheckResult { ok: boolean; message: string; details?: Record<string, unknown> }

export interface ProviderModule {
  id: ProviderId;
  name: string;
  role: string;
  /** Pure, offline: what is configured. Never makes a network call. */
  readiness(): Readiness;
  /** A free, read-only call that proves the credentials work. Only ever run when you press "Test connection". */
  check?(ctx: { db: Db; fetch: typeof fetch }): Promise<CheckResult>;
}
