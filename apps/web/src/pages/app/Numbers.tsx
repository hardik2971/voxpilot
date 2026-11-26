import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AudioLines, Bot, Clock, Globe2, Info, MessageSquare, Network, Phone, PhoneIncoming, Plus, Search, Settings2, ShieldAlert, ShoppingCart, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { TIMEZONES, WEEKDAYS } from '@voxpilot/shared';
import { api, ApiError, errorMessage } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useTenant } from '../../lib/hooks';
import { cn, fmtDate } from '../../lib/format';
import { Badge, Button, Callout, Card, Drawer, EmptyState, ErrorState, Field, IconButton, Input, Modal, PageHeader, PermissionDenied, Select, Skeleton, StatusBadge, Switch, Tabs, Textarea, useConfirm } from '../../components/ui';
import { SipTrunkManager, type SharedTrunk, type SipTrunk } from './numbers-sip';
import { EnginesPanel } from './numbers-engines';

interface BusinessHours {
  enabled: boolean;
  start: string;
  end: string;
  weekdays: number[];
  timezone: string;
}
interface PhoneNumber {
  id: string;
  provider: string;
  numberE164: string;
  friendlyName: string | null;
  country: string;
  capabilities: { voice: boolean; sms: boolean };
  status: string;
  inboundAgentId: string | null;
  inboundAgentName: string | null;
  businessHours: BusinessHours | null;
  afterHoursMessage: string | null;
  assignedAt: string | null;
  sipTrunkId: string | null;
  sipTrunkName: string | null;
}
interface NumbersData {
  items: PhoneNumber[];
  provider: string | null;
  simulated: boolean;
  monthlyCredits: number;
}
interface Available {
  numberE164: string;
  friendlyName: string;
  locality?: string;
  region?: string;
  country: string;
  capabilities: { voice: boolean; sms: boolean };
}

const COUNTRIES = [
  { value: 'US', label: '🇺🇸 United States' },
  { value: 'CA', label: '🇨🇦 Canada' },
  { value: 'GB', label: '🇬🇧 United Kingdom' },
  { value: 'AU', label: '🇦🇺 Australia' },
  { value: 'IN', label: '🇮🇳 India' },
];

function formatE164(n: string) {
  const m = n.match(/^\+1(\d{3})(\d{3})(\d{4})$/);
  if (m) return `+1 (${m[1]}) ${m[2]}-${m[3]}`;
  const g = n.match(/^\+(\d{1,3})(\d{2,4})(\d{3,4})(\d{3,4})$/);
  return g ? `+${g[1]} ${g[2]} ${g[3]} ${g[4]}` : n;
}

function hoursSummary(h: BusinessHours | null) {
  if (!h?.enabled) return 'Answers 24/7';
  const days = WEEKDAYS.filter((d) => h.weekdays.includes(d.value)).map((d) => d.short);
  const dayText = days.length === 7 ? 'Every day' : days.length === 5 && !h.weekdays.includes(0) && !h.weekdays.includes(6) ? 'Mon–Fri' : days.join(', ');
  return `${dayText} · ${h.start}–${h.end}`;
}

