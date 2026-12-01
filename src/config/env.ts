import dotenv from "dotenv";
import { z } from "zod";

dotenv.config({ override: true });

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  APP_ENV: z.enum(["development", "staging", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(4000),
  HOST: z.string().default("0.0.0.0"),
  TLS_CERT_FILE: z.string().optional(),
  TLS_KEY_FILE: z.string().optional(),
  APP_BASE_URL: z.string().default("http://localhost:4000"),
  PASSWORD_RESET_REDIRECT_URL: z.string().default("nlbb://reset-password"),
  ALLOWED_ORIGINS: z.string().optional(),
  TRUST_PROXY: z.string().optional(),
  EMAIL_FROM: z.string().optional(),
  EMAIL_REPLY_TO: z.string().optional(),
  RESEND_API_KEY: z.string().optional(),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().positive().optional(),
  SMTP_FALLBACK_PORT: z.coerce.number().int().positive().optional(),
  SMTP_SECURE: z
    .string()
    .optional()
    .transform((v) => (v ?? "false").toLowerCase() === "true"),
  SMTP_REQUIRE_TLS: z
    .string()
    .optional()
    .transform((v) => (v ?? "false").toLowerCase() === "true"),
  SMTP_IGNORE_TLS: z
    .string()
    .optional()
    .transform((v) => (v ?? "false").toLowerCase() === "true"),
  SMTP_TLS_REJECT_UNAUTHORIZED: z
    .string()
    .optional()
    .transform((v) => (v ?? "true").toLowerCase() !== "false"),
  SMTP_CONNECTION_TIMEOUT_MS: z.coerce.number().int().positive().optional(),
  SMTP_GREETING_TIMEOUT_MS: z.coerce.number().int().positive().optional(),
  SMTP_SOCKET_TIMEOUT_MS: z.coerce.number().int().positive().optional(),
  SMTP_USER: z.string().optional(),
  SMTP_PASSWORD: z.string().optional(),
  PAYMENTS_ENABLED: z
    .string()
    .optional()
    .transform((v) => (v ?? "true").toLowerCase() !== "false"),
  MPESA_ENABLED: z
    .string()
    .optional()
    .transform((v) => (v ?? "true").toLowerCase() !== "false"),
  DATABASE_URL: z.string().optional(),
  DATABASE_POOL_MAX: z.coerce.number().int().positive().default(10),
  REDIS_URL: z.string().optional(),

  SUPABASE_URL: z.string(),
  SUPABASE_SERVICE_ROLE_KEY: z.string(),
  SUPABASE_JWT_SECRET: z.string().optional(),
  SUPABASE_ANON_KEY: z.string().optional(),
  SUPABASE_USER_AVATAR_BUCKET: z.string().default("user-avatars"),
  SUPABASE_PROVIDER_AVATAR_BUCKET: z.string().default("provider-avatars"),
  SUPABASE_PROVIDER_COVER_BUCKET: z.string().default("provider-covers"),
  SUPABASE_PROVIDER_GALLERY_BUCKET: z.string().default("provider-gallery"),

  MPESA_SIMULATE: z
    .string()
    .optional()
    .transform((v) => (v ?? "true").toLowerCase() !== "false"),
  MPESA_ENV: z.enum(["sandbox", "production"]).default("sandbox"),
  MPESA_CONSUMER_KEY: z.string().optional(),
  MPESA_CONSUMER_SECRET: z.string().optional(),
  MPESA_SHORTCODE: z.string().optional(),
  MPESA_PASSKEY: z.string().optional(),
  MPESA_CALLBACK_URL: z.string().optional(),
  MPESA_CALLBACK_SECRET: z.string().optional(),
  ADMIN_API_KEY: z.string().optional(),
  ADMIN_API_KEY_ENABLED: z
    .string()
    .optional()
    .transform((v) => v?.toLowerCase() === "true"),
  REQUIRE_ACTIVE_USER: z
    .string()
    .optional()
    .transform((v) => (v ?? "true").toLowerCase() !== "false"),
});

const parsedEnv = envSchema.parse(process.env);

if (Boolean(parsedEnv.TLS_CERT_FILE?.trim()) !== Boolean(parsedEnv.TLS_KEY_FILE?.trim())) {
  throw new Error("Set both TLS_CERT_FILE and TLS_KEY_FILE to enable HTTPS.");
}

const isLiveHost =
  parsedEnv.APP_ENV === "production" ||
  parsedEnv.NODE_ENV === "production" ||
  parsedEnv.MPESA_ENV === "production";

// Live go-live guardrails: never simulate STK on a live host, and always
// require a callback secret in production so forged callbacks cannot activate
// subscriptions during kill-switch/rollback windows.
if (isLiveHost && parsedEnv.MPESA_SIMULATE) {
  // eslint-disable-next-line no-console
  console.warn(
    "[mpesa] MPESA_SIMULATE=true is not allowed on a live host (APP_ENV/NODE_ENV/MPESA_ENV=production). Forcing simulate off."
  );
}

if (isLiveHost && !parsedEnv.MPESA_CALLBACK_SECRET?.trim()) {
  throw new Error(
    "MPESA_CALLBACK_SECRET is required on a live host (APP_ENV, NODE_ENV, or MPESA_ENV set to production)."
  );
}

export const env = {
  ...parsedEnv,
  MPESA_SIMULATE: isLiveHost ? false : parsedEnv.MPESA_SIMULATE,
};

const parseTrustProxy = (value: string | undefined) => {
  if (!value?.trim()) {
    return env.NODE_ENV === "production" ? 1 : false;
  }

  const normalized = value.trim().toLowerCase();
  if (normalized === "true") {
    return true;
  }
  if (normalized === "false") {
    return false;
  }

  const numeric = Number(value);
  if (Number.isInteger(numeric) && numeric >= 0) {
    return numeric;
  }

  return value.trim();
};

export const allowedOrigins = (env.ALLOWED_ORIGINS ?? "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

export const trustProxy = parseTrustProxy(env.TRUST_PROXY);
