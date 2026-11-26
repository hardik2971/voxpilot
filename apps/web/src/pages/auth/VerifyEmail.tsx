import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { CheckCircle2, XCircle } from 'lucide-react';
import { api, errorMessage } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { Button, Spinner } from '../../components/ui';
import { AuthShell } from './AuthShell';

export default function VerifyEmail() {
  const [params] = useSearchParams();
  const { user, reload } = useAuth();
  const [state, setState] = useState<'loading' | 'ok' | 'error'>('loading');
  const [msg, setMsg] = useState('');
  const ran = useRef(false);
  useEffect(() => {
    if (ran.current) return;
    ran.current = true;
    const token = params.get('token');
    if (!token) {
      setState('error');
      setMsg('This verification link is missing its token.');
      return;
    }
    api
      .post('/auth/verify-email', { token })
      .then(async () => {
        setState('ok');
        if (user) await reload().catch(() => undefined);
      })
      .catch((e) => {
        setState('error');
        setMsg(errorMessage(e));
      });
  }, [params, user, reload]);
  return (
    <AuthShell title={state === 'ok' ? 'Email verified' : state === 'error' ? 'Verification failed' : 'Verifying your email…'}>
      <div className="flex flex-col items-center gap-4 rounded-2xl border border-ink-200 p-8 text-center">
        {state === 'loading' && <Spinner size={32} />}
        {state === 'ok' && <CheckCircle2 size={44} className="text-emerald-500" />}
        {state === 'error' && <XCircle size={44} className="text-red-500" />}
        <p className="text-sm text-ink-600">{state === 'ok' ? 'Thanks! Your email address is confirmed.' : state === 'error' ? msg : 'One moment please.'}</p>
        {state !== 'loading' && (
          <Link to={user ? '/app' : '/login'}>
            <Button>{user ? 'Go to dashboard' : 'Sign in'}</Button>
          </Link>
        )}
      </div>
    </AuthShell>
  );
}