function BuyModal({ open, onClose, monthlyCredits }: { open: boolean; onClose: () => void; monthlyCredits: number }) {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const [country, setCountry] = useState('US');
  const [areaCode, setAreaCode] = useState('');
  const [contains, setContains] = useState('');
  const [search, setSearch] = useState<{ country: string; areaCode: string; contains: string } | null>({ country: 'US', areaCode: '', contains: '' });
  const [kycError, setKycError] = useState<string | null>(null);
  const results = useQuery({
    queryKey: ['numbers-available', search],
    queryFn: () => api.get<{ items: Available[]; simulated: boolean; provider: string }>('/phone-numbers/available', search!),
    enabled: open && !!search,
  });
  const buy = useMutation({
    mutationFn: (n: Available) => api.post('/phone-numbers', { numberE164: n.numberE164, country: n.country, friendlyName: n.locality ? `${n.locality} line` : undefined }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['phone-numbers'] });
      qc.invalidateQueries({ queryKey: ['tenant-current'] });
      toast.success('Number purchased and assigned to your workspace');
      onClose();
    },
    onError: (e) => {
      // Some countries require an approved business verification before a number can be bought.
      if (e instanceof ApiError && e.code === 'kyc_required') setKycError(e.message);
      else toast.error(errorMessage(e));
    },
  });
  return (
    <Modal open={open} onClose={onClose} size="lg" icon={ShoppingCart} title="Buy a phone number" description="Search available local numbers with voice capability.">
      <form
        className="grid gap-3 sm:grid-cols-[1.3fr_1fr_1fr_auto] sm:items-end"
        onSubmit={(e) => {
          e.preventDefault();
          setSearch({ country, areaCode: areaCode.trim(), contains: contains.trim() });
        }}
      >
        <Field label="Country">
          <Select value={country} onChange={(e) => setCountry(e.target.value)} options={COUNTRIES} />
        </Field>
        <Field label="Area code">
          <Input value={areaCode} onChange={(e) => setAreaCode(e.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="415" inputMode="numeric" />
        </Field>
        <Field label="Contains">
          <Input value={contains} onChange={(e) => setContains(e.target.value.replace(/\D/g, '').slice(0, 10))} placeholder="555" inputMode="numeric" />
        </Field>
        <Button type="submit" icon={Search} variant="secondary">
          Search
        </Button>
      </form>
      {kycError && (
        <div className="mt-4">
          <Callout tone="amber" icon={ShieldAlert} title="Business verification required" action={<Link to="/app/verification" className="text-sm font-semibold text-brand-700 hover:underline">Go to verification</Link>}>
            {kycError} Complete your business verification, then come back to buy this number.
          </Callout>
        </div>
      )}
      <div className="mt-5">
        {results.isLoading ? (
          <div className="space-y-2">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-14" />
            ))}
          </div>
        ) : results.error ? (
          <ErrorState error={results.error} onRetry={() => results.refetch()} />
        ) : !results.data?.items.length ? (
          <EmptyState icon={Phone} title="No numbers match" description="Try a different area code or remove the 'contains' filter." />
        ) : (
          <>
            {results.data.simulated && (
              <Callout tone="amber" icon={Info}>
                Simulator mode: these are test numbers. Connect Twilio (Super Admin → Providers) to buy real numbers.
              </Callout>
            )}
            <ul className="vp-scroll mt-3 max-h-80 divide-y divide-ink-100 overflow-y-auto rounded-xl border border-ink-200">
              {results.data.items.map((n) => (
                <li key={n.numberE164} className="flex items-center gap-3 px-4 py-3">
                  <span className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-brand-50 text-brand-700">
                    <Phone size={16} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="font-mono text-sm font-semibold text-ink-900">{formatE164(n.numberE164)}</div>
                    <div className="text-xs text-ink-500">{[n.locality, n.region, n.country].filter(Boolean).join(', ')}</div>
                  </div>
                  <div className="hidden gap-1 sm:flex">
                    {n.capabilities.voice && <Badge tone="brand">Voice</Badge>}
                    {n.capabilities.sms && <Badge tone="gray">SMS</Badge>}
                  </div>
                  <Button
                    size="sm"
                    loading={buy.isPending && buy.variables?.numberE164 === n.numberE164}
                    onClick={async () => {
                      if (await confirm({ title: `Buy ${formatE164(n.numberE164)}?`, message: `This number costs ${monthlyCredits} credits per month. The first month is charged now.`, confirmLabel: `Buy for ${monthlyCredits} credits/mo` })) buy.mutate(n);
                    }}
                  >
                    Buy
                  </Button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
      <p className="mt-4 flex items-start gap-2 text-xs text-ink-500">
        <Globe2 size={14} className="mt-0.5 shrink-0" />
        Number availability and permitted uses vary by country. Some countries require address or business verification before a number can be used for outbound calls.
      </p>
    </Modal>
  );
}

function ConfigureDrawer({ number, onClose, timezone }: { number: PhoneNumber; onClose: () => void; timezone: string }) {
  const qc = useQueryClient();
  const agents = useQuery({ queryKey: ['agents', 'number-routing-options'], queryFn: () => api.get<{ items: { id: string; name: string; direction: string; status: string }[] }>('/agents') });
  const [friendlyName, setName] = useState(number.friendlyName ?? '');
  const [agentId, setAgentId] = useState(number.inboundAgentId ?? '');
  const [hours, setHours] = useState<BusinessHours>(number.businessHours ?? { enabled: false, start: '09:00', end: '17:00', weekdays: [1, 2, 3, 4, 5], timezone });
  const [afterHours, setAfterHours] = useState(number.afterHoursMessage ?? '');
  const [trunkId, setTrunkId] = useState(number.sipTrunkId ?? '');
  const trunks = useQuery({ queryKey: ['sip-trunks', '/sip-trunks'], queryFn: () => api.get<{ items: SipTrunk[]; platform: SharedTrunk[] }>('/sip-trunks') });
  const trunkOptions = [...(trunks.data?.items ?? []).filter((t) => t.kind !== 'openai_sip' && (t.status !== 'disabled' || t.id === trunkId)), ...(trunks.data?.platform ?? []).filter((t) => t.kind !== 'openai_sip')];
  const inboundAgents = (agents.data?.items ?? []).filter((a) => a.direction !== 'outbound' && a.status !== 'archived');
  const save = useMutation({
    mutationFn: () => api.patch(`/phone-numbers/${number.id}`, { friendlyName, inboundAgentId: agentId || null, businessHours: hours, afterHoursMessage: afterHours, sipTrunkId: trunkId || null }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['phone-numbers'] });
      toast.success('Number settings saved');
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const timezones = TIMEZONES.includes(hours.timezone) ? TIMEZONES : [hours.timezone, ...TIMEZONES];
  return (
    <Drawer
      open
      onClose={onClose}
      title={formatE164(number.numberE164)}
      description="Inbound routing, business hours and after-hours behavior"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} onClick={() => save.mutate()}>
            Save settings
          </Button>
        </>
      }
    >
      <div className="space-y-6">
        <Field label="Friendly name">
          <Input value={friendlyName} onChange={(e) => setName(e.target.value)} placeholder="Main line" />
        </Field>
        <Field label="Inbound AI agent" hint={inboundAgents.length ? 'Callers to this number are answered by this agent’s published version.' : 'Create an agent with direction “Inbound” or “Both” to answer calls.'}>
          <Select value={agentId} onChange={(e) => setAgentId(e.target.value)}>
            <option value="">No agent — play after-hours message</option>
            {inboundAgents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
                {a.status !== 'published' ? ' (draft)' : ''}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="SIP trunk" hint={trunkOptions.length ? 'Outbound calls from this number are placed over the trunk; transfers use it too.' : 'Add a SIP trunk in the SIP trunks tab to route this number over your own carrier.'}>
          <Select value={trunkId} onChange={(e) => setTrunkId(e.target.value)} disabled={!trunkOptions.length && !trunkId}>
            <option value="">None — standard carrier routing</option>
            {trunkOptions.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
                {'scope' in t && t.scope === 'platform' ? ' (platform)' : ''}
              </option>
            ))}
          </Select>
        </Field>
        <section className="rounded-2xl border border-ink-200 p-4">
          <Switch checked={hours.enabled} onChange={(v) => setHours({ ...hours, enabled: v })} label="Business hours" description="Outside these hours callers hear the after-hours message instead of the agent." />
          {hours.enabled && (
            <div className="mt-4 space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <Field label="Opens">
                  <Input type="time" value={hours.start} onChange={(e) => setHours({ ...hours, start: e.target.value })} />
                </Field>
                <Field label="Closes">
                  <Input type="time" value={hours.end} onChange={(e) => setHours({ ...hours, end: e.target.value })} />
                </Field>
              </div>
              <div>
                <div className="mb-1.5 text-[13px] font-medium text-ink-700">Days</div>
                <div className="flex flex-wrap gap-1.5">
                  {WEEKDAYS.map((d) => {
                    const on = hours.weekdays.includes(d.value);
                    return (
                      <button
                        key={d.value}
                        type="button"
                        aria-pressed={on}
                        onClick={() => setHours({ ...hours, weekdays: on ? hours.weekdays.filter((x) => x !== d.value) : [...hours.weekdays, d.value] })}
                        className={cn('h-9 w-12 rounded-lg text-sm font-medium transition', on ? 'bg-brand-600 text-white' : 'bg-ink-100 text-ink-600 hover:bg-ink-200')}
                      >
                        {d.short}
                      </button>
                    );
                  })}
                </div>
              </div>
              <Field label="Timezone">
                <Select value={hours.timezone} onChange={(e) => setHours({ ...hours, timezone: e.target.value })}>
                  {timezones.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
          )}
        </section>
        <Field label="After-hours / fallback message" hint="Played when closed or when no agent is assigned.">
          <Textarea rows={3} value={afterHours} onChange={(e) => setAfterHours(e.target.value)} placeholder="Thanks for calling. We're currently closed — please call back between 9am and 5pm." />
        </Field>
      </div>
    </Drawer>
  );
}

export default function NumbersPage() {
  const { can } = useAuth();
  const canManage = can('numbers.manage');
  const qc = useQueryClient();
  const confirm = useConfirm();
  const tenant = useTenant();
  const [buying, setBuying] = useState(false);
  const [editing, setEditing] = useState<PhoneNumber | null>(null);
  const q = useQuery({ queryKey: ['phone-numbers'], queryFn: () => api.get<NumbersData>('/phone-numbers'), enabled: can('numbers.view') });
  const [params, setParams] = useSearchParams();
  const tab = ['numbers', 'sip', 'engines'].includes(params.get('tab') ?? '') ? params.get('tab')! : 'numbers';
  const setTab = (t: string) => setParams(t === 'numbers' ? {} : { tab: t }, { replace: true });

  if (!can('numbers.view')) return <PermissionDenied what="phone numbers" />;

  const tabs = (
    <Tabs
      className="mb-6"
      value={tab}
      onChange={setTab}
      tabs={[
        { id: 'numbers', label: 'Numbers', icon: Phone, count: q.data?.items.length },
        { id: 'sip', label: 'SIP trunks', icon: Network },
        { id: 'engines', label: 'Voice engines', icon: AudioLines },
      ]}
    />
  );
  if (tab !== 'numbers') {
    return (
      <div>
        <PageHeader title="Phone Numbers" description="Caller IDs, SIP trunks and the voice engines available to your agents." />
        {tabs}
        {tab === 'sip' ? <SipTrunkManager basePath="/sip-trunks" canManage={canManage} /> : <EnginesPanel />}
      </div>
    );
  }

  const release = async (n: PhoneNumber) => {
    if (!(await confirm({ title: `Release ${formatE164(n.numberE164)}?`, message: 'The number returns to the provider and may be reassigned to someone else. Inbound calls stop immediately and this cannot be undone.', confirmLabel: 'Release number', tone: 'danger' }))) return;
    try {
      await api.delete(`/phone-numbers/${n.id}`);
      qc.invalidateQueries({ queryKey: ['phone-numbers'] });
      toast.success('Number released');
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const usage = tenant.data?.usage?.phoneNumbers;
  const items = q.data?.items ?? [];

  return (
    <div>
      <PageHeader
        title="Phone Numbers"
        description="Caller IDs for outbound campaigns and inbound lines answered by your AI agents."
        badge={q.data && (q.data.simulated ? <Badge tone="amber" dot>Simulator</Badge> : <Badge tone="green" dot>{q.data.provider === 'twilio' ? 'Twilio' : q.data.provider}</Badge>)}
        actions={canManage && <Button icon={Plus} onClick={() => setBuying(true)}>Buy number</Button>}
      />
      {tabs}
      {q.data?.simulated && (
        <div className="mb-6">
          <Callout tone="amber" icon={Info} title="Call simulator active">
            No telephony provider is connected, so numbers and calls are simulated end-to-end. Your platform administrator can connect Twilio to place real calls.
          </Callout>
        </div>
      )}
      <div className="mb-6 grid gap-4 sm:grid-cols-3">
        <Card className="flex items-center gap-4">
          <span className="inline-flex h-11 w-11 items-center justify-center rounded-xl bg-brand-50 text-brand-700"><Phone size={20} /></span>
          <div>
            <div className="font-display text-2xl font-bold text-ink-950">{items.length}{usage && usage.limit >= 0 ? <span className="text-base font-medium text-ink-400"> / {usage.limit}</span> : null}</div>
            <div className="text-sm text-ink-500">Numbers on your plan</div>
          </div>
        </Card>
        <Card className="flex items-center gap-4">
          <span className="inline-flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700"><PhoneIncoming size={20} /></span>
          <div>
            <div className="font-display text-2xl font-bold text-ink-950">{items.filter((n) => n.inboundAgentId).length}</div>
            <div className="text-sm text-ink-500">Answered by AI agents</div>
          </div>
        </Card>
        <Card className="flex items-center gap-4">
          <span className="inline-flex h-11 w-11 items-center justify-center rounded-xl bg-amber-50 text-amber-700"><Clock size={20} /></span>
          <div>
            <div className="font-display text-2xl font-bold text-ink-950">{(q.data?.monthlyCredits ?? 0) * items.length}</div>
            <div className="text-sm text-ink-500">Credits / month in rentals</div>
          </div>
        </Card>
      </div>
      {q.isLoading ? (
        <div className="grid gap-4 md:grid-cols-2">
          {[0, 1].map((i) => (
            <Skeleton key={i} className="h-48" />
          ))}
        </div>
      ) : q.error ? (
        <Card>
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        </Card>
      ) : !items.length ? (
        <Card>
          <EmptyState icon={Phone} title="No phone numbers yet" description="Buy a local number to use as your outbound caller ID or to let an AI agent answer inbound calls." action={canManage && <Button icon={Plus} onClick={() => setBuying(true)}>Buy your first number</Button>} />
        </Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {items.map((n) => (
            <Card key={n.id} className="flex flex-col">
              <div className="flex items-start gap-3">
                <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-brand-500 to-accent-500 text-white shadow-sm">
                  <Phone size={19} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="font-mono text-lg font-semibold tracking-tight text-ink-950">{formatE164(n.numberE164)}</div>
                  <div className="truncate text-sm text-ink-500">{n.friendlyName || 'Unnamed number'}</div>
                </div>
                <StatusBadge status={n.status === 'assigned' ? 'active' : n.status} />
              </div>
              <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
                <div className="rounded-xl bg-ink-50 p-3">
                  <dt className="flex items-center gap-1.5 text-xs text-ink-500"><Bot size={13} /> Inbound agent</dt>
                  <dd className="mt-0.5 truncate font-medium text-ink-900">{n.inboundAgentName ?? <span className="text-ink-400">Not assigned</span>}</dd>
                </div>
                <div className="rounded-xl bg-ink-50 p-3">
                  <dt className="flex items-center gap-1.5 text-xs text-ink-500"><Clock size={13} /> Hours</dt>
                  <dd className="mt-0.5 truncate font-medium text-ink-900">{hoursSummary(n.businessHours)}</dd>
                </div>
              </dl>
              <div className="mt-3 flex flex-wrap items-center gap-1.5 text-xs">
                <Badge tone="gray">{n.country}</Badge>
                {n.capabilities.voice && <Badge tone="brand" icon={Phone}>Voice</Badge>}
                {n.capabilities.sms && <Badge tone="gray" icon={MessageSquare}>SMS</Badge>}
                <Badge tone="gray">{n.provider}</Badge>
                {n.sipTrunkName && <Badge tone="cyan" icon={Network}>SIP · {n.sipTrunkName}</Badge>}
                <span className="ml-auto text-ink-500">{q.data?.monthlyCredits} credits/mo · since {fmtDate(n.assignedAt)}</span>
              </div>
              {canManage && (
                <div className="mt-4 flex items-center justify-end gap-2 border-t border-ink-100 pt-3">
                  <IconButton icon={Trash2} label="Release number" size="sm" className="hover:!text-red-600" onClick={() => release(n)} />
                  <Button size="sm" variant="outline" icon={Settings2} onClick={() => setEditing(n)}>
                    Configure
                  </Button>
                </div>
              )}
            </Card>
          ))}
        </div>
      )}
      <p className="mt-6 flex items-start gap-2 text-xs text-ink-500">
        <Globe2 size={14} className="mt-0.5 shrink-0" />
        Number availability and permitted uses vary by country. Caller ID registration, local calling rules and recording consent requirements apply to every number.
      </p>
      {buying && <BuyModal open onClose={() => setBuying(false)} monthlyCredits={q.data?.monthlyCredits ?? 50} />}
      {editing && <ConfigureDrawer number={editing} onClose={() => setEditing(null)} timezone={tenant.data?.timezone ?? 'UTC'} />}
    </div>
  );
}
