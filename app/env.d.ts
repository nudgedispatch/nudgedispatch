/** Bindings for the Nudge Dispatch Worker. Values stay in the host, never in git. */
interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(column?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
  run(): Promise<{ success: boolean }>;
}

interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<T[]>;
}

export interface NudgeEnv {
  DB: D1Database;
  /** Private R2 bucket for driver documents (migration 0023). Absent: uploads answer 503. */
  DOC_BUCKET?: { put(key: string, value: Uint8Array, options?: unknown): Promise<unknown>; get(key: string): Promise<{ body: ReadableStream } | null> };
  /** Workers AI, used to read document expiry dates. Absent: every upload goes to human review. */
  AI?: { run(model: string, input: unknown): Promise<unknown> };
  /** Bearer token for the non-UI admin API. Empty means that API stays hidden. */
  ADMIN_TOKEN?: string;
  /** Comma-separated platform admin emails. Unset or empty means nobody is a platform admin. */
  PLATFORM_ADMIN_EMAILS?: string;
  /** Bland SMS. Unused while SMS_MODE is off. */
  BLAND_API_KEY?: string;
  BLAND_FROM_NUMBER?: string;
  /** off (default) | test | live. This repo ships off. */
  SMS_MODE?: string;
  SMS_TEST_ALLOWLIST?: string;
  BLAND_API_BASE?: string;
  /** Google Routes API for distance quotes. Absent means distance quotes are skipped. */
  GOOGLE_MAPS_SERVER_KEY?: string;
  /** sk_ or rk_ test or live key. A live key is used only when STRIPE_MODE is live. */
  STRIPE_SECRET_KEY?: string;
  ASSISTED_BOOKING_PRICE_ID?: string;
  NUDGE_CHAT_URL?: string;
  /** Unset allows test keys only. Set to live together with a live secret key. test also allowed. */
  STRIPE_MODE?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  /** Customer portal configuration id for the same Stripe mode as the secret key. */
  STRIPE_PORTAL_CONFIGURATION?: string;
  STRIPE_CARD_PAYMENT_CONFIGURATION?: string;
  STRIPE_API_BASE?: string;
  /** Turnstile site key for the public signup page. Empty disables the widget. */
  TURNSTILE_SITE_KEY?: string;
  /** Turnstile secret. Empty skips verification (local tests). */
  TURNSTILE_SECRET_KEY?: string;
  /** "on" emails nudgedispatch@gmail.com when a trial is canceled (needs RESEND_API_KEY; CANCEL_NOTIFY_FROM defaults to Resend's test sender). Off by default. */
  CANCEL_NOTIFY?: string;
  CANCEL_NOTIFY_TO?: string;
  CANCEL_NOTIFY_FROM?: string;
  RESEND_API_KEY?: string;
  /** Concierge admin invite email: sender (defaults to CANCEL_NOTIFY_FROM, then Resend test sender). "off" in CONCIERGE_INVITE_EMAIL turns emailing off. */
  CONCIERGE_INVITE_FROM?: string;
  CONCIERGE_INVITE_EMAIL?: string;
  /** Tests only (localhost): stand-in for api.resend.com. */
  CB_RESEND_TEST?: string;
  /** Override Turnstile siteverify URL (tests). */
  TURNSTILE_VERIFY_URL?: string;
  /** PayPal invoicing: off (default, hidden) | mock (preview, no network) | sandbox | live. */
  PAYPAL_MODE?: string;
  /** Base64 32-byte AES-GCM key that encrypts each fleet's PayPal app secret in D1. Worker secret only. */
  PAYPAL_CREDENTIALS_KEY?: string;
  /** Override the PayPal API host (tests only). */
  PAYPAL_API_BASE?: string;
}
