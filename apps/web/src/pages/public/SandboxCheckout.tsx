import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, CheckCircle2, CreditCard, FlaskConical, Lock, ShieldCheck, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import { Button, ErrorState, Logo, Skeleton, StatusBadge } from '../../components/ui';
import { api, errorMessage } from '../../lib/api';
import { fmtDateTime, formatMoney, formatNumber } from '../../lib/format';

interface Payment {
  id: string;
  kind: 'subscription' | 'credits';
  provider: string;
  amount: number;
  currency: string;
  status: string;
  description: string;
  interval: string | null;
  creditsGranted: number;
  invoiceNumber: string | null;
  createdAt: string;
  paidAt: string | null;
}

export default function SandboxCheckoutPage() {
  const { paymentId = '' } = useParams();
  const nav = useNavigate();
  const [busy, setBusy] = useState<'success' | 'fail' | null>(null);
  const q = useQuery({ queryKey: ['payment', paymentId], queryFn: () => api.get<Payment>(`/billing/payments/${paymentId}`) });
  const p = q.data;

  const complete = async (outcome: 'success' | 'fail') => {
    setBusy(outcome);
    try {
      const res = await api.post<Payment>(`/billing/sandbox/${paymentId}/complete`, { outcome });
      if (res?.status === 'paid') toast.success('Test payment confirmed by signed webhook');
      else toast.error('Test payment failed — no charge was made');
      nav(`/app/billing?payment=${paymentId}`);
    } catch (err) {
      toast.error(errorMessage(err));
      setBusy(null);
    }
  };

  return (
    <div className="vp-hero-bg relative flex min-h-screen items-center justify-center px-4 py-12">
      <div className="vp-grid-bg pointer-events-none absolute inset-0 opacity-50" />
      <div className="relative w-full max-w-md">
        <div className="mb-6 flex justify-center">
          <Logo theme="dark" size={34} />
        </div>
        <div className="overflow-hidden rounded-3xl bg-white shadow-[0_40px_120px_-30px_rgba(109,40,217,0.8)]">
          <div className="flex items-center gap-2 bg-amber-400 px-5 py-2.5 text-sm font-semibold text-amber-950">
            <FlaskConical size={16} /> Sandbox — no real money is charged
          </div>
          <div className="p-6 sm:p-7">
            {q.isLoading && (
              <div className="space-y-3">
                <Skeleton className="h-6 w-40" />
                <Skeleton className="h-12 w-32" />
                <Skeleton className="h-24 w-full" />
              </div>
            )}
            {q.error && <ErrorState error={q.error} onRetry={() => q.refetch()} />}
            {p && (
              <>
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium text-ink-500">{p.kind === 'subscription' ? 'Subscription' : 'Credit purchase'}</span>
                  <StatusBadge status={p.status} />
                </div>
                <div className="mt-2 font-display text-4xl font-bold text-ink-950">{formatMoney(p.amount, p.currency)}</div>
                {p.kind === 'subscription' && p.interval && <div className="text-sm text-ink-500">per {p.interval}</div>}
                <div className="mt-5 rounded-2xl border border-ink-200 bg-ink-50/70 p-4 text-sm">
                  <div className="font-semibold text-ink-900">{p.description}</div>
                  <div className="mt-2 flex justify-between text-ink-500">
                    <span>Reference</span>
                    <span className="font-mono text-xs">{p.id.slice(0, 8).toUpperCase()}</span>
                  </div>
                  <div className="mt-1 flex justify-between text-ink-500">
                    <span>Created</span>
                    <span>{fmtDateTime(p.createdAt)}</span>
                  </div>
                </div>

                {p.status === 'pending' ? (
                  <>
                    <div className="mt-5 flex items-center gap-3 rounded-xl border border-ink-200 px-4 py-3 text-sm text-ink-600">
                      <CreditCard size={18} className="text-brand-600" />
                      <span className="font-mono">4242 4242 4242 4242</span>
                      <span className="ml-auto text-xs text-ink-400">Test card</span>
                    </div>
                    <div className="mt-5 grid gap-2">
                      <Button size="lg" block icon={Lock} loading={busy === 'success'} disabled={!!busy} onClick={() => complete('success')}>
                        Pay {formatMoney(p.amount, p.currency)} (test)
                      </Button>
                      <Button size="lg" block variant="outline" icon={XCircle} loading={busy === 'fail'} disabled={!!busy} onClick={() => complete('fail')}>
                        Simulate failure
                      </Button>
                    </div>
                  </>
                ) : (
                  <div className="mt-6 flex flex-col items-center text-center">
                    {p.status === 'paid' ? <CheckCircle2 size={40} className="text-emerald-500" /> : <XCircle size={40} className="text-red-500" />}
                    <div className="mt-2 font-semibold text-ink-900">{p.status === 'paid' ? 'This payment is complete' : `This payment is ${p.status}`}</div>
                    {p.creditsGranted > 0 && <div className="text-sm text-ink-500">{formatNumber(p.creditsGranted)} credits were added.</div>}
                    <Link to={`/app/billing?payment=${p.id}`} className="mt-4">
                      <Button variant="outline" icon={ArrowLeft}>
                        Back to billing
                      </Button>
                    </Link>
                  </div>
                )}
                <p className="mt-6 flex items-start gap-2 text-xs leading-relaxed text-ink-500">
                  <ShieldCheck size={15} className="mt-0.5 shrink-0 text-emerald-600" />
                  Payment is confirmed only when the server receives a signed payment webhook — never from this page’s redirect. Real gateways (Stripe, PayPal, Razorpay) follow the same reconciliation path.
                </p>
              </>
            )}
          </div>
        </div>
        <div className="mt-5 text-center">
          <Link to="/app/billing" className="text-sm font-medium text-ink-300 hover:text-white">
            Cancel and return to billing
          </Link>
        </div>
      </div>
    </div>
  );
}
