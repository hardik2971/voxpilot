import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CalendarClock, Check, Coins, CreditCard, FileText, Gauge, Printer, Receipt, Sparkles, Wallet, Zap } from 'lucide-react';
import { CREDIT_LEDGER_TYPES } from '@voxpilot/shared';
import { api, ApiError, errorMessage, type Paged } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { cn, fmtDate, fmtDateTime, formatMoney, formatNumber, titleCase } from '../../lib/format';
import { Badge, Button, Callout, Card, CardHeader, DataTable, EmptyState, ErrorState, KpiCard, Modal, PageHeader, Pagination, PermissionDenied, Progress, Segmented, Select, Skeleton, StatRow, StatusBadge, useConfirm, type Column } from '../../components/ui';

interface Plan {
  id: string;
  name: string;
  slug: string;
  description: string;
  priceMonthly: number;
  priceYearly: number;
  currency: string;
  includedCredits: number;
  limits: Record<string, number>;
  features: string[];
  isFeatured: boolean;
}
interface Pkg {
  id: string;
  name: string;
  credits: number;
  bonusCredits: number;
  price: number;
  currency: string;
}
interface Summary {
  tenantStatus: string;
  trialEndsAt: string | null;
  plan: Plan | null;
  subscription: { id: string; status: string; interval: string; provider: string; currentPeriodEnd: string | null; cancelAtPeriodEnd: boolean; prepaid?: boolean } | null;
  credits: { available: number; reserved: number; lifetimeConsumed: number };
  consumedThisMonth: number;
  lowCreditThreshold: number;
  usage: Record<string, { used: number; limit: number }>;
  providerCosts: { provider: string; usageType: string; quantity: number; costMinor: number }[];
  pricing: { creditsPerMinute: number; phoneNumberMonthlyCredits: number; minimumReserveMinutes: number };
  paymentProviders: Gateway[];
}
/** A configured payment gateway and the currencies it can charge ('*' = any). */
interface Gateway {
  name: string;
  label: string;
  supportsSubscriptions: boolean;
  currencies?: string[] | '*';
}
const canCharge = (g: Gateway | undefined, currency: string) => !!g && (!g.currencies || g.currencies === '*' || g.currencies.includes(currency.toUpperCase()));
interface Payment {
  id: string;
  kind: string;
  provider: string;
  amount: number;
  currency: string;
  taxAmount: number;
  status: string;
  description: string;
  invoiceNumber: string | null;
  creditsGranted: number;
  paidAt: string | null;
  createdAt: string;
}
interface LedgerEntry {
  id: string;
  type: string;
  amount: number;
  reservedDelta: number;
  availableAfter: number;
  description: string;
  createdAt: string;
  expiresAt: string | null;
}

const USAGE_LABELS: Record<string, string> = { agents: 'AI agents', campaigns: 'Campaigns', contacts: 'Contacts', phoneNumbers: 'Phone numbers', teamMembers: 'Team members' };

function go(url: string, nav: (p: string) => void) {
  if (/^https?:\/\//.test(url)) {
    const u = new URL(url);
    if (u.origin === window.location.origin) nav(u.pathname + u.search);
    else window.location.href = url;
  } else nav(url);
}

