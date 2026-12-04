import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

const here = path.dirname(fileURLToPath(import.meta.url));

/** Repository root (works from src/ in dev and dist/ in production). */
function findRoot(start: string): string {
  let dir = start;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'package.json')) && fs.existsSync(path.join(dir, 'apps'))) return dir;
    dir = path.dirname(dir);
  }
  return path.resolve(start, '../../..');
}
export const ROOT_DIR = findRoot(here);
export const API_DIR = path.join(ROOT_DIR, 'apps', 'api');

dotenv.config({ path: path.join(ROOT_DIR, '.env'), quiet: true });

const bool = (def: boolean) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === '' ? def : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase())));

const DEV_SECRET = 'dev-only-insecure-secret-change-me-0123456789';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  APP_URL: z.string().default('http://localhost:5173'),
  API_URL: z.string().default('http://localhost:4000'),
  /** Public HTTPS base URL that providers (Twilio, Stripe) call back. Defaults to API_URL. */
  PUBLIC_WEBHOOK_BASE_URL: z.string().optional(),
  API_PORT: z.coerce.number().default(4000),
  PORT: z.coerce.number().optional(),
  CORS_ORIGINS: z.string().optional(),
  SERVE_WEB: bool(false),
  /** Set when the web app is served through Firebase Hosting + the VoxPilot proxy function (same value on both sides). */
  FIREBASE_PROXY_SECRET: z.string().min(32).optional().or(z.literal('')),

  DATABASE_URL: z.string().optional().default(''),
  PGLITE_DATA_DIR: z.string().default('./data/pglite'),
  DB_POOL_MAX: z.coerce.number().default(10),

  RUN_WORKER_IN_PROCESS: z.string().optional(),
  WORKER_CONCURRENCY: z.coerce.number().default(4),

  SESSION_SECRET: z.string().default(DEV_SECRET),
  ENCRYPTION_KEY: z.string().default(''),
  JWT_ACCESS_SECRET: z.string().default(DEV_SECRET + '-access'),
  JWT_REFRESH_SECRET: z.string().default(DEV_SECRET + '-refresh'),
  ACCESS_TOKEN_TTL_MIN: z.coerce.number().default(15),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().default(30),

  STORAGE_DIR: z.string().default('./data/storage'),
  /** S3-compatible platform bucket (AWS S3, Cloudflare R2, Backblaze B2, MinIO, DigitalOcean Spaces). Empty = local disk. */
  OBJECT_STORAGE_ENDPOINT: z.string().optional().default(''),
  OBJECT_STORAGE_REGION: z.string().optional().default(''),
  OBJECT_STORAGE_BUCKET: z.string().optional().default(''),
  OBJECT_STORAGE_ACCESS_KEY: z.string().optional().default(''),
  OBJECT_STORAGE_SECRET_KEY: z.string().optional().default(''),
  OBJECT_STORAGE_PREFIX: z.string().optional().default(''),
  OBJECT_STORAGE_FORCE_PATH_STYLE: z.string().optional(),
  /** proxy (default): the API streams objects after checking the signed token. redirect: 302 to a short-lived presigned bucket URL. */
  OBJECT_STORAGE_DOWNLOAD_MODE: z.preprocess((v) => (v === '' ? undefined : v), z.enum(['proxy', 'redirect']).default('proxy')),
  /** Platform cap for website crawls (pages per source). */
  KNOWLEDGE_CRAWL_MAX_PAGES: z.preprocess((v) => (v === '' ? undefined : v), z.coerce.number().int().min(1).max(5000).default(500)),

  SMTP_HOST: z.string().optional().default(''),
  SMTP_PORT: z.coerce.number().default(587),
  SMTP_USER: z.string().optional().default(''),
  SMTP_PASSWORD: z.string().optional().default(''),
  SMTP_EMAIL_FROM: z.string().optional().default('no-reply@voxpilot.local'),
  SMTP_FROM_NAME: z.string().optional().default('VoxPilot'),

  TWILIO_ACCOUNT_SID: z.string().optional().default(''),
  TWILIO_AUTH_TOKEN: z.string().optional().default(''),
  TWILIO_DEFAULT_FROM_NUMBER: z.string().optional().default(''),
  PLIVO_AUTH_ID: z.string().optional().default(''),
  PLIVO_AUTH_TOKEN: z.string().optional().default(''),
  ELEVENLABS_API_KEY: z.string().optional().default(''),
  OPENAI_API_KEY: z.string().optional().default(''),
  OPENAI_BASE_URL: z.string().default('https://api.openai.com/v1'),
  OPENAI_EMBEDDING_MODEL: z.string().default('text-embedding-3-small'),
  /** OpenAI Realtime SIP: project id (sip:<project>@sip.api.openai.com) and webhook signing secret (whsec_…). */
  OPENAI_PROJECT_ID: z.string().optional().default(''),
  OPENAI_SIP_WEBHOOK_SECRET: z.string().optional().default(''),
  /** Google OAuth 2.0 web client (Calendar + Sheets). */
  GOOGLE_CLIENT_ID: z.string().optional().default(''),
  GOOGLE_CLIENT_SECRET: z.string().optional().default(''),
  /** WhatsApp Cloud API webhook verification + signature (Meta app secret). */
  WHATSAPP_VERIFY_TOKEN: z.string().optional().default(''),
  META_APP_SECRET: z.string().optional().default(''),

  STRIPE_SECRET_KEY: z.string().optional().default(''),
  STRIPE_WEBHOOK_SECRET: z.string().optional().default(''),
  PAYPAL_CLIENT_ID: z.string().optional().default(''),
  PAYPAL_CLIENT_SECRET: z.string().optional().default(''),
  PAYPAL_ENV: z.enum(['sandbox', 'live']).optional().default('sandbox'),
  RAZORPAY_KEY_ID: z.string().optional().default(''),
  RAZORPAY_KEY_SECRET: z.string().optional().default(''),
  RAZORPAY_WEBHOOK_SECRET: z.string().optional().default(''),
  /** Enables the built-in sandbox checkout (no real money). Never enable in production with real customers. */
  SANDBOX_PAYMENTS: z.string().optional(),
  DEMO_MODE: z.string().optional(),
  /** Enables the call simulator when no telephony credentials are configured. */
  CALL_SIMULATOR: z.string().optional(),
  SIMULATOR_SPEED: z.coerce.number().default(1),

  LOG_LEVEL: z.string().default('info'),
});

