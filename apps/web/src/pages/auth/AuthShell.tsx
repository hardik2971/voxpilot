import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { BarChart3, CalendarCheck2, PhoneCall, ShieldCheck, Sparkles } from 'lucide-react';
import type { MessageKey } from '@voxpilot/shared';
import { Logo, LogoMark, Waveform } from '../../components/ui';
import { LanguageSelect, useT } from '../../lib/i18n';

const POINTS: { icon: typeof PhoneCall; text: MessageKey }[] = [
  { icon: PhoneCall, text: 'auth.shell.point1' },
  { icon: Sparkles, text: 'auth.shell.point2' },
  { icon: CalendarCheck2, text: 'auth.shell.point3' },
  { icon: BarChart3, text: 'auth.shell.point4' },
  { icon: ShieldCheck, text: 'auth.shell.point5' },
];

export function AuthShell({ title, subtitle, children, footer }: { title: ReactNode; subtitle?: ReactNode; children: ReactNode; footer?: ReactNode }) {
  const t = useT();
  return (
    <div className="grid min-h-screen bg-white lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
      <aside className="vp-hero-bg relative hidden overflow-hidden lg:flex lg:flex-col lg:justify-between lg:p-12">
        <div className="vp-grid-bg pointer-events-none absolute inset-0" />
        <Link to="/" className="relative">
          <Logo theme="dark" size={40} tagline />
        </Link>
        <div className="relative max-w-md">
          <h2 className="font-display text-4xl font-bold leading-tight text-white">
            {t('auth.shell.headline1')} <span className="vp-gradient-text">{t('auth.shell.headline2')}</span> {t('auth.shell.headline3')}
          </h2>
          <ul className="mt-8 space-y-3.5">
            {POINTS.map((p) => (
              <li key={p.text} className="flex items-center gap-3 text-[15px] text-ink-200">
                <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-white/10 text-brand-200 ring-1 ring-white/10">
                  <p.icon size={17} />
                </span>
                {t(p.text)}
              </li>
            ))}
          </ul>
        </div>
        <div className="relative flex items-center gap-4 rounded-2xl border border-white/10 bg-white/5 p-4 backdrop-blur">
          <span className="inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-brand-500 to-accent-500 shadow-[var(--shadow-glow)]">
            <Waveform bars={7} />
          </span>
          <div className="text-sm">
            <div className="font-semibold text-white">{t('auth.shell.quote')}</div>
            <div className="text-ink-300">{t('auth.shell.quoteMeta')}</div>
          </div>
        </div>
      </aside>
      <main className="flex flex-col">
        <div className="flex items-center justify-between gap-3 px-6 py-5">
          <Link to="/" className="lg:invisible">
            <Logo size={32} />
          </Link>
          <LanguageSelect compact />
        </div>
        <div className="flex flex-1 items-center justify-center px-6 py-10">
          <div className="w-full max-w-[420px] animate-[var(--animate-fade-in)]">
            <LogoMark size={44} className="mb-6 hidden lg:block" />
            <h1 className="font-display text-3xl font-bold text-ink-950">{title}</h1>
            {subtitle && <p className="mt-2 text-sm text-ink-500">{subtitle}</p>}
            <div className="mt-8">{children}</div>
            {footer && <div className="mt-8 text-center text-sm text-ink-500">{footer}</div>}
          </div>
        </div>
        <div className="px-6 py-5 text-center text-xs text-ink-400">
          <Link to="/terms" className="hover:text-ink-700">{t('auth.shell.terms')}</Link> · <Link to="/privacy" className="hover:text-ink-700">{t('auth.shell.privacy')}</Link> · <Link to="/acceptable-use" className="hover:text-ink-700">{t('auth.shell.aup')}</Link>
        </div>
      </main>
    </div>
  );
}

export function passwordStrength(pw: string): { score: number; label: string; checks: { ok: boolean; label: string }[] } {
  const checks = [
    { ok: pw.length >= 8, label: '8+ characters' },
    { ok: /[A-Z]/.test(pw), label: 'Uppercase letter' },
    { ok: /[a-z]/.test(pw), label: 'Lowercase letter' },
    { ok: /\d/.test(pw), label: 'Number' },
    { ok: /[^A-Za-z0-9]/.test(pw) || pw.length >= 14, label: 'Symbol or 14+ chars' },
  ];
  const score = checks.filter((c) => c.ok).length;
  return { score, label: ['Too weak', 'Too weak', 'Weak', 'Fair', 'Good', 'Strong'][score]!, checks };
}

export function PasswordMeter({ password }: { password: string }) {
  if (!password) return null;
  const s = passwordStrength(password);
  const color = s.score <= 2 ? 'bg-red-500' : s.score === 3 ? 'bg-amber-500' : 'bg-emerald-500';
  return (
    <div className="mt-2">
      <div className="flex gap-1">
        {[0, 1, 2, 3, 4].map((i) => (
          <span key={i} className={`h-1 flex-1 rounded-full ${i < s.score ? color : 'bg-ink-100'}`} />
        ))}
      </div>
      <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[11px]">
        <span className="font-semibold text-ink-700">{s.label}</span>
        {s.checks.map((c) => (
          <span key={c.label} className={c.ok ? 'text-emerald-600' : 'text-ink-400'}>
            {c.ok ? '✓' : '○'} {c.label}
          </span>
        ))}
      </div>
    </div>
  );
}