export default function BillingPage() {
  const { can } = useAuth();
  const qc = useQueryClient();
  const nav = useNavigate();
  const confirm = useConfirm();
  const [params, setParams] = useSearchParams();
  const manage = can('billing.manage');
  const summary = useQuery({ queryKey: ['billing', 'summary'], queryFn: () => api.get<Summary>('/billing/summary'), enabled: can('billing.view') });
  const catalog = useQuery({ queryKey: ['billing', 'plans'], queryFn: () => api.get<{ plans: Plan[]; packages: Pkg[] }>('/billing/plans'), enabled: can('billing.view') });
  const invoices = useQuery({ queryKey: ['billing', 'invoices'], queryFn: () => api.get<{ items: Payment[] }>('/billing/invoices'), enabled: can('billing.view') });
  const [interval, setInterval] = useState<'month' | 'year'>('month');
  const [provider, setProvider] = useState('');
  const [packProvider, setPackProvider] = useState('');
  const [invoice, setInvoice] = useState<Payment | null>(null);
  const [ledgerType, setLedgerType] = useState('');
  const [ledgerPage, setLedgerPage] = useState(1);
  const ledger = useQuery({
    queryKey: ['billing', 'ledger', ledgerType, ledgerPage],
    queryFn: () => api.get<Paged<LedgerEntry>>('/billing/ledger', { type: ledgerType, page: ledgerPage, pageSize: 15 }),
    enabled: can('billing.view'),
  });

  // Recurring gateways (Stripe) renew plans automatically; the others (Razorpay, PayPal) sell plans prepaid:
  // one payment per month or year, renewed by paying again. Credit packs can use any configured gateway.
  const gateways = summary.data?.paymentProviders ?? [];
  const planGateways = gateways;
  const planGateway = planGateways.find((g) => g.name === provider);
  const packGateway = gateways.find((g) => g.name === packProvider);
  useEffect(() => {
    if (!planGateways.some((g) => g.name === provider) && planGateways.length) setProvider(planGateways[0]!.name);
    if (!gateways.some((g) => g.name === packProvider) && gateways.length) setPackProvider(gateways[0]!.name);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [summary.data]);

  const refreshAll = () => {
    qc.invalidateQueries({ queryKey: ['billing'] });
    qc.invalidateQueries({ queryKey: ['tenant-current'] });
  };

  // Return from checkout: poll the payment until the verified webhook settles it.
  const polled = useRef<string | null>(null);
  useEffect(() => {
    const paymentId = params.get('payment');
    if (params.get('canceled')) {
      toast.info('Checkout canceled — no charge was made.');
      setParams({}, { replace: true });
    }
    if (params.get('status') === 'success') {
      toast.success('Plan updated');
      refreshAll();
      setParams({}, { replace: true });
    }
    if (!paymentId || polled.current === paymentId) return;
    polled.current = paymentId;
    const tid = toast.loading('Confirming your payment…');
    let tries = 0;
    const tick = async () => {
      tries++;
      try {
        const p = await api.get<Payment>(`/billing/payments/${paymentId}`);
        if (p.status === 'paid') {
          toast.success(p.creditsGranted ? `Payment confirmed — ${formatNumber(p.creditsGranted)} credits added` : 'Payment confirmed — your plan is active', { id: tid });
          refreshAll();
          setParams({}, { replace: true });
          return;
        }
        if (p.status === 'failed' || p.status === 'canceled') {
          toast.error('Payment failed — no charge was made.', { id: tid });
          refreshAll();
          setParams({}, { replace: true });
          return;
        }
      } catch (e) {
        // The payment belongs to another workspace (or no longer exists): stop instead of polling for nothing.
        if (e instanceof ApiError && e.status === 404) {
          toast.error('This payment is not in the workspace you are viewing. Switch to the workspace that paid to see it.', { id: tid });
          setParams({}, { replace: true });
          return;
        }
      }
      if (tries < 15) setTimeout(tick, 2000);
      else {
        toast.info('Payment is still processing. It will appear once the gateway confirms it.', { id: tid });
        setParams({}, { replace: true });
      }
    };
    void tick();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params]);

  const checkout = useMutation({
    mutationFn: (planId: string) => api.post<{ checkoutUrl: string }>('/billing/checkout', { planId, interval, provider }),
    onSuccess: (r) => go(r.checkoutUrl, nav),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const renew = useMutation({
    mutationFn: (v: { planId: string; interval: string; provider: string }) => api.post<{ checkoutUrl: string }>('/billing/checkout', v),
    onSuccess: (r) => go(r.checkoutUrl, nav),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const buy = useMutation({
    mutationFn: (packageId: string) => api.post<{ checkoutUrl: string }>('/billing/credits/purchase', { packageId, provider: packProvider }),
    onSuccess: (r) => go(r.checkoutUrl, nav),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const cancel = useMutation({
    mutationFn: () => api.post<{ endsAt: string | null }>('/billing/subscription/cancel'),
    onSuccess: (r) => {
      toast.success(`Subscription will end on ${fmtDate(r.endsAt)}`);
      refreshAll();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const ledgerCols: Column<LedgerEntry>[] = useMemo(
    () => [
      { key: 'date', header: 'Date', cell: (r) => <span className="whitespace-nowrap text-ink-600">{fmtDateTime(r.createdAt)}</span> },
      { key: 'type', header: 'Type', cell: (r) => <Badge tone={r.amount > 0 ? 'green' : r.type === 'reserve' ? 'amber' : r.type === 'release' ? 'blue' : 'gray'}>{titleCase(r.type)}</Badge> },
      {
        key: 'desc',
        header: 'Description',
        cell: (r) => (
          <span className="text-ink-700">
            {r.description}
            {r.expiresAt && <span className="ml-2 text-xs text-amber-700">expires {fmtDate(r.expiresAt)}</span>}
          </span>
        ),
      },
      { key: 'amount', header: 'Credits', align: 'right', cell: (r) => <span className={cn('font-semibold tabular-nums', r.amount > 0 ? 'text-emerald-600' : r.amount < 0 ? 'text-red-600' : 'text-ink-400')}>{r.amount > 0 ? '+' : ''}{formatNumber(r.amount)}</span> },
      { key: 'after', header: 'Balance after', align: 'right', cell: (r) => <span className="tabular-nums text-ink-700">{formatNumber(r.availableAfter)}</span> },
    ],
    [],
  );

  const invoiceCols: Column<Payment>[] = [
    { key: 'num', header: 'Invoice', cell: (r) => <span className="font-mono text-xs font-medium text-ink-800">{r.invoiceNumber ?? '—'}</span> },
    { key: 'date', header: 'Date', cell: (r) => fmtDate(r.paidAt ?? r.createdAt) },
    { key: 'desc', header: 'Description', cell: (r) => <span className="text-ink-800">{r.description}</span> },
    { key: 'gw', header: 'Gateway', cell: (r) => <span className="capitalize text-ink-600">{r.provider}</span> },
    { key: 'credits', header: 'Credits', align: 'right', cell: (r) => (r.creditsGranted ? `+${formatNumber(r.creditsGranted)}` : '—') },
    { key: 'amount', header: 'Amount', align: 'right', cell: (r) => <span className="font-semibold text-ink-900">{formatMoney(r.amount, r.currency)}</span> },
    { key: 'status', header: 'Status', cell: (r) => <StatusBadge status={r.status} /> },
    {
      key: 'act',
      header: '',
      align: 'right',
      cell: (r) => (
        <Button size="xs" variant="ghost" icon={FileText} onClick={() => setInvoice(r)}>
          View
        </Button>
      ),
    },
  ];

  if (!can('billing.view')) return <PermissionDenied what="billing" />;
  if (summary.error) return <ErrorState error={summary.error} onRetry={() => summary.refetch()} />;
  const s = summary.data;
  const sub = s?.subscription;
  const currentPlanId = s?.plan?.id;
  const low = s ? s.credits.available < s.lowCreditThreshold : false;

  return (
    <div className="space-y-6">
      <PageHeader title="Billing & Credits" description="Your plan, credit balance, usage, invoices and the full credit ledger." />

      {s?.tenantStatus === 'past_due' && <Callout tone="red" title="Payment past due" icon={CreditCard}>Update your payment to keep campaigns running.</Callout>}
      {low && <Callout tone="amber" title="Credits are running low" icon={Coins}>New calls pause when credits run out. Buy a credit pack below to keep campaigns dialing.</Callout>}

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="relative overflow-hidden lg:col-span-1">
          <div className="pointer-events-none absolute -right-10 -top-10 h-40 w-40 rounded-full bg-brand-100/60 blur-2xl" />
          <CardHeader title="Current plan" icon={Sparkles} />
          {!s ? (
            <Skeleton className="h-28" />
          ) : (
            <div className="relative">
              <div className="flex items-baseline gap-2">
                <span className="font-display text-3xl font-bold text-ink-950">{s.plan?.name ?? 'No plan'}</span>
                {sub && <StatusBadge status={sub.status} />}
                {!sub && s.tenantStatus === 'trial' && <StatusBadge status="trial" />}
              </div>
              {s.plan && (
                <p className="mt-1 text-sm text-ink-500">
                  {formatMoney(sub?.interval === 'year' ? s.plan.priceYearly : s.plan.priceMonthly, s.plan.currency)} / {sub?.interval === 'year' ? 'year' : 'month'} · {formatNumber(s.plan.includedCredits)} credits per period
                </p>
              )}
              <div className="mt-4 space-y-0.5 border-t border-ink-100 pt-2">
                {sub?.currentPeriodEnd && <StatRow label={sub.prepaid ? 'Paid until' : sub.cancelAtPeriodEnd ? 'Ends on' : 'Renews on'} value={fmtDate(sub.currentPeriodEnd)} />}
                {sub && <StatRow label="Gateway" value={<span className="capitalize">{sub.provider}</span>} />}
                {s.trialEndsAt && s.tenantStatus === 'trial' && <StatRow label="Trial ends" value={fmtDate(s.trialEndsAt)} />}
              </div>
              {sub?.prepaid ? (
                <Callout
                  tone="blue"
                  icon={CalendarClock}
                  action={
                    manage && currentPlanId ? (
                      <Button
                        size="sm"
                        loading={renew.isPending}
                        disabled={!gateways.some((g) => g.name === sub.provider) && !provider}
                        onClick={() => renew.mutate({ planId: currentPlanId, interval: sub.interval === 'year' ? 'year' : 'month', provider: gateways.some((g) => g.name === sub.provider) ? sub.provider : provider })}
                      >
                        Renew
                      </Button>
                    ) : undefined
                  }
                >
                  Paid in advance until {fmtDate(sub.currentPeriodEnd)}; it does not renew automatically. Renew any time to add another {sub.interval === 'year' ? 'year' : 'month'} (no days are lost).
                </Callout>
              ) : (
                sub?.cancelAtPeriodEnd && (
                  <Callout tone="amber" icon={CalendarClock}>
                    Cancellation scheduled. You keep access until {fmtDate(sub.currentPeriodEnd)}, then move to the free plan.
                  </Callout>
                )
              )}
              {manage && sub && !sub.cancelAtPeriodEnd && sub.provider !== 'none' && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="mt-3 !px-0 text-red-600 hover:!bg-transparent hover:underline"
                  loading={cancel.isPending}
                  onClick={async () => {
                    if (await confirm({ title: 'Cancel subscription?', message: 'Your plan stays active until the end of the current period. Unused plan credits remain in your balance.', confirmLabel: 'Cancel subscription', tone: 'danger' })) cancel.mutate();
                  }}
                >
                  Cancel subscription
                </Button>
              )}
            </div>
          )}
        </Card>

        <div className="grid gap-4 sm:grid-cols-2 lg:col-span-2">
          <KpiCard label="Available credits" value={s ? formatNumber(s.credits.available) : '—'} icon={Wallet} loading={!s} tone={low ? 'amber' : 'brand'} hint={s ? `Low-balance alert below ${formatNumber(s.lowCreditThreshold)}` : undefined} />
          <KpiCard label="Reserved for live calls" value={s ? formatNumber(s.credits.reserved) : '—'} icon={Zap} loading={!s} tone="cyan" hint="Released or settled when calls end" />
          <KpiCard label="Consumed this month" value={s ? formatNumber(s.consumedThisMonth) : '—'} icon={Gauge} loading={!s} tone="pink" hint={s ? `${formatNumber(s.credits.lifetimeConsumed)} lifetime` : undefined} />
          <Card>
            <p className="text-[13px] font-medium text-ink-500">How credits work</p>
            {s ? (
              <ul className="mt-2 space-y-1.5 text-sm text-ink-700">
                <li>
                  <b>{s.pricing.creditsPerMinute}</b> credit{s.pricing.creditsPerMinute === 1 ? '' : 's'} per started billable minute
                </li>
                <li>
                  <b>{s.pricing.phoneNumberMonthlyCredits}</b> credits / month per phone number
                </li>
                <li>
                  At least <b>{s.pricing.minimumReserveMinutes}</b> minutes are reserved before each call
                </li>
              </ul>
            ) : (
              <Skeleton className="mt-2 h-16" />
            )}
          </Card>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title="Plan usage" description="Current usage against your plan limits." icon={Gauge} />
          {!s ? (
            <Skeleton className="h-40" />
          ) : (
            <div className="space-y-4">
              {Object.entries(s.usage).map(([k, u]) => {
                const unlimited = u.limit < 0;
                const ratio = unlimited ? 0 : u.limit ? u.used / u.limit : 1;
                return (
                  <div key={k}>
                    <div className="mb-1.5 flex items-center justify-between text-sm">
                      <span className="font-medium text-ink-700">{USAGE_LABELS[k] ?? titleCase(k)}</span>
                      <span className="tabular-nums text-ink-500">
                        {formatNumber(u.used)} / {unlimited ? 'Unlimited' : formatNumber(u.limit)}
                      </span>
                    </div>
                    <Progress value={unlimited ? 0.04 : ratio} tone={ratio >= 0.9 ? 'red' : ratio >= 0.75 ? 'amber' : 'brand'} size="sm" />
                  </div>
                );
              })}
            </div>
          )}
        </Card>
        <Card>
          <CardHeader title="Provider costs (billed separately)" description="Estimated telephony, voice and AI provider costs this month." icon={Receipt} />
          <Callout tone="blue">Platform credits are not the same as provider charges. Twilio, ElevenLabs and OpenAI bill their own accounts directly; these figures are estimates for reconciliation.</Callout>
          <div className="mt-3">
            {!s ? (
              <Skeleton className="h-24" />
            ) : s.providerCosts.length === 0 ? (
              <p className="py-6 text-center text-sm text-ink-500">No provider usage recorded this month.</p>
            ) : (
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-[11px] font-semibold uppercase tracking-wider text-ink-500">
                    <th className="py-2">Provider</th>
                    <th className="py-2">Usage</th>
                    <th className="py-2 text-right">Quantity</th>
                    <th className="py-2 text-right">Est. cost</th>
                  </tr>
                </thead>
                <tbody>
                  {s.providerCosts.map((p) => (
                    <tr key={p.provider + p.usageType} className="border-t border-ink-100">
                      <td className="py-2 font-medium capitalize text-ink-800">{p.provider === 'simulator' ? 'Call simulator' : p.provider}</td>
                      <td className="py-2 text-ink-600">{titleCase(p.usageType)}</td>
                      <td className="py-2 text-right tabular-nums">{formatNumber(Math.round(p.quantity))}</td>
                      <td className="py-2 text-right font-semibold tabular-nums">{formatMoney(p.costMinor)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </Card>
      </div>

      <Card>
        <CardHeader
          title="Change plan"
          description="Upgrade or downgrade any time. Payment is confirmed by the gateway's verified webhook before changes apply."
          icon={CreditCard}
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <Segmented size="sm" value={interval} onChange={setInterval} options={[{ value: 'month', label: 'Monthly' }, { value: 'year', label: 'Annual · save ~17%' }]} />
              {planGateways.length > 0 && (
                <Select aria-label="Payment gateway for subscriptions" className="!h-8 w-auto text-xs" value={provider} onChange={(e) => setProvider(e.target.value)} options={planGateways.map((p) => ({ value: p.name, label: p.supportsSubscriptions ? p.label : `${p.label} (prepaid)` }))} />
              )}
            </div>
          }
        />
        {s && s.paymentProviders.length === 0 && <Callout tone="amber">No payment gateway is configured. Ask the platform administrator to enable Stripe or another provider.</Callout>}
        {planGateway && !planGateway.supportsSubscriptions && (
          <Callout tone="blue" icon={CalendarClock}>
            With {planGateway.label}, a plan is paid in advance for one {interval === 'year' ? 'year' : 'month'} and does not renew automatically. You get a reminder 7 days and 1 day before it ends, and can renew any time without losing days.
          </Callout>
        )}
        {!catalog.data ? (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-72" />
            ))}
          </div>
        ) : (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            {catalog.data.plans.map((p) => {
              const current = p.id === currentPlanId;
              // A prepaid plan can be renewed with a prepaid gateway from its own card.
              const renewable = !!sub?.prepaid && !!planGateway && !planGateway.supportsSubscriptions;
              const price = interval === 'year' ? p.priceYearly : p.priceMonthly;
              return (
                <div key={p.id} className={cn('relative flex flex-col rounded-2xl border p-5 transition', p.isFeatured ? 'border-brand-400 bg-gradient-to-b from-brand-50/80 to-white shadow-[var(--shadow-glow)]' : 'border-ink-200 bg-white', current && 'ring-2 ring-brand-500')}>
                  {p.isFeatured && <span className="absolute -top-3 left-5 rounded-full bg-gradient-to-r from-brand-600 to-accent-500 px-3 py-0.5 text-[11px] font-semibold text-white">Most popular</span>}
                  <div className="flex items-center justify-between">
                    <h4 className="text-lg font-bold text-ink-950">{p.name}</h4>
                    {current && <Badge tone="brand">Current</Badge>}
                  </div>
                  <p className="mt-1 min-h-10 text-sm text-ink-500">{p.description}</p>
                  <div className="mt-3">
                    <span className="font-display text-3xl font-bold text-ink-950">{price === 0 ? 'Free' : formatMoney(price, p.currency)}</span>
                    {price > 0 && <span className="text-sm text-ink-500"> / {interval === 'year' ? 'year' : 'month'}</span>}
                  </div>
                  <ul className="mt-4 flex-1 space-y-2 text-sm text-ink-700">
                    {p.features.map((f) => (
                      <li key={f} className="flex gap-2">
                        <Check size={16} className="mt-0.5 shrink-0 text-brand-600" />
                        {f}
                      </li>
                    ))}
                  </ul>
                  <Button
                    className="mt-5"
                    block
                    variant={p.isFeatured ? 'primary' : 'outline'}
                    disabled={!manage || (current && !(renewable && price > 0)) || !provider || (price > 0 && !canCharge(planGateway, p.currency))}
                    title={price > 0 && planGateway && !canCharge(planGateway, p.currency) ? `${planGateway.label} cannot charge ${p.currency}` : undefined}
                    loading={checkout.isPending && checkout.variables === p.id}
                    onClick={() => checkout.mutate(p.id)}
                  >
                    {current ? (renewable && price > 0 ? `Renew (${interval === 'year' ? '1 year' : '1 month'})` : 'Current plan') : price === 0 ? 'Switch to free' : (s?.plan?.priceMonthly ?? 0) > p.priceMonthly ? 'Downgrade' : 'Upgrade'}
                  </Button>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      <Card>
        <CardHeader
          title="Buy credit packs"
          description="One-time top-ups. Bonus credits expire after 90 days."
          icon={Coins}
          actions={
            gateways.length > 1 && (
              <Select aria-label="Payment gateway for credit packs" className="!h-8 w-auto text-xs" value={packProvider} onChange={(e) => setPackProvider(e.target.value)} options={gateways.map((p) => ({ value: p.name, label: p.label }))} />
            )
          }
        />
        {!catalog.data ? (
          <Skeleton className="h-32" />
        ) : catalog.data.packages.length === 0 ? (
          <EmptyState icon={Coins} title="No credit packs available" />
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {catalog.data.packages.map((p) => (
              <div key={p.id} className="flex flex-col rounded-2xl border border-ink-200 bg-white p-5 transition hover:border-brand-300 hover:shadow-[var(--shadow-card)]">
                <div className="text-sm font-semibold text-ink-500">{p.name}</div>
                <div className="mt-1 font-display text-2xl font-bold text-ink-950">{formatNumber(p.credits)} credits</div>
                {p.bonusCredits > 0 ? <Badge tone="green" className="mt-1 self-start">+{formatNumber(p.bonusCredits)} bonus</Badge> : <span className="mt-1 h-5" />}
                <div className="mt-3 text-sm text-ink-500">
                  {formatMoney(p.price, p.currency)} · {formatMoney(Math.round(p.price / (p.credits + p.bonusCredits)), p.currency)} / credit
                </div>
                <Button className="mt-4" variant="secondary" block disabled={!manage || !packProvider || !canCharge(packGateway, p.currency)} loading={buy.isPending && buy.variables === p.id} onClick={() => buy.mutate(p.id)}>
                  Buy for {formatMoney(p.price, p.currency)}
                </Button>
                {packGateway && !canCharge(packGateway, p.currency) && <p className="mt-1.5 text-center text-[11px] text-ink-500">{packGateway.label} cannot charge {p.currency}</p>}
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card padded={false}>
        <div className="p-5 pb-0">
          <CardHeader title="Invoices & payments" icon={FileText} />
        </div>
        {invoices.error ? (
          <ErrorState error={invoices.error} onRetry={() => invoices.refetch()} />
        ) : (
          <DataTable columns={invoiceCols} rows={invoices.data?.items} loading={invoices.isLoading} rowKey={(r) => r.id} empty={<EmptyState icon={FileText} title="No invoices yet" description="Payments will appear here after your first purchase." />} />
        )}
      </Card>

      <Card padded={false}>
        <div className="flex flex-wrap items-start justify-between gap-3 p-5 pb-3">
          <div>
            <h3 className="text-[15px] font-semibold text-ink-900">Credit ledger</h3>
            <p className="text-sm text-ink-500">Append-only record of every credit movement: grants, purchases, reservations, usage and refunds.</p>
          </div>
          <Select
            aria-label="Filter by type"
            className="w-44"
            value={ledgerType}
            onChange={(e) => {
              setLedgerType(e.target.value);
              setLedgerPage(1);
            }}
          >
            <option value="">All types</option>
            {CREDIT_LEDGER_TYPES.map((t) => (
              <option key={t} value={t}>
                {titleCase(t)}
              </option>
            ))}
          </Select>
        </div>
        {ledger.error ? (
          <ErrorState error={ledger.error} onRetry={() => ledger.refetch()} />
        ) : (
          <>
            <DataTable columns={ledgerCols} rows={ledger.data?.items} loading={ledger.isLoading} rowKey={(r) => r.id} dense empty={<EmptyState icon={Coins} title="No ledger entries" />} />
            {ledger.data && <Pagination page={ledger.data.page} pageCount={ledger.data.pageCount} total={ledger.data.total} pageSize={ledger.data.pageSize} onPage={setLedgerPage} />}
          </>
        )}
      </Card>

      <InvoiceModal payment={invoice} onClose={() => setInvoice(null)} />
    </div>
  );
}

function InvoiceModal({ payment, onClose }: { payment: Payment | null; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const print = () => {
    if (!ref.current) return;
    const w = window.open('', '_blank', 'width=800,height=900');
    if (!w) return;
    w.document.write(`<!doctype html><html><head><title>Invoice ${payment?.invoiceNumber ?? ''}</title><style>body{font-family:Inter,Segoe UI,Arial,sans-serif;color:#0b1020;padding:40px}table{width:100%;border-collapse:collapse}td,th{padding:8px 0;text-align:left;border-bottom:1px solid #eef0f6}.r{text-align:right}h1{color:#6d28d9;margin:0}small{color:#6b7290}</style></head><body>${ref.current.innerHTML}</body></html>`);
    w.document.close();
    w.focus();
    w.print();
  };
  return (
    <Modal
      open={!!payment}
      onClose={onClose}
      title={`Invoice ${payment?.invoiceNumber ?? ''}`}
      size="lg"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
          <Button icon={Printer} onClick={print}>
            Print / Save PDF
          </Button>
        </>
      }
    >
      {payment && (
        <div ref={ref}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
            <div>
              <h1 className="font-display text-2xl font-bold text-brand-700">VoxPilot</h1>
              <small className="text-xs text-ink-500">AI Voice &amp; Lead Intelligence</small>
            </div>
            <div style={{ textAlign: 'right' }} className="text-sm">
              <div className="font-semibold">Invoice {payment.invoiceNumber ?? '—'}</div>
              <div className="text-ink-500">Issued {fmtDate(payment.paidAt ?? payment.createdAt)}</div>
              <div className="mt-1 uppercase">{payment.status}</div>
            </div>
          </div>
          <table className="mt-6 w-full text-sm">
            <thead>
              <tr className="text-left text-xs uppercase text-ink-500">
                <th>Description</th>
                <th className="r text-right">Amount</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>
                  {payment.description}
                  {payment.creditsGranted > 0 && <div className="text-xs text-ink-500">{formatNumber(payment.creditsGranted)} credits granted</div>}
                </td>
                <td className="r text-right">{formatMoney(payment.amount - payment.taxAmount, payment.currency)}</td>
              </tr>
              <tr>
                <td>Tax</td>
                <td className="r text-right">{formatMoney(payment.taxAmount, payment.currency)}</td>
              </tr>
              <tr>
                <td className="font-semibold">Total</td>
                <td className="r text-right font-semibold">{formatMoney(payment.amount, payment.currency)}</td>
              </tr>
            </tbody>
          </table>
          <p className="mt-6 text-xs text-ink-500">
            Paid via {payment.provider}. Payment reference {payment.id}. Card details are processed by the payment gateway and never stored by VoxPilot.
          </p>
        </div>
      )}
    </Modal>
  );
}
