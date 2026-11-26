import { brandingSettingsSchema, i18nSettingsSchema, moderationSettingsSchema, seoSettingsSchema } from '@voxpilot/shared';
import { db } from '../db/client';
import { platformSettings } from '../db/schema';
import { sql } from 'drizzle-orm';

/** Platform-wide settings managed by Super Admins. Values are merged over these defaults. */
export const SETTINGS_DEFAULTS = {
  maintenance: { enabled: false, message: 'VoxPilot is undergoing scheduled maintenance. We will be back shortly.' },
  signup: { enabled: true, defaultPlanSlug: 'starter', trialCredits: 100 },
  featureFlags: { workflows: true, publicApi: true, inboundCalling: true, plivo: false, knowledgeUrlIngestion: true },
  pricing: {
    /** Credits charged per started billable minute. */
    creditsPerMinute: 1,
    /** Monthly credits charged per assigned phone number. */
    phoneNumberMonthlyCredits: 50,
    /** Minimum minutes reserved before a call starts. */
    minimumReserveMinutes: 2,
  },
  ai: { defaultLlmModel: 'gpt-4o-mini', summaryModel: 'gpt-4o-mini', maxContextChunks: 4 },
  /** Estimated provider costs (minor units per minute) shown separately from platform credits. */
  providerCostRates: { twilioPerMinute: 14, plivoPerMinute: 10, elevenlabsPerMinute: 10, openaiPerMinute: 1, simulatorPerMinute: 0 },
  limits: { globalMaxConcurrentCalls: 200, perNumberMaxConcurrentCalls: 1, providerMaxCallsPerSecond: 1 },
  retention: { minimumRecordingDays: 7, maximumRecordingDays: 3650 },
  /**
   * White-label branding. `platformName` is kept in sync with `appName` for older readers.
   */
  branding: { ...brandingSettingsSchema.parse({}), platformName: 'VoxPilot', supportEmail: 'support@voxpilot.local' },
  seo: seoSettingsSchema.parse({}),
  moderation: moderationSettingsSchema.parse({}),
  i18n: i18nSettingsSchema.parse({}),
};
export type PlatformSettings = typeof SETTINGS_DEFAULTS;
export type SettingKey = keyof PlatformSettings;

/** Settings validated by a Zod schema (complex values) instead of the generic type check. */
export const SETTING_SCHEMAS = {
  branding: brandingSettingsSchema,
  seo: seoSettingsSchema,
  moderation: moderationSettingsSchema,
  i18n: i18nSettingsSchema,
} as const;

let cache: { at: number; value: PlatformSettings } | null = null;
const listeners = new Set<(key: SettingKey) => void>();

/** Subscribe to setting changes in this process (used to drop derived caches). */
export function onSettingsChanged(fn: (key: SettingKey) => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export async function getSettings(force = false): Promise<PlatformSettings> {
  if (!force && cache && Date.now() - cache.at < 5_000) return cache.value;
  const rows = await db.select().from(platformSettings);
  const merged: any = structuredClone(SETTINGS_DEFAULTS);
  for (const row of rows) {
    if (row.key in merged && typeof row.value === 'object' && row.value) merged[row.key] = { ...merged[row.key], ...(row.value as object) };
  }
  // Older installs stored only `platformName`; carry it over as the white-label app name.
  const stored = rows.find((r) => r.key === 'branding')?.value as Record<string, unknown> | undefined;
  if (stored && typeof stored.platformName === 'string' && stored.platformName && !stored.appName) merged.branding.appName = stored.platformName;
  cache = { at: Date.now(), value: merged };
  return merged;
}

/** Last update time of a stored setting (null when it has never been saved). */
export async function settingUpdatedAt(key: SettingKey): Promise<Date | null> {
  const [row] = await db.select({ updatedAt: platformSettings.updatedAt }).from(platformSettings).where(sql`${platformSettings.key} = ${key}`);
  return row?.updatedAt ?? null;
}

export async function updateSetting<K extends SettingKey>(key: K, value: Partial<PlatformSettings[K]>, userId?: string) {
  const current = await getSettings(true);
  const next = { ...current[key], ...value };
  await db
    .insert(platformSettings)
    .values({ key, value: next, updatedBy: userId ?? null })
    .onConflictDoUpdate({ target: platformSettings.key, set: { value: next, updatedBy: userId ?? null, updatedAt: sql`now()` } });
  cache = null;
  for (const fn of listeners) {
    try {
      fn(key);
    } catch {
      /* listeners must not break writes */
    }
  }
  return next;
}
