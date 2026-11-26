import { useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowRight, Building2, Lock, Mail, User } from 'lucide-react';
import { toast } from 'sonner';
import { registerSchema } from '@voxpilot/shared';
import { useAuth } from '../../lib/auth';
import { api, errorMessage } from '../../lib/api';
import { usePublicConfig } from '../../lib/hooks';
import { Button, Callout, Checkbox, Field, Input, Select } from '../../components/ui';
import { AuthShell, PasswordMeter } from './AuthShell';

const COUNTRIES = [
  ['US', 'United States'],
  ['CA', 'Canada'],
  ['GB', 'United Kingdom'],
  ['AU', 'Australia'],
  ['IN', 'India'],
  ['AE', 'United Arab Emirates'],
  ['DE', 'Germany'],
  ['FR', 'France'],
  ['ES', 'Spain'],
  ['MX', 'Mexico'],
  ['BR', 'Brazil'],
  ['NG', 'Nigeria'],
  ['ZA', 'South Africa'],
  ['SG', 'Singapore'],
];

function detectTimezone() {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  return tz === 'Asia/Calcutta' ? 'Asia/Kolkata' : tz;
}

export default function Register() {
  const { register, user, applySession } = useAuth();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const { data: cfg } = usePublicConfig();
  const [form, setForm] = useState({ name: '', companyName: '', email: '', password: '', country: 'US', acceptTerms: false });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const timezone = useMemo(detectTimezone, []);
  const workspaceOnly = !!user;
  const set = (k: keyof typeof form) => (v: string | boolean) => setForm((f) => ({ ...f, [k]: v }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setServerError(null);
    if (workspaceOnly) {
      if (form.companyName.trim().length < 2) return setErrors({ companyName: 'Enter your company name' });
      setBusy(true);
      try {
        const s = await api.post('/auth/workspaces', { companyName: form.companyName, timezone });
        applySession(s);
        toast.success('Workspace created');
        nav('/app', { replace: true });
      } catch (err) {
        setServerError(errorMessage(err));
      } finally {
        setBusy(false);
      }
      return;
    }
    const parsed = registerSchema.safeParse({ ...form, timezone });
    if (!parsed.success) {
      const errs: Record<string, string> = {};
      for (const i of parsed.error.issues) errs[String(i.path[0])] ??= i.message;
      return setErrors(errs);
    }
    setErrors({});
    setBusy(true);
    try {
      await register(parsed.data);
      toast.success('Your workspace is ready — welcome to VoxPilot!');
      nav('/app', { replace: true });
    } catch (err) {
      setServerError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (cfg && !cfg.signupEnabled && !workspaceOnly)
    return (
      <AuthShell title="Registrations are closed" subtitle="New sign-ups are temporarily paused by the platform administrator.">
        <Link to="/login">
          <Button block>Back to sign in</Button>
        </Link>
      </AuthShell>
    );

  return (
    <AuthShell
      title={workspaceOnly ? 'Create your workspace' : 'Start your free trial'}
      subtitle={workspaceOnly ? 'Your account is not part of a workspace yet.' : `No credit card required · ${cfg?.trialCredits ?? 100} free calling credits · ${params.get('plan') ? `${params.get('plan')} plan selected` : '14-day trial'}`}
      footer={
        !workspaceOnly && (
          <>
            Already have an account?{' '}
            <Link to="/login" className="font-semibold text-brand-700 hover:underline">
              Sign in
            </Link>
          </>
        )
      }
    >
      <form onSubmit={submit} className="space-y-4" noValidate>
        {serverError && <Callout tone="red">{serverError}</Callout>}
        {!workspaceOnly && (
          <Field label="Full name" error={errors.name} htmlFor="name">
            <Input id="name" icon={User} autoComplete="name" placeholder="Jordan Lee" value={form.name} onChange={(e) => set('name')(e.target.value)} invalid={!!errors.name} />
          </Field>
        )}
        <Field label="Company name" error={errors.companyName} htmlFor="company">
          <Input id="company" icon={Building2} autoComplete="organization" placeholder="Acme Solar" value={form.companyName} onChange={(e) => set('companyName')(e.target.value)} invalid={!!errors.companyName} />
        </Field>
        {!workspaceOnly && (
          <>
            <Field label="Work email" error={errors.email} htmlFor="email">
              <Input id="email" type="email" icon={Mail} autoComplete="email" placeholder="you@company.com" value={form.email} onChange={(e) => set('email')(e.target.value)} invalid={!!errors.email} />
            </Field>
            <Field label="Password" error={errors.password} htmlFor="password">
              <Input id="password" type="password" icon={Lock} autoComplete="new-password" placeholder="Create a strong password" value={form.password} onChange={(e) => set('password')(e.target.value)} invalid={!!errors.password} />
              <PasswordMeter password={form.password} />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Country" htmlFor="country">
                <Select id="country" value={form.country} onChange={(e) => set('country')(e.target.value)} options={COUNTRIES.map(([value, label]) => ({ value: value!, label: label! }))} />
              </Field>
              <Field label="Timezone">
                <Input value={timezone} disabled />
              </Field>
            </div>
            <div>
              <Checkbox
                checked={form.acceptTerms}
                onChange={(v) => set('acceptTerms')(v)}
                label={
                  <span>
                    I agree to the{' '}
                    <Link to="/terms" target="_blank" className="font-medium text-brand-700 hover:underline">
                      Terms
                    </Link>
                    ,{' '}
                    <Link to="/privacy" target="_blank" className="font-medium text-brand-700 hover:underline">
                      Privacy Policy
                    </Link>{' '}
                    and{' '}
                    <Link to="/acceptable-use" target="_blank" className="font-medium text-brand-700 hover:underline">
                      Acceptable Use Policy
                    </Link>
                  </span>
                }
              />
              {errors.acceptTerms && <p className="mt-1.5 text-xs font-medium text-red-600">{errors.acceptTerms}</p>}
            </div>
          </>
        )}
        <Button type="submit" size="lg" block loading={busy} iconRight={ArrowRight}>
          {workspaceOnly ? 'Create workspace' : 'Create my account'}
        </Button>
      </form>
    </AuthShell>
  );
}
