import { createContext, useContext, useEffect, useMemo, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { PluginKey } from '@voxpilot/shared';
import { api } from './api';

/** Shape of GET /public/config (superset of the legacy fields used by usePublicConfig). */
export interface PlatformConfig {
  platformName: string;
  supportEmail: string;
  signupEnabled: boolean;
  trialCredits: number;
  maintenance: { enabled: boolean; message: string };
  demoMode: boolean;
  demoAccounts?: { role: 'owner' | 'super_admin'; email: string; password: string }[];
  sandboxPayments: boolean;
  featureFlags?: Record<string, boolean>;
  branding?: { appName: string; tagline: string; primaryColor: string; accentColor: string; logoUrl: string; faviconUrl: string; supportEmail: string };
  seo?: { siteTitle: string; metaDescription: string; keywords: string; ogImageUrl: string; canonicalUrl: string; allowIndexing: boolean };
  i18n?: { defaultLocale: string; languages: { code: string; label: string; rtl: boolean }[] };
  plugins?: PluginKey[];
}

export const DEFAULT_BRANDING = {
  appName: 'VoxPilot',
  tagline: 'AI Voice & Lead Intelligence',
  primaryColor: '#6D28D9',
  accentColor: '#A855F7',
  logoUrl: '',
  faviconUrl: '',
  supportEmail: '',
};
export type Branding = typeof DEFAULT_BRANDING;

/** Same cache entry as usePublicConfig() so the endpoint is fetched once. */
export function usePlatformConfig() {
  return useQuery({ queryKey: ['public-config'], queryFn: () => api.get<PlatformConfig>('/public/config'), staleTime: 60_000 });
}

// ---------------------------------------------------------------- colour palette
function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
const toHex = (rgb: number[]) => '#' + rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
const mix = (a: number[], b: number[], t: number) => a.map((v, i) => v + (b[i]! - v) * t);

/** Light → dark mixing ratios per shade; the configured colour sits at 700 (the brand kit's primary). */
const SHADES: [number, 'white' | 'black' | 'base', number][] = [
  [50, 'white', 0.95],
  [100, 'white', 0.89],
  [200, 'white', 0.78],
  [300, 'white', 0.62],
  [400, 'white', 0.44],
  [500, 'white', 0.28],
  [600, 'white', 0.13],
  [700, 'base', 0],
  [800, 'black', 0.16],
  [900, 'black', 0.3],
  [950, 'black', 0.52],
];

/** Generates the --color-brand-50…950 scale from one hex colour. */
export function brandPalette(primary: string): Record<string, string> {
  const base = hexToRgb(primary);
  const out: Record<string, string> = {};
  for (const [shade, toward, t] of SHADES) out[shade] = toward === 'base' ? toHex(base) : toHex(mix(base, toward === 'white' ? [255, 255, 255] : [0, 0, 0], t));
  return out;
}

export function accentPalette(accent: string): Record<string, string> {
  const base = hexToRgb(accent);
  return { 400: toHex(mix(base, [255, 255, 255], 0.25)), 500: toHex(base), 600: toHex(mix(base, [0, 0, 0], 0.12)) };
}

const isDefaultColour = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Exact brand-kit scale from styles.css (used when the default colour is selected). */
export const DEFAULT_BRAND_SCALE: Record<string, string> = { 50: '#f6f3ff', 100: '#ede9fe', 200: '#ddd6fe', 300: '#c4b5fd', 400: '#a78bfa', 500: '#8b5cf6', 600: '#7c3aed', 700: '#6d28d9', 800: '#5b21b6', 900: '#4c1d95', 950: '#2e1065' };
export const DEFAULT_ACCENT_SCALE: Record<string, string> = { 400: '#c084fc', 500: '#a855f7', 600: '#9333ea' };

/** Brand + accent CSS variables for a colour pair (exact defaults for the stock colours). */
export function paletteVars(primary: string, accent: string): Record<string, string> {
  const valid = (c: string) => /^#[0-9a-f]{6}$/i.test(c);
  const brand = !valid(primary) || isDefaultColour(primary, DEFAULT_BRANDING.primaryColor) ? DEFAULT_BRAND_SCALE : brandPalette(primary);
  const acc = !valid(accent) || isDefaultColour(accent, DEFAULT_BRANDING.accentColor) ? DEFAULT_ACCENT_SCALE : accentPalette(accent);
  return { ...Object.fromEntries(Object.entries(brand).map(([k, v]) => [`--color-brand-${k}`, v])), ...Object.fromEntries(Object.entries(acc).map(([k, v]) => [`--color-accent-${k}`, v])) };
}

/** Applies (or clears) the brand palette on :root. Defaults keep the stylesheet's exact brand-kit values. */
export function applyPalette(primary: string, accent: string, target: HTMLElement = document.documentElement) {
  const valid = (c: string) => /^#[0-9a-f]{6}$/i.test(c);
  for (const [shade] of SHADES) target.style.removeProperty(`--color-brand-${shade}`);
  for (const s of [400, 500, 600]) target.style.removeProperty(`--color-accent-${s}`);
  if (valid(primary) && !isDefaultColour(primary, DEFAULT_BRANDING.primaryColor)) {
    for (const [shade, hex] of Object.entries(brandPalette(primary))) target.style.setProperty(`--color-brand-${shade}`, hex);
  }
  if (valid(accent) && !isDefaultColour(accent, DEFAULT_BRANDING.accentColor)) {
    for (const [shade, hex] of Object.entries(accentPalette(accent))) target.style.setProperty(`--color-accent-${shade}`, hex);
  }
}

// ---------------------------------------------------------------- <head> sync (dev + SPA navigation)
function setMeta(attr: 'name' | 'property', key: string, content: string) {
  let el = document.head.querySelector<HTMLMetaElement>(`meta[${attr}="${key}"]`);
  if (!content) {
    el?.remove();
    return;
  }
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attr, key);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

function setFavicon(url: string) {
  const links = document.head.querySelectorAll<HTMLLinkElement>('link[rel="icon"], link[rel="apple-touch-icon"]');
  if (!url) return;
  links.forEach((l) => l.remove());
  for (const rel of ['icon', 'apple-touch-icon']) {
    const l = document.createElement('link');
    l.rel = rel;
    l.href = url;
    document.head.appendChild(l);
  }
}

// ---------------------------------------------------------------- context
interface BrandingCtx {
  branding: Branding;
  config: PlatformConfig | undefined;
  /** True when the plugin is enabled (or the config has not loaded yet). */
  pluginEnabled: (key: PluginKey) => boolean;
}
const Ctx = createContext<BrandingCtx>({ branding: DEFAULT_BRANDING, config: undefined, pluginEnabled: () => true });

export function BrandingProvider({ children }: { children: ReactNode }) {
  const { data } = usePlatformConfig();
  const branding = useMemo<Branding>(() => ({ ...DEFAULT_BRANDING, ...(data?.branding ?? {}), appName: data?.branding?.appName || data?.platformName || DEFAULT_BRANDING.appName }), [data]);

  useEffect(() => {
    applyPalette(branding.primaryColor, branding.accentColor);
  }, [branding.primaryColor, branding.accentColor]);

  useEffect(() => {
    if (!data) return;
    const seo = data.seo;
    if (seo?.siteTitle) document.title = seo.siteTitle;
    if (seo) {
      setMeta('name', 'description', seo.metaDescription);
      setMeta('name', 'keywords', seo.keywords);
      setMeta('property', 'og:title', seo.siteTitle);
      setMeta('property', 'og:description', seo.metaDescription);
      setMeta('property', 'og:site_name', branding.appName);
      if (seo.ogImageUrl) setMeta('property', 'og:image', seo.ogImageUrl);
      setMeta('name', 'twitter:title', seo.siteTitle);
      setMeta('name', 'twitter:description', seo.metaDescription);
      setMeta('name', 'robots', seo.allowIndexing ? '' : 'noindex, nofollow');
    }
    setMeta('name', 'theme-color', branding.primaryColor);
    setMeta('name', 'application-name', branding.appName);
    setFavicon(branding.faviconUrl);
  }, [data, branding]);

  const value = useMemo<BrandingCtx>(() => {
    const enabled = data?.plugins ? new Set<string>(data.plugins) : null;
    return { branding, config: data, pluginEnabled: (k) => !enabled || enabled.has(k) };
  }, [branding, data]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useBranding() {
  return useContext(Ctx);
}
