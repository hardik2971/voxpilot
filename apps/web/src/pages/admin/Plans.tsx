import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Check, Package, Pencil, Plus, Star, Trash2, X } from 'lucide-react';
import { api, errorMessage } from '../../lib/api';
import { cn, formatMoney, formatNumber } from '../../lib/format';
import { Badge, Button, EmptyState, ErrorState, Field, IconButton, Input, Modal, PageHeader, Skeleton, Switch, Textarea, useConfirm } from '../../components/ui';
import { dollarsToMinor, minorToDollars, ReadOnlyNote, useIsSuper } from './admin-shared';

const LIMITS: { key: string; label: string }[] = [
  { key: 'agents', label: 'AI agents' },
  { key: 'campaigns', label: 'Campaigns' },
  { key: 'contacts', label: 'Contacts' },
  { key: 'concurrentCalls', label: 'Concurrent calls' },
  { key: 'phoneNumbers', label: 'Phone numbers' },
  { key: 'teamMembers', label: 'Team members' },
  { key: 'knowledgeMb', label: 'Knowledge (MB)' },
];
const lim = (n: number) => (n < 0 ? 'Unlimited' : formatNumber(n));

const empty = () => ({
  name: '',
  slug: '',
  description: '',
  priceMonthly: '0',
  priceYearly: '0',
  currency: 'USD',
  includedCredits: 0,
  trialDays: 0,
  limits: { agents: 2, campaigns: 3, contacts: 500, concurrentCalls: 2, phoneNumbers: 1, teamMembers: 2, knowledgeMb: 20 } as Record<string, number>,
  features: [] as string[],
  isActive: true,
  isPublic: true,
  isFeatured: false,
  sortOrder: 10,
});

