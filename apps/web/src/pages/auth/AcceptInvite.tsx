import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Building2, Lock, User } from 'lucide-react';
import { toast } from 'sonner';
import { ROLE_DESCRIPTIONS, ROLE_LABELS, type TenantRole } from '@voxpilot/shared';
import { api, errorMessage } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { Badge, Button, Callout, ErrorState, Field, Input, Skeleton } from '../../components/ui';
import { AuthShell, PasswordMeter } from './AuthShell';

export default function AcceptInvite() {
  const { token = '' } = useParams();
  const nav = useNavigate();
  const { applySession } = useAuth();
  const q = useQuery({ queryKey: ['invite', token], queryFn: () => api.get<{ email: string; role: TenantRole | 'custom'; roleName?: string | null; roleDescription?: string | null; tenantName: string; accountExists: boolean }>(`/auth/invitations/${token}`), retry: false });
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const s = await api.post('/auth/invitations/accept', { token, password, ...(q.data?.accountExists ? {} : { name }) });
      applySession(s);
      toast.success(`You joined ${q.data?.tenantName}`);
      nav('/app', { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (q.isLoading)
    return (
      <AuthShell title="Loading invitation…">
        <Skeleton className="h-40 w-full" />
      </AuthShell>
    );
  if (q.error)
    return (
      <AuthShell title="Invitation unavailable">
        <ErrorState error={q.error} />
        <Link to="/login">
          <Button block variant="outline">
            Go to sign in
          </Button>
        </Link>
      </AuthShell>
    );
  const inv = q.data!;
  return (
    <AuthShell title={`Join ${inv.tenantName}`} subtitle="You’ve been invited to collaborate on VoxPilot.">
      <div className="mb-6 flex items-center gap-3 rounded-2xl border border-brand-200 bg-brand-50/60 p-4">
        <span className="inline-flex h-11 w-11 items-center justify-center rounded-xl bg-white text-brand-700 shadow-sm">
          <Building2 size={20} />
        </span>
        <div className="min-w-0">
          <div className="font-semibold text-ink-900">{inv.tenantName}</div>
          <div className="flex items-center gap-2 text-xs text-ink-600">
            <Badge tone="brand">{inv.role === 'custom' ? (inv.roleName ?? 'Custom role') : ROLE_LABELS[inv.role]}</Badge> {inv.role === 'custom' ? (inv.roleDescription ?? '') : ROLE_DESCRIPTIONS[inv.role]}
          </div>
        </div>
      </div>
      <form onSubmit={submit} className="space-y-4">
        {error && <Callout tone="red">{error}</Callout>}
        <Field label="Email">
          <Input value={inv.email} disabled />
        </Field>
        {!inv.accountExists && (
          <Field label="Your name" htmlFor="name">
            <Input id="name" icon={User} value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
          </Field>
        )}
        <Field label={inv.accountExists ? 'Your existing password' : 'Create a password'} htmlFor="pw">
          <Input id="pw" type="password" icon={Lock} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={inv.accountExists ? 'current-password' : 'new-password'} />
          {!inv.accountExists && <PasswordMeter password={password} />}
        </Field>
        <Button type="submit" block size="lg" loading={busy} disabled={!password || (!inv.accountExists && !name)}>
          Accept invitation
        </Button>
      </form>
    </AuthShell>
  );
}
