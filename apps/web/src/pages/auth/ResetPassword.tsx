import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Lock } from 'lucide-react';
import { toast } from 'sonner';
import { passwordSchema } from '@voxpilot/shared';
import { api, errorMessage } from '../../lib/api';
import { Button, Callout, Field, Input } from '../../components/ui';
import { AuthShell, PasswordMeter } from './AuthShell';

export default function ResetPassword() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const nav = useNavigate();
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    const v = passwordSchema.safeParse(pw);
    if (!v.success) return setError(v.error.issues[0]!.message);
    if (pw !== pw2) return setError('Passwords do not match');
    setBusy(true);
    setError(null);
    try {
      await api.post('/auth/reset-password', { token, password: pw });
      toast.success('Password updated. Please sign in.');
      nav('/login', { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  if (!token)
    return (
      <AuthShell title="Invalid link" subtitle="This password reset link is missing its token.">
        <Link to="/forgot-password">
          <Button block>Request a new link</Button>
        </Link>
      </AuthShell>
    );
  return (
    <AuthShell title="Choose a new password" subtitle="All other sessions will be signed out for security.">
      <form onSubmit={submit} className="space-y-4">
        {error && <Callout tone="red">{error}</Callout>}
        <Field label="New password" htmlFor="pw">
          <Input id="pw" type="password" icon={Lock} autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} />
          <PasswordMeter password={pw} />
        </Field>
        <Field label="Confirm password" htmlFor="pw2">
          <Input id="pw2" type="password" icon={Lock} autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} />
        </Field>
        <Button type="submit" block size="lg" loading={busy}>
          Update password
        </Button>
      </form>
    </AuthShell>
  );
}
