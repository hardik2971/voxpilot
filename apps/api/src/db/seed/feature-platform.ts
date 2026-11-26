import { brandingSettingsSchema, i18nSettingsSchema, moderationSettingsSchema, seoSettingsSchema } from '@voxpilot/shared';
import { db } from '../client';
import { platformSettings, translations } from '../schema';
import { ensurePlugins } from '../../services/plugins';
import { SEED_TRANSLATIONS } from './platform-translations';

/**
 * Platform-wide demo data (idempotent): plugin registry rows, languages + seeded translations
 * (Spanish, French, Hindi; Arabic as a disabled RTL language), and SEO / branding / moderation
 * settings. Existing values — including anything a Super Admin edited — are never overwritten.
 */
export async function seedPlatformDemo(): Promise<void> {
  await ensurePlugins();

  const i18n = i18nSettingsSchema.parse({
    defaultLocale: 'en',
    languages: [
      { code: 'en', label: 'English', enabled: true, rtl: false },
      { code: 'es', label: 'Español', enabled: true, rtl: false },
      { code: 'fr', label: 'Français', enabled: true, rtl: false },
      { code: 'hi', label: 'हिन्दी', enabled: true, rtl: false },
      { code: 'ar', label: 'العربية', enabled: false, rtl: true },
    ],
  });
  const defaults: Record<string, unknown> = {
    i18n,
    seo: seoSettingsSchema.parse({ sitemapExtraPaths: [] }),
    branding: { ...brandingSettingsSchema.parse({ supportEmail: 'support@voxpilot.local' }), platformName: 'VoxPilot' },
    moderation: moderationSettingsSchema.parse({ mode: 'block', bannedWords: ['guaranteed returns', 'risk-free investment', 'act now or lose', 'miracle cure', 'wire the money'] }),
  };
  for (const [key, value] of Object.entries(defaults)) {
    await db.insert(platformSettings).values({ key, value }).onConflictDoNothing();
  }

  for (const [locale, messages] of Object.entries(SEED_TRANSLATIONS)) {
    const rows = Object.entries(messages).map(([key, value]) => ({ locale, key, value }));
    for (let i = 0; i < rows.length; i += 100) {
      await db.insert(translations).values(rows.slice(i, i + 100)).onConflictDoNothing();
    }
  }
}
