import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AlertTriangle, ArrowLeft, ArrowRight, Bot, CalendarClock, CheckCircle2, Coins, Filter, ListChecks, Rocket, Save, Tags, Users, XCircle } from 'lucide-react';
import { CAMPAIGN_GOALS, CAMPAIGN_GOAL_LABELS, LEAD_STAGES, LEAD_STAGE_LABELS, WEEKDAYS } from '@voxpilot/shared';
import { api, errorMessage, type Paged } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import { useTenant } from '../../../lib/hooks';
import { cn, formatDuration, formatNumber, fullName, titleCase } from '../../../lib/format';
import { Badge, Button, Callout, Card, CardHeader, Checkbox, DataTable, Field, Input, PageHeader, PermissionDenied, SearchInput, Select, Spinner, StatRow, Stepper, Textarea, useConfirm } from '../../../components/ui';
import { LimitsForm, limitsToPayload, type LimitsState } from './shared';
import type { ContactRecord } from '../contacts/ContactForm';

interface AgentRow {
  id: string;
  name: string;
  status: string;
  direction: string;
  publishedVersion: number | null;
  hasUnpublishedChanges: boolean;
  description: string;
}
interface Validation {
  ok: boolean;
  errors: string[];
  warnings: string[];
  recipients: number;
  eligible: number;
  ineligible: Record<string, number>;
  estimate: { perCallReserve: number; expectedCredits: number; available: number };
}
type AudienceMode = 'all' | 'tags' | 'stages' | 'pick';

const GOAL_HINT: Record<string, string> = {
  lead_qualification: 'Qualify interest, budget, authority and timeline.',
  appointment_setting: 'Book consultations, demos or site visits.',
  sales: 'Present an offer and capture buying intent.',
  survey: 'Collect ratings and feedback at scale.',
  support: 'Proactive service and follow-up calls.',
  reminder: 'Confirm appointments, renewals and deadlines.',
};

