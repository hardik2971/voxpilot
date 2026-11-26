import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Languages } from 'lucide-react';
import { BASE_MESSAGES_EN, interpolate, type MessageKey } from '@voxpilot/shared';
import { api } from './api';
import { useAuth } from './auth';
import { usePlatformConfig } from './branding';
import { cn } from './format';

/**
 * UI translations. Messages come from GET /public/i18n/:locale (base English merged with the
 * Super Admin's overrides); any missing key falls back to the bundled English dictionary.
 * The chosen language is remembered per user (and globally for signed-out pages) in localStorage.
 */

type Vars = Record<string, string | number | null | undefined>;
export type TFunction = (key: MessageKey | (string & {}), vars?: Vars) => string;

interface Language {
  code: string;
  label: string;
  rtl: boolean;
}
interface I18nCtx {
  locale: string;
  rtl: boolean;
  languages: Language[];
  setLocale: (code: string) => void;
  t: TFunction;
}

const EN: Record<string, string> = BASE_MESSAGES_EN;
const fallbackT: TFunction = (key, vars) => interpolate(EN[key] ?? key, vars);
const Ctx = createContext<I18nCtx>({ locale: 'en', rtl: false, languages: [{ code: 'en', label: 'English', rtl: false }], setLocale: () => undefined, t: fallbackT });

const GLOBAL_KEY = 'vp_locale';
const userKey = (id: string) => `vp_locale:${id}`;
function readStored(userId: string | undefined): string | null {
  try {
    return (userId && localStorage.getItem(userKey(userId))) || localStorage.getItem(GLOBAL_KEY);
  } catch {
    return null;
  }
}
function writeStored(code: string, userId: string | undefined) {
  try {
    localStorage.setItem(GLOBAL_KEY, code);
    if (userId) localStorage.setItem(userKey(userId), code);
  } catch {
    /* storage unavailable (private mode) — keep the in-memory choice */
  }
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const { data: config } = usePlatformConfig();
  const { user } = useAuth();
  const languages = useMemo<Language[]>(() => {
    const list = config?.i18n?.languages ?? [];
    return list.some((l) => l.code === 'en') ? list : [{ code: 'en', label: 'English', rtl: false }, ...list];
  }, [config]);
  const [chosen, setChosen] = useState<string | null>(() => readStored(undefined));

  // Re-read the per-user preference whenever the signed-in user changes.
  useEffect(() => {
    setChosen(readStored(user?.id));
  }, [user?.id]);

  const fallbackLocale = config?.i18n?.defaultLocale ?? 'en';
  const locale = chosen && languages.some((l) => l.code === chosen) ? chosen : languages.some((l) => l.code === fallbackLocale) ? fallbackLocale : 'en';

  const { data: bundle } = useQuery({
    queryKey: ['i18n', locale],
    queryFn: () => api.get<{ locale: string; rtl: boolean; messages: Record<string, string> }>(`/public/i18n/${encodeURIComponent(locale)}`),
    staleTime: 5 * 60_000,
    enabled: !!config,
  });
  const rtl = bundle?.locale === locale ? bundle.rtl : !!languages.find((l) => l.code === locale)?.rtl;

  useEffect(() => {
    const el = document.documentElement;
    el.lang = locale;
    el.dir = rtl ? 'rtl' : 'ltr';
  }, [locale, rtl]);

  const messages = bundle?.messages;
  const t = useCallback<TFunction>((key, vars) => interpolate(messages?.[key] ?? EN[key] ?? key, vars), [messages]);
  const setLocale = useCallback(
    (code: string) => {
      writeStored(code, user?.id);
      setChosen(code);
    },
    [user?.id],
  );
  const value = useMemo(() => ({ locale, rtl, languages, setLocale, t }), [locale, rtl, languages, setLocale, t]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useI18n() {
  return useContext(Ctx);
}

/** `const t = useT(); t('nav.dashboard')` — `{var}` interpolation, English fallback. */
export function useT(): TFunction {
  return useContext(Ctx).t;
}

/** Compact language picker. Renders nothing when only one language is enabled. */
export function LanguageSelect({ tone = 'light', className, compact }: { tone?: 'light' | 'dark'; className?: string; compact?: boolean }) {
  const { locale, languages, setLocale, t } = useI18n();
  if (languages.length < 2) return null;
  return (
    <label className={cn('relative inline-flex items-center', className)}>
      <span className="sr-only">{t('chrome.language')}</span>
      <Languages size={15} className={cn('pointer-events-none absolute left-2.5', tone === 'dark' ? 'text-ink-400' : 'text-ink-500')} aria-hidden="true" />
      <select
        value={locale}
        onChange={(e) => setLocale(e.target.value)}
        aria-label={t('chrome.language')}
        className={cn(
          'h-9 cursor-pointer appearance-none rounded-lg border pl-8 pr-3 text-[13px] font-medium outline-none transition focus-visible:ring-2 focus-visible:ring-brand-400',
          compact ? 'max-w-[120px]' : 'max-w-[180px]',
          tone === 'dark' ? 'border-white/10 bg-white/5 text-ink-200 hover:bg-white/10 [&>option]:text-ink-900' : 'border-ink-200 bg-white text-ink-700 hover:bg-ink-50',
        )}
      >
        {languages.map((l) => (
          <option key={l.code} value={l.code}>
            {l.label}
          </option>
        ))}
      </select>
    </label>
  );
}
