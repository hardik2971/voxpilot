import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, MailCheck, Mail } from 'lucide-react';
import { api, errorMessage } from '../../lib/api';
import { Button, Callout, Field, Input } from '../../components/ui';
import { AuthShell } from './AuthShell';

export default function ForgotPassword() {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post('/auth/forgot-password', { email });
      setSent(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <AuthShell
      title={sent ? 'Check your inbox' : 'Reset your password'}
      subtitle={sent ? undefined : 'Enter your account email and we’ll send you a secure reset link.'}
      footer={
        <Link to="/login" className="inline-flex items-center gap-1 font-semibold text-brand-700 hover:underline">
          <ArrowLeft size={14} /> Back to sign in
        </Link>
      }
    >
      {sent ? (
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-5 text-sm text-emerald-900">
          <MailCheck className="mb-2" />
          If an account exists for <b>{email}</b>, a reset link is on its way. The link expires in 1 hour.
          <p className="mt-2 text-xs text-emerald-800/80">Running locally without SMTP? The link is printed in the API server log.</p>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          {error && <Callout tone="red">{error}</Callout>}
          <Field label="Email" htmlFor="email">
            <Input id="email" type="email" icon={Mail} autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
          </Field>
          <Button type="submit" block size="lg" loading={busy} disabled={!email}>
            Send reset link
          </Button>
        </form>
      )}
    </AuthShell>
  );
}
