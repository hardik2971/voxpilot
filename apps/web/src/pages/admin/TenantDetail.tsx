import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Bot, Coins, CreditCard, Headset, Megaphone, Phone, PhoneCall, Settings2, ShieldCheck, Users } from 'lucide-react';
import { api, errorMessage } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { fmtDate, fmtDateTime, formatMoney, formatNumber, titleCase } from '../../lib/format';
import { Avatar, Badge, Button, Callout, Card, CardHeader, DataTable, ErrorState, Field, Input, KpiCard, Modal, PageHeader, Select, Skeleton, StatRow, StatusBadge, Textarea } from '../../components/ui';
import { ReadOnlyNote, TENANT_STATUS_OPTIONS, useIsSuper, KycBadge } from './admin-shared';

export default function AdminTenantDetail() {
  const { id } = useParams();
  const isSuper = useIsSuper();
  const qc = useQueryClient();
  const nav = useNavigate();
  const { startSupport } = useAuth();
  const { data: t, isLoading, error, refetch } = useQuery({ queryKey: ['admin-tenant', id], queryFn: () => api.get(`/admin/tenants/${id}`) });
  const plans = useQuery({ queryKey: ['admin-plans'], queryFn: () => api.get('/admin/plans') });
  const [modal, setModal] = useState<'status' | 'credits' | 'support' | null>(null);
  const [form, setForm] = useState<any>({});
  const close = () => {
    setModal(null);
    setForm({});
  };
  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ['admin-tenant', id] });
    qc.invalidateQueries({ queryKey: ['admin-tenants'] });
  };

  const update = useMutation({
    mutationFn: () => api.patch(`/admin/tenants/${id}`, { status: form.status || undefined, planId: form.planId || undefined, reason: form.reason }),
    onSuccess: () => {
      toast.success('Workspace updated');
      invalidate();
      close();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const credits = useMutation({
    mutationFn: () =>
      api.post(`/admin/tenants/${id}/credits`, { amount: Math.round(Number(form.amount)) * (form.direction === 'remove' ? -1 : 1), reason: form.reason, expiresInDays: form.expiresInDays ? Number(form.expiresInDays) : null }, { 'idempotency-key': crypto.randomUUID() }),
    onSuccess: () => {
      toast.success('Credits adjusted and recorded in the ledger');
      invalidate();
      close();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const support = useMutation({
    mutationFn: () => api.post('/admin/support-sessions', { tenantId: id, reason: form.reason, minutes: Number(form.minutes ?? 30) }),
    onSuccess: async (g: any) => {
      await startSupport({ id: g.id, tenantName: g.tenantName, expiresAt: g.expiresAt });
      toast.success(`Support session started for ${g.tenantName}`);
      nav('/app');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (error) return <ErrorState error={error} onRetry={refetch} />;
  if (isLoading || !t) return <div className="space-y-4"><Skeleton className="h-16 w-1/2" /><Skeleton className="h-64" /></div>;

  return (
    <div>
      <PageHeader
        breadcrumbs={[{ label: 'Tenants', to: '/admin/tenants' }, { label: t.name }]}
        title={t.name}
        badge={<span className="inline-flex flex-wrap items-center gap-1.5"><StatusBadge status={t.status} /><KycBadge status={t.kycStatus} showNone /></span>}
        description={`${t.slug} · ${t.industry ?? 'No industry'} · ${t.country} · ${t.timezone} · created ${fmtDate(t.createdAt)}`}
        actions={
          <>
            <Button variant="outline" icon={Headset} onClick={() => { setForm({ minutes: 30 }); setModal('support'); }}>Support session</Button>
            {isSuper ? (
              <>
                <Button variant="outline" icon={Coins} onClick={() => { setForm({ direction: 'add' }); setModal('credits'); }}>Adjust credits</Button>
                <Button icon={Settings2} onClick={() => { setForm({ status: t.status, planId: t.planId }); setModal('status'); }}>Status & plan</Button>
              </>
            ) : <ReadOnlyNote />}
          </>
        }
      />
      {t.purgeAfter && (
        <div className="mb-6">
          <Callout tone="red" title={`Will be erased on ${fmtDate(t.purgeAfter)}`}>
            This workspace was closed on {fmtDate(t.closedAt)} because its last member deleted their account. On {fmtDate(t.purgeAfter)} all its data and files are erased and its phone numbers return to the pool. To keep it, set its status to Active under <b>Status &amp; plan</b>; that cancels the erase.
          </Callout>
        </div>
      )}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard label="Available credits" value={formatNumber(t.credits.available)} icon={Coins} hint={`${formatNumber(t.credits.reserved)} reserved · ${formatNumber(t.credits.lifetimeConsumed)} consumed`} />
        <KpiCard label="Calls" value={formatNumber(t.counts.calls)} icon={PhoneCall} tone="cyan" hint={`${formatNumber(t.counts.minutes)} billable minutes`} />
        <KpiCard label="Contacts" value={formatNumber(t.counts.contacts)} icon={Users} tone="pink" hint={`${t.counts.campaigns} campaigns`} />
        <KpiCard label="Agents" value={formatNumber(t.counts.agents)} icon={Bot} tone="green" hint={`${t.counts.numbers} phone numbers`} />
      </div>
      <div className="mt-6 grid gap-6 xl:grid-cols-3">
        <Card>
          <CardHeader title="Plan & subscription" icon={CreditCard} />
          <StatRow label="Current plan" value={t.plan?.name ?? 'None'} />
          <StatRow label="Monthly price" value={t.plan ? formatMoney(t.plan.priceMonthly, t.plan.currency) : '—'} />
          <StatRow label="Trial ends" value={t.trialEndsAt ? fmtDate(t.trialEndsAt) : '—'} />
          <div className="mt-3 space-y-2">
            {t.subscriptions.length === 0 && <p className="text-sm text-ink-500">No subscription history.</p>}
            {t.subscriptions.map((s: any) => (
              <div key={s.id} className="flex items-center justify-between rounded-xl border border-ink-100 px-3 py-2 text-sm">
                <div>
                  <div className="font-medium text-ink-800">{s.provider} · {s.interval}ly</div>
                  <div className="text-xs text-ink-500">{fmtDate(s.currentPeriodStart)} → {fmtDate(s.currentPeriodEnd)}{s.cancelAtPeriodEnd ? ' · cancels at period end' : ''}</div>
                </div>
                <StatusBadge status={s.status} />
              </div>
            ))}
          </div>
        </Card>
        <Card className="xl:col-span-2" padded={false}>
          <div className="p-5 pb-0"><CardHeader title="Members" icon={Users} description={t.counts?.customRoles ? `${t.counts.customRoles} custom role${t.counts.customRoles === 1 ? '' : 's'}` : 'Built-in roles only'} /></div>
          <DataTable
            rows={t.members}
            rowKey={(m: any) => m.id}
            dense
            columns={[
              { key: 'name', header: 'Member', cell: (m: any) => <div className="flex items-center gap-2.5"><Avatar name={m.name} size={28} /><div><div className="font-medium text-ink-900">{m.name}</div><div className="text-xs text-ink-500">{m.email}</div></div></div> },
              { key: 'role', header: 'Role', cell: (m: any) => <Badge tone="brand">{m.role === 'custom' ? (m.customRoleName ?? 'Custom role') : titleCase(m.role)}</Badge> },
              { key: 'status', header: 'Status', cell: (m: any) => <StatusBadge status={m.status === 'deactivated' ? 'disabled' : m.status} /> },
              { key: 'login', header: 'Last login', cell: (m: any) => <span className="text-ink-500">{fmtDateTime(m.lastLoginAt)}</span> },
            ]}
          />
        </Card>
        <Card className="xl:col-span-2" padded={false}>
          <div className="p-5 pb-0"><CardHeader title="Credit ledger" description="Append-only, latest 25 entries" icon={Coins} /></div>
          <DataTable
            rows={t.ledger}
            rowKey={(l: any) => l.id}
            dense
            columns={[
              { key: 'time', header: 'Time', cell: (l: any) => <span className="text-ink-500">{fmtDateTime(l.createdAt)}</span> },
              { key: 'type', header: 'Type', cell: (l: any) => <Badge tone={l.amount >= 0 ? 'green' : 'gray'}>{l.type}</Badge> },
              { key: 'desc', header: 'Description', cell: (l: any) => <span className="line-clamp-1">{l.description}</span> },
              { key: 'amt', header: 'Amount', align: 'right', cell: (l: any) => <span className={l.amount >= 0 ? 'font-semibold text-emerald-700' : 'font-semibold text-ink-800'}>{l.amount > 0 ? '+' : ''}{formatNumber(l.amount)}</span> },
              { key: 'after', header: 'Balance', align: 'right', cell: (l: any) => formatNumber(l.availableAfter) },
            ]}
          />
        </Card>
        <Card padded={false}>
          <div className="p-5 pb-0"><CardHeader title="Payments" icon={Megaphone} /></div>
          <div className="divide-y divide-ink-100">
            {t.payments.length === 0 && <p className="px-5 pb-5 text-sm text-ink-500">No payments yet.</p>}
            {t.payments.map((p: any) => (
              <div key={p.id} className="flex items-center justify-between gap-3 px-5 py-3 text-sm">
                <div className="min-w-0">
                  <div className="truncate font-medium text-ink-800">{p.description}</div>
                  <div className="text-xs text-ink-500">{p.invoiceNumber ?? p.provider} · {fmtDate(p.paidAt ?? p.createdAt)}</div>
                </div>
                <div className="text-right">
                  <div className="font-semibold">{formatMoney(p.amount, p.currency)}</div>
                  <StatusBadge status={p.status} />
                </div>
              </div>
            ))}
          </div>
        </Card>
      </div>

      <Modal open={modal === 'status'} onClose={close} title="Change status & plan" description="Changes are audited and the workspace owner is notified." icon={Settings2}
        footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button loading={update.isPending} disabled={(form.reason ?? '').length < 3} onClick={() => update.mutate()}>Save changes</Button></>}>
        <div className="space-y-4">
          <Field label="Status">
            <Select value={form.status ?? ''} onChange={(e) => setForm({ ...form, status: e.target.value })}>
              {TENANT_STATUS_OPTIONS.map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}
            </Select>
          </Field>
          {form.status === 'suspended' && <Callout tone="amber">Suspending pauses running campaigns and blocks workspace access except billing.</Callout>}
          <Field label="Plan">
            <Select value={form.planId ?? ''} onChange={(e) => setForm({ ...form, planId: e.target.value })}>
              {plans.data?.items?.map((p: any) => <option key={p.id} value={p.id}>{p.name} — {formatMoney(p.priceMonthly)}/mo</option>)}
            </Select>
          </Field>
          <Field label="Reason" required hint="Recorded in the audit log and shown to the tenant.">
            <Textarea rows={3} value={form.reason ?? ''} onChange={(e) => setForm({ ...form, reason: e.target.value })} placeholder="e.g. Manual upgrade approved by sales" />
          </Field>
        </div>
      </Modal>

      <Modal open={modal === 'credits'} onClose={close} title="Adjust credits" description="Creates an immutable ledger entry (grant or adjustment)." icon={Coins}
        footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button loading={credits.isPending} disabled={!Number(form.amount) || (form.reason ?? '').length < 3} onClick={() => credits.mutate()}>Apply adjustment</Button></>}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Direction">
            <Select value={form.direction} onChange={(e) => setForm({ ...form, direction: e.target.value })}>
              <option value="add">Add credits (grant)</option>
              <option value="remove">Remove credits (adjustment)</option>
            </Select>
          </Field>
          <Field label="Amount" required>
            <Input type="number" min={1} value={form.amount ?? ''} onChange={(e) => setForm({ ...form, amount: e.target.value })} placeholder="500" />
          </Field>
          {form.direction === 'add' && (
            <Field label="Expires in (days)" hint="Optional — leave empty for no expiry." className="sm:col-span-2">
              <Input type="number" min={1} value={form.expiresInDays ?? ''} onChange={(e) => setForm({ ...form, expiresInDays: e.target.value })} placeholder="90" />
            </Field>
          )}
          <Field label="Reason" required className="sm:col-span-2">
            <Textarea rows={3} value={form.reason ?? ''} onChange={(e) => setForm({ ...form, reason: e.target.value })} placeholder="e.g. Goodwill credit for carrier outage on Nov 12" />
          </Field>
        </div>
      </Modal>

      <Modal open={modal === 'support'} onClose={close} title={`Support session · ${t.name}`} icon={ShieldCheck}
        footer={<><Button variant="outline" onClick={close}>Cancel</Button><Button icon={Headset} loading={support.isPending} disabled={(form.reason ?? '').trim().length < 10} onClick={() => support.mutate()}>Start read-only session</Button></>}>
        <div className="space-y-4">
          <Callout tone="blue" icon={ShieldCheck}>
            You'll view this workspace <b>read-only</b> for a limited time. Recordings stay locked, every action is <b>audited</b>, and the tenant is <b>notified</b> with your reason.
          </Callout>
          <Field label="Reason" required hint="At least 10 characters, e.g. a ticket reference.">
            <Textarea rows={3} value={form.reason ?? ''} onChange={(e) => setForm({ ...form, reason: e.target.value })} placeholder="Ticket #4821 — customer reports campaign stuck in paused state" />
          </Field>
          <Field label="Duration">
            <Select value={String(form.minutes ?? 30)} onChange={(e) => setForm({ ...form, minutes: e.target.value })}>
              <option value="15">15 minutes</option>
              <option value="30">30 minutes</option>
              <option value="60">60 minutes</option>
            </Select>
          </Field>
          <p className="flex items-center gap-1.5 text-xs text-ink-500"><Phone size={12} /> Phone numbers and call content remain subject to normal access controls.</p>
        </div>
      </Modal>
    </div>
  );
}
