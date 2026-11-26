import crypto from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { BASE_MESSAGES_EN, BASE_MESSAGE_KEYS, LOCALE_CODE_RE } from '@voxpilot/shared';
import { db } from '../db/client';
import { translations } from '../db/schema';
import { getSettings, onSettingsChanged } from './settings';

/**
 * UI translations: base English dictionary (shared package) merged with per-locale overrides from
 * the `translations` table. Results are cached per locale with an ETag and dropped on any change.
 */

const CACHE_TTL_MS = 60_000;
const cache = new Map<string, { at: number; body: LocaleBundle; etag: string }>();

export interface LocaleBundle {
  locale: string;
  requested: string;
  fallback: boolean;
  rtl: boolean;
  defaultLocale: string;
  messages: Record<string, string>;
}

export function invalidateI18nCache() {
  cache.clear();
}
onSettingsChanged((key) => {
  if (key === 'i18n') invalidateI18nCache();
});

export const isLocaleCode = (s: string) => LOCALE_CODE_RE.test(s);

async function overrides(locale: string): Promise<Record<string, string>> {
  const rows = await db.select({ key: translations.key, value: translations.value }).from(translations).where(eq(translations.locale, locale));
  return Object.fromEntries(rows.filter((r) => r.value !== '').map((r) => [r.key, r.value]));
}

/** Base English merged with English overrides, then the requested locale's overrides (English fallback per key). */
export async function getLocaleBundle(requested: string): Promise<{ body: LocaleBundle; etag: string }> {
  const hit = cache.get(requested);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit;
  const s = await getSettings();
  const lang = s.i18n.languages.find((l) => l.code === requested && l.enabled);
  const locale = lang ? requested : 'en';
  const messages: Record<string, string> = { ...BASE_MESSAGES_EN, ...(await overrides('en')) };
  if (locale !== 'en') Object.assign(messages, await overrides(locale));
  const body: LocaleBundle = { locale, requested, fallback: !lang && requested !== 'en', rtl: !!lang?.rtl, defaultLocale: s.i18n.defaultLocale, messages };
  const etag = `W/"${crypto.createHash('sha1').update(JSON.stringify(body)).digest('hex').slice(0, 20)}"`;
  const entry = { at: Date.now(), body, etag };
  cache.set(requested, entry);
  return entry;
}

/** Completion per locale: share of base keys that have an override value. */
export async function translationStats(): Promise<Record<string, { translated: number; total: number; completion: number }>> {
  const base = new Set<string>(BASE_MESSAGE_KEYS);
  const rows = await db.select({ locale: translations.locale, key: translations.key }).from(translations).where(sql`${translations.value} <> ''`);
  const out: Record<string, { translated: number; total: number; completion: number }> = {};
  for (const r of rows) {
    if (!base.has(r.key)) continue;
    const s = (out[r.locale] ??= { translated: 0, total: base.size, completion: 0 });
    s.translated++;
  }
  for (const s of Object.values(out)) s.completion = s.total ? s.translated / s.total : 0;
  return out;
}

export async function localeEntries(locale: string) {
  const ov = await overrides(locale);
  const keys = [...new Set<string>([...BASE_MESSAGE_KEYS, ...Object.keys(ov)])];
  return keys.map((key) => ({ key, base: (BASE_MESSAGES_EN as Record<string, string>)[key] ?? null, value: ov[key] ?? null }));
}

/** Upserts (value) or removes (null / '') overrides. Returns counts. */
export async function writeTranslations(locale: string, entries: Record<string, string | null>, replace = false) {
  let upserted = 0;
  let removed = 0;
  await db.transaction(async (tx) => {
    if (replace) {
      const del = await tx.delete(translations).where(eq(translations.locale, locale)).returning({ id: translations.id });
      removed += del.length;
    }
    for (const [key, value] of Object.entries(entries)) {
      if (value === null || value.trim() === '') {
        if (!replace) {
          const del = await tx.delete(translations).where(sql`${translations.locale} = ${locale} and ${translations.key} = ${key}`).returning({ id: translations.id });
          removed += del.length;
        }
        continue;
      }
      await tx
        .insert(translations)
        .values({ locale, key, value })
        .onConflictDoUpdate({ target: [translations.locale, translations.key], set: { value, updatedAt: sql`now()` } });
      upserted++;
    }
  });
  invalidateI18nCache();
  return { upserted, removed };
}
