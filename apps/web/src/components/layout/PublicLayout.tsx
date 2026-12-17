import { useState } from 'react';
import { Link, NavLink, Outlet } from 'react-router-dom';
import { Menu, X } from 'lucide-react';
import type { MessageKey } from '@voxpilot/shared';
import { useAuth } from '../../lib/auth';
import { useBranding } from '../../lib/branding';
import { cn } from '../../lib/format';
import { LanguageSelect, useT } from '../../lib/i18n';
import { Button, Logo } from '../ui';

const LINKS: { to: string; label: MessageKey }[] = [
  { to: '/#features', label: 'public.features' },
  { to: '/#how-it-works', label: 'public.howItWorks' },
  { to: '/pricing', label: 'public.pricing' },
  { to: '/#security', label: 'public.security' },
  { to: '/contact', label: 'public.contact' },
];

export function PublicNav({ dark = true }: { dark?: boolean }) {
  const { user, tenant } = useAuth();
  const { branding } = useBranding();
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <header className={cn('absolute inset-x-0 top-0 z-30', !dark && 'border-b border-ink-200 bg-white')}>
      <div className="mx-auto flex h-20 max-w-7xl items-center justify-between px-4 sm:px-6">
        <Link to="/" aria-label={t('public.home', { app: branding.appName })}>
          <Logo theme={dark ? 'dark' : 'light'} size={34} />
        </Link>
        <nav className="hidden items-center gap-1 md:flex">
          {LINKS.map((l) => (
            <a key={l.label} href={l.to} className={cn('rounded-lg px-3 py-2 text-sm font-medium transition', dark ? 'text-ink-300 hover:text-white' : 'text-ink-600 hover:text-ink-950')}>
              {t(l.label)}
            </a>
          ))}
        </nav>
        <div className="hidden items-center gap-2 md:flex">
          <LanguageSelect tone={dark ? 'dark' : 'light'} compact />
          {user ? (
            <Link to={tenant ? '/app' : '/admin'}>
              <Button>{t('public.openDashboard')}</Button>
            </Link>
          ) : (
            <>
              <Link to="/login" className={cn('rounded-lg px-3 py-2 text-sm font-semibold', dark ? 'text-white hover:text-brand-200' : 'text-ink-800')}>
                {t('public.signIn')}
              </Link>
              <Link to="/register">
                <Button>{t('public.startTrial')}</Button>
              </Link>
            </>
          )}
        </div>
        <button className={cn('rounded-lg p-2 md:hidden', dark ? 'text-white' : 'text-ink-900')} onClick={() => setOpen(!open)} aria-label={t('public.menu')}>
          {open ? <X size={22} /> : <Menu size={22} />}
        </button>
      </div>
      {open && (
        <div className="mx-4 rounded-2xl border border-ink-200 bg-white p-3 shadow-[var(--shadow-pop)] md:hidden">
          {LINKS.map((l) => (
            <a key={l.label} href={l.to} onClick={() => setOpen(false)} className="block rounded-lg px-3 py-2.5 text-sm font-medium text-ink-700 hover:bg-ink-50">
              {t(l.label)}
            </a>
          ))}
          <LanguageSelect className="mt-1 w-full px-1 [&>select]:w-full [&>select]:max-w-none" />
          <div className="mt-2 grid grid-cols-2 gap-2">
            {user ? (
              <Link to={tenant ? '/app' : '/admin'} className="col-span-2">
                <Button block>{t('public.openDashboard')}</Button>
              </Link>
            ) : (
              <>
                <Link to="/login">
                  <Button variant="outline" block>
                    {t('public.signIn')}
                  </Button>
                </Link>
                <Link to="/register">
                  <Button block>{t('public.startFree')}</Button>
                </Link>
              </>
            )}
          </div>
        </div>
      )}
    </header>
  );
}

export function PublicFooter() {
  const { branding } = useBranding();
  const t = useT();
  const cols: { h: MessageKey; l: [MessageKey, string][] }[] = [
    { h: 'public.footer.product', l: [['public.features', '/#features'], ['public.pricing', '/pricing'], ['public.security', '/#security'], ['public.footer.apiDocs', '/api/v1/openapi.json']] },
    { h: 'public.footer.company', l: [['public.contact', '/contact'], ['public.signIn', '/login'], ['public.startTrial', '/register']] },
    { h: 'public.footer.legal', l: [['public.footer.terms', '/terms'], ['public.footer.privacy', '/privacy'], ['public.footer.aup', '/acceptable-use'], ['public.footer.deleteAccount', '/delete-account']] },
  ];
  return (
    <footer className="border-t border-white/5 bg-ink-950 text-ink-400">
      <div className="mx-auto grid max-w-7xl gap-10 px-4 py-14 sm:px-6 md:grid-cols-5">
        <div className="md:col-span-2">
          <Logo theme="dark" size={34} tagline />
          <p className="mt-4 max-w-sm text-sm leading-relaxed">{t('public.footer.blurb')}</p>
          <LanguageSelect tone="dark" className="mt-5" />
        </div>
        {cols.map((c) => (
          <div key={c.h}>
            <div className="mb-3 text-sm font-semibold text-white">{t(c.h)}</div>
            <ul className="space-y-2 text-sm">
              {c.l.map(([label, to]) => (
                <li key={label}>
                  {to.startsWith('/api') ? (
                    <a href={to} className="hover:text-white">
                      {t(label)}
                    </a>
                  ) : (
                    <NavLink to={to} className="hover:text-white">
                      {t(label)}
                    </NavLink>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <div className="border-t border-white/5 px-4 py-6 text-center text-xs">
        © {new Date().getFullYear()} {branding.appName}.{branding.tagline ? ` ${branding.tagline}.` : ''} {t('public.footer.rights')}
      </div>
    </footer>
  );
}

export function PublicLayout() {
  return (
    <div className="min-h-screen bg-white">
      <Outlet />
      <PublicFooter />
    </div>
  );
}