export default function AdminPlans() {
  const isSuper = useIsSuper();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['admin-plans'], queryFn: () => api.get('/admin/plans') });
  const [editing, setEditing] = useState<{ id?: string } | null>(null);
  const [f, setF] = useState(empty());
  const [feature, setFeature] = useState('');

  const open = (p?: any) => {
    setEditing(p ? { id: p.id } : {});
    setF(p ? { ...empty(), ...p, priceMonthly: minorToDollars(p.priceMonthly), priceYearly: minorToDollars(p.priceYearly), limits: { ...empty().limits, ...p.limits }, features: [...(p.features ?? [])] } : empty());
  };
  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: f.name,
        slug: f.slug,
        description: f.description,
        priceMonthly: dollarsToMinor(f.priceMonthly),
        priceYearly: dollarsToMinor(f.priceYearly),
        currency: f.currency.toUpperCase(),
        includedCredits: Number(f.includedCredits),
        trialDays: Number(f.trialDays),
        limits: Object.fromEntries(LIMITS.map((l) => [l.key, Number(f.limits[l.key])])),
        features: f.features,
        isActive: f.isActive,
        isPublic: f.isPublic,
        isFeatured: f.isFeatured,
        sortOrder: Number(f.sortOrder),
      };
      return editing?.id ? api.patch(`/admin/plans/${editing.id}`, body) : api.post('/admin/plans', body);
    },
    onSuccess: () => {
      toast.success('Plan saved');
      qc.invalidateQueries({ queryKey: ['admin-plans'] });
      setEditing(null);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const del = useMutation({
    mutationFn: (id: string) => api.delete(`/admin/plans/${id}`),
    onSuccess: () => {
      toast.success('Plan deleted');
      qc.invalidateQueries({ queryKey: ['admin-plans'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <div>
      <PageHeader title="Plans & Pricing" description="Subscription tiers, included credits and plan limits enforced by the API." actions={isSuper ? <Button icon={Plus} onClick={() => open()}>New plan</Button> : <ReadOnlyNote />} />
      {error && <ErrorState error={error} onRetry={refetch} />}
      {isLoading && <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-96" />)}</div>}
      {data?.items?.length === 0 && <EmptyState icon={Package} title="No plans yet" action={isSuper && <Button icon={Plus} onClick={() => open()}>Create plan</Button>} />}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        {data?.items?.map((p: any) => (
          <div key={p.id} className={cn('vp-card relative flex flex-col p-5', p.isFeatured && 'ring-2 ring-brand-500', !p.isActive && 'opacity-60')}>
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-lg font-bold text-ink-950">{p.name}</h3>
                  {p.isFeatured && <Star size={15} className="fill-amber-400 text-amber-400" />}
                </div>
                <code className="text-xs text-ink-500">{p.slug}</code>
              </div>
              {isSuper && (
                <div className="flex">
                  <IconButton icon={Pencil} label="Edit plan" size="sm" onClick={() => open(p)} />
                  <IconButton
                    icon={Trash2}
                    label="Delete plan"
                    size="sm"
                    disabled={p.tenantCount > 0}
                    onClick={async () => (await confirm({ title: `Delete ${p.name}?`, message: 'This cannot be undone.', tone: 'danger', confirmLabel: 'Delete' })) && del.mutate(p.id)}
                  />
                </div>
              )}
            </div>
            <p className="mt-1 text-sm text-ink-500">{p.description}</p>
            <div className="mt-4">
              <span className="font-display text-3xl font-bold text-ink-950">{formatMoney(p.priceMonthly, p.currency)}</span>
              <span className="text-sm text-ink-500">/mo</span>
              <div className="text-xs text-ink-500">{formatMoney(p.priceYearly, p.currency)} billed yearly</div>
            </div>
            <div className="mt-3 flex flex-wrap gap-1.5">
              <Badge tone="brand">{formatNumber(p.includedCredits)} credits/mo</Badge>
              {p.trialDays > 0 && <Badge tone="blue">{p.trialDays}-day trial</Badge>}
              <Badge tone={p.isActive ? 'green' : 'gray'}>{p.isActive ? 'Active' : 'Inactive'}</Badge>
              {!p.isPublic && <Badge>Hidden</Badge>}
            </div>
            <dl className="mt-4 grid grid-cols-2 gap-x-3 gap-y-1.5 border-t border-ink-100 pt-3 text-xs">
              {LIMITS.map((l) => (
                <div key={l.key} className="contents">
                  <dt className="text-ink-500">{l.label}</dt>
                  <dd className="text-right font-semibold text-ink-800">{lim(p.limits?.[l.key] ?? -1)}</dd>
                </div>
              ))}
            </dl>
            <ul className="mt-4 flex-1 space-y-1.5 text-sm">
              {p.features.map((ft: string) => (
                <li key={ft} className="flex gap-2 text-ink-700"><Check size={15} className="mt-0.5 shrink-0 text-brand-600" />{ft}</li>
              ))}
            </ul>
            <div className="mt-4 rounded-xl bg-ink-50 px-3 py-2 text-xs text-ink-600">{formatNumber(p.tenantCount)} workspace{p.tenantCount === 1 ? '' : 's'} on this plan</div>
          </div>
        ))}
      </div>

      <Modal open={!!editing} onClose={() => setEditing(null)} size="xl" title={editing?.id ? `Edit ${f.name}` : 'New plan'} description="Prices are in the plan currency. Use -1 for unlimited limits." icon={Package}
        footer={<><Button variant="outline" onClick={() => setEditing(null)}>Cancel</Button><Button loading={save.isPending} disabled={!f.name || !/^[a-z0-9-]{2,40}$/.test(f.slug)} onClick={() => save.mutate()}>Save plan</Button></>}>
        <div className="grid gap-4 md:grid-cols-3">
          <Field label="Name" required><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value, slug: editing?.id ? f.slug : e.target.value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') })} /></Field>
          <Field label="Slug" required hint="Lowercase, numbers, dashes"><Input value={f.slug} onChange={(e) => setF({ ...f, slug: e.target.value })} /></Field>
          <Field label="Currency"><Input maxLength={3} value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value })} /></Field>
          <Field label="Description" className="md:col-span-3"><Textarea rows={2} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
          <Field label="Monthly price"><Input type="number" min={0} step="0.01" value={f.priceMonthly} onChange={(e) => setF({ ...f, priceMonthly: e.target.value })} /></Field>
          <Field label="Yearly price"><Input type="number" min={0} step="0.01" value={f.priceYearly} onChange={(e) => setF({ ...f, priceYearly: e.target.value })} /></Field>
          <Field label="Included credits / period"><Input type="number" min={0} value={f.includedCredits} onChange={(e) => setF({ ...f, includedCredits: Number(e.target.value) })} /></Field>
          <Field label="Trial days"><Input type="number" min={0} max={90} value={f.trialDays} onChange={(e) => setF({ ...f, trialDays: Number(e.target.value) })} /></Field>
          <Field label="Sort order"><Input type="number" value={f.sortOrder} onChange={(e) => setF({ ...f, sortOrder: Number(e.target.value) })} /></Field>
          <div />
          <div className="md:col-span-3">
            <div className="mb-2 text-[13px] font-medium text-ink-700">Limits</div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {LIMITS.map((l) => (
                <Field key={l.key} label={<span className="text-xs">{l.label}</span>}>
                  <Input type="number" min={-1} value={f.limits[l.key]} onChange={(e) => setF({ ...f, limits: { ...f.limits, [l.key]: Number(e.target.value) } })} />
                </Field>
              ))}
            </div>
          </div>
          <div className="md:col-span-3">
            <div className="mb-2 text-[13px] font-medium text-ink-700">Features (shown on pricing)</div>
            <div className="flex gap-2">
              <Input value={feature} onChange={(e) => setFeature(e.target.value)} placeholder="e.g. Signed webhooks" onKeyDown={(e) => { if (e.key === 'Enter' && feature.trim()) { e.preventDefault(); setF({ ...f, features: [...f.features, feature.trim()] }); setFeature(''); } }} />
              <Button variant="outline" icon={Plus} onClick={() => { if (feature.trim()) { setF({ ...f, features: [...f.features, feature.trim()] }); setFeature(''); } }}>Add</Button>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {f.features.map((ft, i) => (
                <span key={i} className="inline-flex items-center gap-1 rounded-lg bg-brand-50 px-2 py-1 text-xs text-brand-800">
                  {ft}
                  <button aria-label={`Remove ${ft}`} onClick={() => setF({ ...f, features: f.features.filter((_, j) => j !== i) })}><X size={12} /></button>
                </span>
              ))}
            </div>
          </div>
          <div className="flex flex-wrap gap-6 md:col-span-3">
            <Switch checked={f.isActive} onChange={(v) => setF({ ...f, isActive: v })} label="Active" description="Available for checkout" />
            <Switch checked={f.isPublic} onChange={(v) => setF({ ...f, isPublic: v })} label="Public" description="Shown on pricing page" />
            <Switch checked={f.isFeatured} onChange={(v) => setF({ ...f, isFeatured: v })} label="Featured" description="Highlighted as recommended" />
          </div>
        </div>
      </Modal>
    </div>
  );
}