export default function CampaignWizard() {
  const nav = useNavigate();
  const qc = useQueryClient();
  const { can } = useAuth();
  const confirm = useConfirm();
  const { data: tenant } = useTenant();
  const [step, setStep] = useState(0);
  const [basics, setBasics] = useState({ name: '', description: '', goal: 'lead_qualification', type: 'outbound', agentId: '' });
  const [mode, setMode] = useState<AudienceMode>('tags');
  const [tags, setTags] = useState<string[]>([]);
  const [stages, setStages] = useState<string[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [pickQ, setPickQ] = useState('');
  const [pickPage, setPickPage] = useState(1);
  const [limits, setLimits] = useState<LimitsState>({ timezone: 'UTC', startAt: '', endAt: '', weekdays: [1, 2, 3, 4, 5], windowStart: '09:00', windowEnd: '18:00', maxConcurrent: 3, maxCallDurationSec: 300, maxAttempts: 3, retryDelayMinutes: 60, backoffMultiplier: 2, retryOn: ['no_answer', 'busy', 'failed'], recordingEnabled: true, phoneNumberId: '' });
  const [campaignId, setCampaignId] = useState<string | null>(null);
  const [validation, setValidation] = useState<Validation | null>(null);

  useEffect(() => {
    if (tenant?.timezone) setLimits((l) => (l.timezone === 'UTC' ? { ...l, timezone: tenant.timezone, windowStart: tenant.compliance.callingHoursStart > '09:00' ? tenant.compliance.callingHoursStart : '09:00' } : l));
  }, [tenant?.timezone, tenant?.compliance.callingHoursStart]);

  const agents = useQuery({ queryKey: ['agents'], queryFn: () => api.get<{ items: AgentRow[] }>('/agents') });
  const numbers = useQuery({ queryKey: ['phone-numbers'], queryFn: () => api.get<{ items: { id: string; numberE164: string; friendlyName: string | null }[] }>('/phone-numbers') });
  const tagList = useQuery({ queryKey: ['contact-tags'], queryFn: () => api.get<{ items: { tag: string; n: number }[] }>('/contacts/tags') });
  const allCount = useQuery({ queryKey: ['contacts', 'count-all'], queryFn: () => api.get<Paged<ContactRecord>>('/contacts', { pageSize: 1 }) });
  const stageCount = useQuery({
    queryKey: ['contacts', 'count-stage', stages],
    enabled: mode === 'stages' && stages.length > 0,
    queryFn: async () => (await Promise.all(stages.map((s) => api.get<Paged<ContactRecord>>('/contacts', { stage: s, pageSize: 1 })))).reduce((a, r) => a + r.total, 0),
  });
  const pickList = useQuery({
    queryKey: ['contacts', 'pick', pickQ, pickPage],
    enabled: mode === 'pick',
    queryFn: () => api.get<Paged<ContactRecord>>('/contacts', { q: pickQ, page: pickPage, pageSize: 25 }),
    placeholderData: keepPreviousData,
  });

  const outboundAgents = (agents.data?.items ?? []).filter((a) => a.direction !== 'inbound' && a.status !== 'archived');
  const agent = outboundAgents.find((a) => a.id === basics.agentId);
  const audienceCount =
    mode === 'all' ? (allCount.data?.total ?? 0) : mode === 'tags' ? (tagList.data?.items ?? []).filter((t) => tags.includes(t.tag)).reduce((a, t) => a + t.n, 0) : mode === 'stages' ? (stageCount.data ?? 0) : picked.size;
  const audienceReady = mode === 'all' ? audienceCount > 0 : mode === 'tags' ? tags.length > 0 : mode === 'stages' ? stages.length > 0 : picked.size > 0;
  const basicsReady = basics.name.trim().length >= 2 && !!basics.agentId;
  const limitsReady = limits.weekdays.length > 0 && limits.windowStart !== limits.windowEnd && limits.maxConcurrent >= 1;

  const payload = () => ({
    ...basics,
    ...limitsToPayload(limits),
    contactIds: mode === 'pick' ? [...picked] : [],
    contactFilter: mode === 'pick' ? undefined : { all: mode === 'all', tags: mode === 'tags' ? tags : [], leadStages: mode === 'stages' ? stages : [] },
  });

  const validate = async (id: string) => {
    const v = await api.post<Validation>(`/campaigns/${id}/validate`);
    setValidation(v);
  };
  const createOrUpdate = useMutation({
    mutationFn: async () => {
      if (campaignId) {
        const { contactIds: _c, contactFilter: _f, ...rest } = payload();
        await api.patch(`/campaigns/${campaignId}`, rest);
        return campaignId;
      }
      const c = await api.post<{ id: string }>('/campaigns', payload());
      return c.id;
    },
    onSuccess: async (id) => {
      setCampaignId(id);
      qc.invalidateQueries({ queryKey: ['campaigns'] });
      setStep(3);
      try {
        await validate(id);
      } catch (e) {
        toast.error(errorMessage(e));
      }
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const launch = useMutation({
    mutationFn: () => api.post<{ status: string }>(`/campaigns/${campaignId}/start`),
    onSuccess: (r) => {
      toast.success(r.status === 'scheduled' ? 'Campaign scheduled' : 'Campaign launched — calls are starting');
      qc.invalidateQueries({ queryKey: ['campaigns'] });
      nav(`/app/campaigns/${campaignId}`);
    },
    onError: (e) => {
      toast.error(errorMessage(e));
      if (campaignId) void validate(campaignId);
    },
  });

  if (!can('campaigns.manage')) return <PermissionDenied what="creating campaigns" />;

  const steps = ['Basics', 'Audience', 'Schedule & limits', 'Review & launch'];
  const next = () => {
    if (step === 2) createOrUpdate.mutate();
    else setStep((s) => s + 1);
  };
  const canNext = [basicsReady, audienceReady || !!campaignId, limitsReady][step] ?? false;

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader title="New campaign" description="Set up an outbound calling campaign in four steps. Nothing is dialed until you launch." breadcrumbs={[{ label: 'Campaigns', to: '/app/campaigns' }, { label: 'New' }]} />
      <Card className="mb-6">
        <Stepper steps={steps} current={step} />
      </Card>

      {step === 0 && (
        <Card>
          <CardHeader icon={ListChecks} title="Campaign basics" description="Name your campaign, pick its goal and the AI agent that will make the calls." />
          <div className="grid gap-5">
            <Field label="Campaign name" required htmlFor="cw-name">
              <Input id="cw-name" value={basics.name} onChange={(e) => setBasics({ ...basics, name: e.target.value })} placeholder="e.g. Q1 Homeowner Follow-up" autoFocus />
            </Field>
            <Field label="Description" htmlFor="cw-desc" hint="Internal notes for your team">
              <Textarea id="cw-desc" rows={2} value={basics.description} onChange={(e) => setBasics({ ...basics, description: e.target.value })} />
            </Field>
            <div>
              <div className="mb-2 text-[13px] font-medium text-ink-700">Goal</div>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {CAMPAIGN_GOALS.map((g) => (
                  <button
                    key={g}
                    type="button"
                    onClick={() => setBasics({ ...basics, goal: g })}
                    className={cn('rounded-xl border p-3.5 text-left transition', basics.goal === g ? 'border-brand-500 bg-brand-50 ring-2 ring-brand-500/20' : 'border-ink-200 hover:border-brand-300')}
                  >
                    <div className="text-sm font-semibold text-ink-900">{CAMPAIGN_GOAL_LABELS[g]}</div>
                    <div className="mt-0.5 text-xs text-ink-500">{GOAL_HINT[g]}</div>
                  </button>
                ))}
              </div>
            </div>
            <div className="grid gap-5 sm:grid-cols-2">
              <Field label="AI agent" required htmlFor="cw-agent" hint="Campaigns call with the agent’s latest published version">
                {agents.isLoading ? (
                  <Spinner />
                ) : (
                  <Select id="cw-agent" value={basics.agentId} onChange={(e) => setBasics({ ...basics, agentId: e.target.value })}>
                    <option value="">Select an agent…</option>
                    {outboundAgents.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} {a.publishedVersion ? `· v${a.publishedVersion}` : '· not published'}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label="Campaign type" htmlFor="cw-type">
                <Select id="cw-type" value={basics.type} onChange={(e) => setBasics({ ...basics, type: e.target.value })}>
                  <option value="outbound">Outbound calling</option>
                  <option value="callback">Scheduled callbacks</option>
                </Select>
              </Field>
            </div>
            {agent && !agent.publishedVersion && (
              <Callout tone="amber" icon={AlertTriangle} title="This agent has no published version" action={<Link to={`/app/agents/${agent.id}`}><Button size="sm" variant="outline">Open agent</Button></Link>}>
                You can save the campaign as a draft, but it cannot launch until the agent is published.
              </Callout>
            )}
            {agent?.publishedVersion && agent.hasUnpublishedChanges && (
              <Callout tone="blue" icon={Bot}>
                {agent.name} has unpublished edits. The campaign will use published version v{agent.publishedVersion}.
              </Callout>
            )}
            {!agents.isLoading && outboundAgents.length === 0 && (
              <Callout tone="amber" title="No outbound agents yet" action={<Link to="/app/agents/new"><Button size="sm">Create agent</Button></Link>}>
                Create and publish an AI agent first.
              </Callout>
            )}
          </div>
        </Card>
      )}

      {step === 1 && (
        <Card>
          <CardHeader icon={Users} title="Who should we call?" description="Ineligible contacts (no consent, do-not-call, archived) are skipped automatically at launch and again before each dial." />
          {campaignId && (
            <Callout tone="blue" title="Audience saved">
              Recipients were added when the draft was created. Add more later from the campaign’s Recipients tab.
            </Callout>
          )}
          <div className={cn('grid gap-2 sm:grid-cols-4', campaignId && 'pointer-events-none mt-4 opacity-50')}>
            {(
              [
                { id: 'tags', label: 'By tags', icon: Tags },
                { id: 'stages', label: 'By lead stage', icon: Filter },
                { id: 'pick', label: 'Pick contacts', icon: ListChecks },
                { id: 'all', label: 'All contacts', icon: Users },
              ] as const
            ).map((m) => (
              <button key={m.id} type="button" onClick={() => setMode(m.id)} className={cn('flex items-center gap-2.5 rounded-xl border p-3 text-sm font-medium transition', mode === m.id ? 'border-brand-500 bg-brand-50 text-brand-800 ring-2 ring-brand-500/20' : 'border-ink-200 text-ink-700 hover:border-brand-300')}>
                <m.icon size={17} /> {m.label}
              </button>
            ))}
          </div>
          <div className={cn('mt-5', campaignId && 'pointer-events-none opacity-50')}>
            {mode === 'tags' && (
              <div className="flex flex-wrap gap-2">
                {(tagList.data?.items ?? []).map((t) => (
                  <button
                    key={t.tag}
                    type="button"
                    onClick={() => setTags((s) => (s.includes(t.tag) ? s.filter((x) => x !== t.tag) : [...s, t.tag]))}
                    className={cn('rounded-full px-3 py-1.5 text-sm font-medium ring-1 ring-inset transition', tags.includes(t.tag) ? 'bg-brand-600 text-white ring-brand-600' : 'bg-white text-ink-700 ring-ink-200 hover:ring-brand-300')}
                  >
                    {t.tag} <span className="opacity-70">{t.n}</span>
                  </button>
                ))}
                {!tagList.isLoading && !tagList.data?.items.length && <p className="text-sm text-ink-500">No tags yet — choose another audience option.</p>}
              </div>
            )}
            {mode === 'stages' && (
              <div className="flex flex-wrap gap-2">
                {LEAD_STAGES.map((s) => (
                  <button key={s} type="button" onClick={() => setStages((x) => (x.includes(s) ? x.filter((y) => y !== s) : [...x, s]))} className={cn('rounded-full px-3 py-1.5 text-sm font-medium ring-1 ring-inset transition', stages.includes(s) ? 'bg-brand-600 text-white ring-brand-600' : 'bg-white text-ink-700 ring-ink-200 hover:ring-brand-300')}>
                    {LEAD_STAGE_LABELS[s]}
                  </button>
                ))}
              </div>
            )}
            {mode === 'pick' && (
              <div className="rounded-xl border border-ink-200">
                <div className="flex items-center gap-3 border-b border-ink-100 p-3">
                  <SearchInput className="flex-1" value={pickQ} onChange={(v) => (setPickQ(v), setPickPage(1))} placeholder="Search contacts" />
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setPicked((s) => new Set([...s, ...(pickList.data?.items ?? []).filter((c) => c.consentStatus === 'granted').map((c) => c.id)]))}
                  >
                    Select page
                  </Button>
                  {picked.size > 0 && (
                    <Button size="sm" variant="ghost" onClick={() => setPicked(new Set())}>
                      Clear
                    </Button>
                  )}
                </div>
                <div className="vp-scroll max-h-96 overflow-y-auto">
                  <DataTable
                    dense
                    loading={pickList.isLoading}
                    rows={pickList.data?.items}
                    rowKey={(r) => r.id}
                    onRowClick={(r) => setPicked((s) => { const n = new Set(s); if (n.has(r.id)) n.delete(r.id); else n.add(r.id); return n; })}
                    columns={[
                      { key: 's', header: '', className: 'w-10', cell: (r) => <Checkbox checked={picked.has(r.id)} onChange={() => undefined} /> },
                      { key: 'n', header: 'Name', cell: (r) => <span className="font-medium text-ink-900">{fullName(r)}</span> },
                      { key: 'p', header: 'Phone', cell: (r) => <span className="font-mono text-xs">{r.phoneE164}</span> },
                      { key: 't', header: 'Tags', cell: (r) => <span className="text-xs text-ink-500">{r.tags.join(', ') || '—'}</span> },
                      { key: 'c', header: 'Consent', cell: (r) => <Badge tone={r.consentStatus === 'granted' ? 'green' : r.consentStatus === 'unknown' ? 'amber' : 'red'}>{titleCase(r.consentStatus)}</Badge> },
                    ]}
                  />
                </div>
                {pickList.data && pickList.data.pageCount > 1 && (
                  <div className="flex items-center justify-between border-t border-ink-100 px-3 py-2 text-xs text-ink-500">
                    <span>Page {pickList.data.page} of {pickList.data.pageCount}</span>
                    <div className="flex gap-1">
                      <Button size="xs" variant="outline" disabled={pickPage <= 1} onClick={() => setPickPage((p) => p - 1)}>Prev</Button>
                      <Button size="xs" variant="outline" disabled={pickPage >= pickList.data.pageCount} onClick={() => setPickPage((p) => p + 1)}>Next</Button>
                    </div>
                  </div>
                )}
              </div>
            )}
            {mode === 'all' && <p className="text-sm text-ink-600">Every active contact in this workspace will be added as a recipient.</p>}
          </div>
          <div className="mt-6 flex items-center gap-3 rounded-xl bg-gradient-to-r from-brand-50 to-accent-400/10 px-4 py-3">
            <Users size={18} className="text-brand-600" />
            <div className="text-sm text-ink-700">
              <span className="font-display text-lg font-bold text-ink-950">{formatNumber(audienceCount)}</span> {mode === 'tags' && tags.length > 1 ? 'contacts at most (contacts with several tags are counted once)' : 'contacts selected'}
            </div>
          </div>
        </Card>
      )}

      {step === 2 && (
        <Card>
          <CardHeader icon={CalendarClock} title="Schedule, limits & retries" description="Control when calls happen, how many run at once and how failed attempts are retried." />
          <LimitsForm value={limits} onChange={setLimits} numbers={numbers.data?.items ?? []} tenantTz={tenant?.timezone} />
        </Card>
      )}

      {step === 3 && (
        <div className="grid gap-5 lg:grid-cols-5">
          <Card className="lg:col-span-2">
            <CardHeader title="Summary" />
            <StatRow label="Name" value={basics.name} />
            <StatRow label="Goal" value={CAMPAIGN_GOAL_LABELS[basics.goal as keyof typeof CAMPAIGN_GOAL_LABELS]} />
            <StatRow label="Agent" value={agent ? `${agent.name}${agent.publishedVersion ? ` · v${agent.publishedVersion}` : ''}` : '—'} />
            <StatRow label="Timezone" value={limits.timezone} />
            <StatRow label="Calling window" value={`${limits.windowStart}–${limits.windowEnd}`} />
            <StatRow label="Days" value={WEEKDAYS.filter((d) => limits.weekdays.includes(d.value)).map((d) => d.short).join(', ')} />
            <StatRow label="Start" value={limits.startAt ? new Date(limits.startAt).toLocaleString() : 'On launch'} />
            <StatRow label="Concurrency" value={`${limits.maxConcurrent} calls`} />
            <StatRow label="Max duration" value={formatDuration(limits.maxCallDurationSec)} />
            <StatRow label="Retries" value={`${limits.maxAttempts} attempts · ${limits.retryDelayMinutes} min × ${limits.backoffMultiplier}`} />
            <StatRow label="Recording" value={limits.recordingEnabled ? 'On (with disclosure)' : 'Off'} />
          </Card>
          <Card className="lg:col-span-3">
            <CardHeader icon={CheckCircle2} title="Pre-launch checks" description="Compliance gates, recipient eligibility and credit estimate." actions={campaignId && <Button size="sm" variant="outline" onClick={() => void validate(campaignId).catch((e) => toast.error(errorMessage(e)))}>Re-check</Button>} />
            {!validation ? (
              <div className="flex justify-center py-10">
                <Spinner />
              </div>
            ) : (
              <div className="space-y-4">
                <div className="grid grid-cols-3 gap-3">
                  <div className="rounded-xl bg-ink-50 p-3">
                    <div className="text-xs text-ink-500">Recipients</div>
                    <div className="font-display text-xl font-bold">{formatNumber(validation.recipients)}</div>
                  </div>
                  <div className="rounded-xl bg-emerald-50 p-3">
                    <div className="text-xs text-emerald-700">Eligible</div>
                    <div className="font-display text-xl font-bold text-emerald-800">{formatNumber(validation.eligible)}</div>
                  </div>
                  <div className="rounded-xl bg-brand-50 p-3">
                    <div className="flex items-center gap-1 text-xs text-brand-700">
                      <Coins size={12} /> Est. credits
                    </div>
                    <div className="font-display text-xl font-bold text-brand-800">~{formatNumber(validation.estimate.expectedCredits)}</div>
                    <div className="text-[11px] text-brand-600">{formatNumber(validation.estimate.available)} available</div>
                  </div>
                </div>
                {validation.errors.map((e) => (
                  <Callout key={e} tone="red" icon={XCircle}>
                    {e}
                  </Callout>
                ))}
                {validation.warnings.map((w) => (
                  <Callout key={w} tone="amber" icon={AlertTriangle}>
                    {w}
                  </Callout>
                ))}
                {validation.ok && (
                  <Callout tone="green" icon={CheckCircle2} title="Ready to launch">
                    All compliance gates passed. Calls reserve {validation.estimate.perCallReserve} credits each and settle to actual usage.
                  </Callout>
                )}
                {Object.keys(validation.ineligible).length > 0 && (
                  <div>
                    <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-500">Will be skipped</div>
                    {Object.entries(validation.ineligible).map(([reason, n]) => (
                      <StatRow key={reason} label={reason} value={formatNumber(n)} className="py-1.5" />
                    ))}
                  </div>
                )}
                {validation.errors.some((e) => e.toLowerCase().includes('compliance') || e.toLowerCase().includes('countr') || e.toLowerCase().includes('do-not-call')) && (
                  <Link to="/app/settings?tab=compliance" className="inline-block text-sm font-medium text-brand-700 hover:underline">
                    Open compliance settings →
                  </Link>
                )}
              </div>
            )}
          </Card>
        </div>
      )}

      <div className="mt-6 flex items-center justify-between">
        <Button variant="outline" icon={ArrowLeft} disabled={step === 0} onClick={() => setStep((s) => s - 1)}>
          Back
        </Button>
        {step < 3 ? (
          <Button iconRight={ArrowRight} disabled={!canNext} loading={createOrUpdate.isPending} onClick={next}>
            {step === 2 ? (campaignId ? 'Save & re-check' : 'Create draft & check') : 'Continue'}
          </Button>
        ) : (
          <div className="flex gap-2">
            <Button
              variant="outline"
              icon={Save}
              onClick={() => {
                toast.success('Draft saved');
                nav(`/app/campaigns/${campaignId}`);
              }}
            >
              Save draft
            </Button>
            <Button
              icon={Rocket}
              disabled={!validation?.ok}
              loading={launch.isPending}
              onClick={async () => {
                if (await confirm({ title: `Launch "${basics.name}"?`, message: `Up to ${formatNumber(validation?.eligible ?? 0)} contacts will be called within the calling window. Calls consume credits.`, confirmLabel: limits.startAt ? 'Schedule campaign' : 'Launch now' }))
                  launch.mutate();
              }}
            >
              {limits.startAt ? 'Schedule' : 'Launch now'}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