// Accept Laravel-style MAIL_* names as aliases for SMTP_* (SMTP_* wins when both are set).
const MAIL_ALIASES: Record<string, string> = {
  SMTP_HOST: 'MAIL_HOST',
  SMTP_PORT: 'MAIL_PORT',
  SMTP_USER: 'MAIL_USERNAME',
  SMTP_PASSWORD: 'MAIL_PASSWORD',
  SMTP_EMAIL_FROM: 'MAIL_FROM_ADDRESS',
  SMTP_FROM_NAME: 'MAIL_FROM_NAME',
};
const rawEnv: Record<string, string | undefined> = { ...process.env };
for (const [target, alias] of Object.entries(MAIL_ALIASES)) {
  if (!rawEnv[target] && rawEnv[alias]) rawEnv[target] = rawEnv[alias];
}

const parsed = envSchema.safeParse(rawEnv);
if (!parsed.success) {
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}
const env = parsed.data;

const isProd = env.NODE_ENV === 'production';
if (isProd) {
  const weak = (['SESSION_SECRET', 'JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET'] as const).filter((k) => env[k].startsWith(DEV_SECRET) || env[k].length < 32);
  if (weak.length || !env.ENCRYPTION_KEY) {
    console.error(`Refusing to start in production with weak/missing secrets: ${[...weak, ...(env.ENCRYPTION_KEY ? [] : ['ENCRYPTION_KEY'])].join(', ')}. Run "npm run setup".`);
    process.exit(1);
  }
}

const resolveFromRoot = (p: string) => (path.isAbsolute(p) ? p : path.join(ROOT_DIR, p));
const truthy = (v: string | undefined, def: boolean) => (v === undefined || v === '' ? def : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase()));

const usePglite = !env.DATABASE_URL || env.DATABASE_URL.startsWith('pglite');

export const config = {
  ...env,
  isProd,
  isTest: env.NODE_ENV === 'test',
  port: env.PORT ?? env.API_PORT,
  usePglite,
  pgliteDir: env.DATABASE_URL.startsWith('pglite://') ? resolveFromRoot(env.DATABASE_URL.slice('pglite://'.length)) : resolveFromRoot(env.PGLITE_DATA_DIR),
  storageDir: resolveFromRoot(env.STORAGE_DIR),
  /** PGlite is single-process, so the worker must run inside the API process. */
  runWorkerInProcess: truthy(env.RUN_WORKER_IN_PROCESS, true) || usePglite,
  webhookBaseUrl: (env.PUBLIC_WEBHOOK_BASE_URL || env.API_URL).replace(/\/$/, ''),
  corsOrigins: (env.CORS_ORIGINS || env.APP_URL)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  sandboxPayments: truthy(env.SANDBOX_PAYMENTS, !isProd),
  /** Show the demo login buttons on the web and mobile sign-in screens. Defaults to on outside production. */
  demoMode: truthy(env.DEMO_MODE, !isProd),
  callSimulator: truthy(env.CALL_SIMULATOR, true),
  /** Shared secret proving a request came through the Firebase proxy function (enables real client IPs). */
  firebaseProxySecret: env.FIREBASE_PROXY_SECRET || '',
  /** Firebase Hosting forwards only the cookie named __session, so behind it every cookie uses that name (their paths never overlap). */
  cookieName: (name: string) => (env.FIREBASE_PROXY_SECRET ? '__session' : name),
  encryptionKey: env.ENCRYPTION_KEY || 'dev-only-encryption-key-change-me',
};

export type AppConfig = typeof config;
