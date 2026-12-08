import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowRight, Building2, Eye, EyeOff, Lock, Mail, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '../../lib/auth';
import { errorMessage } from '../../lib/api';
import { usePublicConfig } from '../../lib/hooks';
import { Button, Callout, Field, Input } from '../../components/ui';
import { AuthShell } from './AuthShell';
import { useT } from '../../lib/i18n';
import { useBranding } from '../../lib/branding';
import type { MessageKey } from '@voxpilot/shared';

const DEMO_STYLE: Record<'owner' | 'super_admin', { label: MessageKey; icon: typeof Building2; hint: MessageKey }> = {
  owner: { label: 'auth.demo.owner', icon: Building2, hint: 'auth.demo.ownerHint' },
  super_admin: { label: 'auth.demo.admin', icon: ShieldCheck, hint: 'auth.demo.adminHint' },
};

export default function Login() {
  const { login } = useAuth();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const { data: cfg } = usePublicConfig();
  const t = useT();
  const { branding } = useBranding();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function doLogin(e: string, p: string) {
    setBusy(true);
    setError(null);
    try {
      const s = await login(e, p);
      toast.success(t('auth.login.welcome', { name: s.user.name.split(' ')[0] }));
      const next = params.get('next');
      nav(next && next.startsWith('/') ? next : s.tenant ? '/app' : '/admin', { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const demos = (cfg?.demoAccounts ?? []).filter((d) => d.role in DEMO_STYLE).map((d) => ({ ...d, ...DEMO_STYLE[d.role] }));

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    void doLogin(email, password);
  };

  return (
    <AuthShell
      title={t('auth.login.title', { app: branding.appName })}
      subtitle={t('auth.login.subtitle')}
      footer={
        <>
          {t('auth.login.newTo', { app: branding.appName })}{' '}
          <Link to="/register" className="font-semibold text-brand-700 hover:underline">
            {t('auth.login.startTrial')}
          </Link>
        </>
      }
    >
      <form onSubmit={submit} className="space-y-4" noValidate>
        {error && <Callout tone="red">{error}</Callout>}
        <Field label={t('auth.login.email')} htmlFor="email">
          <Input id="email" type="email" autoComplete="email" icon={Mail} placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </Field>
        <Field
          label={
            <span className="flex items-center justify-between">
              {t('auth.login.password')}
              <Link to="/forgot-password" className="text-xs font-medium text-brand-700 hover:underline">
                {t('auth.login.forgot')}
              </Link>
            </span>
          }
          htmlFor="password"
        >
          <div className="relative">
            <Input id="password" type={show ? 'text' : 'password'} autoComplete="current-password" icon={Lock} placeholder="••••••••" value={password} onChange={(e) => setPassword(e.target.value)} required className="pr-10" />
            <button type="button" onClick={() => setShow((s) => !s)} aria-label={show ? t('auth.login.hidePassword') : t('auth.login.showPassword')} className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md p-1 text-ink-400 hover:text-ink-700">
              {show ? <EyeOff size={16} /> : <Eye size={16} />}
            </button>
          </div>
        </Field>
        <Button type="submit" size="lg" block loading={busy} iconRight={ArrowRight} disabled={!email || !password}>
          {t('auth.login.submit')}
        </Button>
      </form>

      {demos.length > 0 && (
        <div className="mt-8">
          <div className="relative mb-4 text-center">
            <span className="absolute inset-x-0 top-1/2 h-px bg-ink-100" />
            <span className="relative bg-white px-3 text-xs font-semibold uppercase tracking-wider text-ink-400">{t('auth.login.demoAccounts')}</span>
          </div>
          <div className={`grid gap-2 ${demos.length > 1 ? 'sm:grid-cols-2' : ''}`}>
            {demos.map((d) => (
              <button
                key={d.email}
                type="button"
                disabled={busy}
                onClick={() => {
                  setEmail(d.email);
                  setPassword(d.password);
                  setError(null);
                }}
                className="group flex items-start gap-3 rounded-xl border border-ink-200 p-3 text-left transition hover:border-brand-300 hover:bg-brand-50/50 disabled:opacity-50"
              >
                <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-brand-700 group-hover:bg-white">
                  <d.icon size={17} />
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-semibold text-ink-900">{t(d.label)}</span>
                  <span className="block truncate text-[11px] text-ink-500">{d.email}</span>
                  <span className="block text-[11px] text-ink-400">{t(d.hint)}</span>
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </AuthShell>
  );
}
