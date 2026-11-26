import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { RETRYABLE_OUTCOMES, TIMEZONES, WEEKDAYS } from '@voxpilot/shared';
import { api, errorMessage } from '../../../lib/api';
import { cn, titleCase } from '../../../lib/format';
import { Field, Input, Select, Switch, useConfirm } from '../../../components/ui';

export interface CampaignStats {
  total: number;
  pending: number;
  inProgress: number;
  completed: number;
  failed: number;
  skipped: number;
  calls: number;
  connected: number;
  qualified: number;
  appointments: number;
  minutes: number;
  credits: number;
  avgDuration: number;
  progress: number;
  connectionRate: number;
}

export interface Schedule {
  startAt: string | null;
  endAt: string | null;
  weekdays: number[];
  windowStart: string;
  windowEnd: string;
}
export interface RetryPolicy {
  maxAttempts: number;
  retryDelayMinutes: number;
  backoffMultiplier: number;
  retryOn: string[];
}

export interface Campaign {
  id: string;
  name: string;
  description: string;
  type: string;
  goal: string;
  agentId: string | null;
  agentVersion: number | null;
  agentName?: string | null;
  phoneNumberId: string | null;
  timezone: string;
  status: string;
  schedule: Schedule;
  maxConcurrent: number;
  retry: RetryPolicy;
  maxCallDurationSec: number;
  recordingEnabled: boolean;
  pauseReason: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  stats?: CampaignStats;
}

export interface LimitsState {
  timezone: string;
  startAt: string;
  endAt: string;
  weekdays: number[];
  windowStart: string;
  windowEnd: string;
  maxConcurrent: number;
  maxCallDurationSec: number;
  maxAttempts: number;
  retryDelayMinutes: number;
  backoffMultiplier: number;
  retryOn: string[];
  recordingEnabled: boolean;
  phoneNumberId: string;
}

/** ISO → value for <input type="datetime-local">, in the browser's local time. */
export function toLocalInput(iso: string | null | undefined) {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
export const fromLocalInput = (v: string) => (v ? new Date(v).toISOString() : null);

export function limitsFromCampaign(c: Campaign): LimitsState {
  return {
    timezone: c.timezone,
    startAt: toLocalInput(c.schedule?.startAt),
    endAt: toLocalInput(c.schedule?.endAt),
    weekdays: c.schedule?.weekdays ?? [1, 2, 3, 4, 5],
    windowStart: c.schedule?.windowStart ?? '09:00',
    windowEnd: c.schedule?.windowEnd ?? '18:00',
    maxConcurrent: c.maxConcurrent,
    maxCallDurationSec: c.maxCallDurationSec,
    maxAttempts: c.retry?.maxAttempts ?? 3,
    retryDelayMinutes: c.retry?.retryDelayMinutes ?? 60,
    backoffMultiplier: c.retry?.backoffMultiplier ?? 2,
    retryOn: c.retry?.retryOn ?? ['no_answer', 'busy', 'failed'],
    recordingEnabled: c.recordingEnabled,
    phoneNumberId: c.phoneNumberId ?? '',
  };
}

export function limitsToPayload(l: LimitsState) {
  return {
    timezone: l.timezone,
    schedule: { startAt: fromLocalInput(l.startAt), endAt: fromLocalInput(l.endAt), weekdays: l.weekdays, windowStart: l.windowStart, windowEnd: l.windowEnd },
    maxConcurrent: Number(l.maxConcurrent),
    maxCallDurationSec: Number(l.maxCallDurationSec),
    retry: { maxAttempts: Number(l.maxAttempts), retryDelayMinutes: Number(l.retryDelayMinutes), backoffMultiplier: Number(l.backoffMultiplier), retryOn: l.retryOn },
    recordingEnabled: l.recordingEnabled,
    phoneNumberId: l.phoneNumberId || null,
  };
}

function Chip({ active, onClick, children, disabled }: { active: boolean; onClick: () => void; children: React.ReactNode; disabled?: boolean }) {
  return (
    <button
      type="button"
      disabled={disabled}
      aria-pressed={active}
      onClick={onClick}
      className={cn('rounded-lg px-3 py-1.5 text-sm font-medium ring-1 ring-inset transition disabled:opacity-50', active ? 'bg-brand-600 text-white ring-brand-600' : 'bg-white text-ink-600 ring-ink-200 hover:ring-brand-300')}
    >
      {children}
    </button>
  );
}

/** Shared schedule / concurrency / retry form used by the wizard and campaign settings. */
export function LimitsForm({ value, onChange, numbers, tenantTz, disabled }: { value: LimitsState; onChange: (v: LimitsState) => void; numbers: { id: string; numberE164: string; friendlyName: string | null }[]; tenantTz?: string; disabled?: boolean }) {
  const set = <K extends keyof LimitsState>(k: K, v: LimitsState[K]) => onChange({ ...value, [k]: v });
  const tzs = [...new Set([...(tenantTz ? [tenantTz] : []), value.timezone, ...TIMEZONES].filter(Boolean))];
  return (
    <div className="space-y-6">
      <section>
        <h4 className="mb-3 text-sm font-semibold text-ink-900">Schedule</h4>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Campaign timezone" htmlFor="lim-tz" hint="Calling window and weekdays use this timezone">
            <Select id="lim-tz" disabled={disabled} value={value.timezone} onChange={(e) => set('timezone', e.target.value)}>
              {tzs.map((t) => (
                <option key={t} value={t}>
                  {t}
                  {t === tenantTz ? ' (workspace)' : ''}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Start" htmlFor="lim-start" hint="Leave empty to start on launch">
            <Input id="lim-start" type="datetime-local" disabled={disabled} value={value.startAt} onChange={(e) => set('startAt', e.target.value)} />
          </Field>
          <Field label="End" htmlFor="lim-end" hint="Optional — remaining contacts are skipped">
            <Input id="lim-end" type="datetime-local" disabled={disabled} value={value.endAt} onChange={(e) => set('endAt', e.target.value)} />
          </Field>
        </div>
        <div className="mt-4 grid gap-4 sm:grid-cols-[1fr_auto_auto]">
          <div>
            <div className="mb-1.5 text-[13px] font-medium text-ink-700">Calling days</div>
            <div className="flex flex-wrap gap-1.5">
              {WEEKDAYS.map((d) => (
                <Chip key={d.value} disabled={disabled} active={value.weekdays.includes(d.value)} onClick={() => set('weekdays', value.weekdays.includes(d.value) ? value.weekdays.filter((x) => x !== d.value) : [...value.weekdays, d.value])}>
                  {d.short}
                </Chip>
              ))}
            </div>
          </div>
          <Field label="Window start" htmlFor="lim-ws">
            <Input id="lim-ws" type="time" disabled={disabled} value={value.windowStart} onChange={(e) => set('windowStart', e.target.value)} />
          </Field>
          <Field label="Window end" htmlFor="lim-we">
            <Input id="lim-we" type="time" disabled={disabled} value={value.windowEnd} onChange={(e) => set('windowEnd', e.target.value)} />
          </Field>
        </div>
        <p className="mt-2 text-xs text-ink-500">Contacts are also limited to your workspace’s permitted local calling hours in their own timezone.</p>
      </section>

      <section className="border-t border-ink-100 pt-5">
        <h4 className="mb-3 text-sm font-semibold text-ink-900">Throughput & calls</h4>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Max concurrent calls" htmlFor="lim-conc" hint="Also capped by your plan and number limits">
            <Input id="lim-conc" type="number" min={1} max={100} disabled={disabled} value={value.maxConcurrent} onChange={(e) => set('maxConcurrent', Number(e.target.value))} />
          </Field>
          <Field label="Max call duration (seconds)" htmlFor="lim-dur" hint="Credits are reserved for this length">
            <Input id="lim-dur" type="number" min={30} max={3600} step={30} disabled={disabled} value={value.maxCallDurationSec} onChange={(e) => set('maxCallDurationSec', Number(e.target.value))} />
          </Field>
          <Field label="Caller ID" htmlFor="lim-num">
            <Select id="lim-num" disabled={disabled} value={value.phoneNumberId} onChange={(e) => set('phoneNumberId', e.target.value)}>
              <option value="">Platform default number</option>
              {numbers.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.friendlyName ? `${n.friendlyName} · ` : ''}
                  {n.numberE164}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <div className="mt-4">
          <Switch disabled={disabled} checked={value.recordingEnabled} onChange={(v) => set('recordingEnabled', v)} label="Record calls" description="A recording disclosure is played first. Audio is never stored when recording is off." />
        </div>
      </section>

      <section className="border-t border-ink-100 pt-5">
        <h4 className="mb-3 text-sm font-semibold text-ink-900">Retry policy</h4>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Max attempts per contact" htmlFor="lim-att">
            <Input id="lim-att" type="number" min={1} max={10} disabled={disabled} value={value.maxAttempts} onChange={(e) => set('maxAttempts', Number(e.target.value))} />
          </Field>
          <Field label="First retry delay (minutes)" htmlFor="lim-delay">
            <Input id="lim-delay" type="number" min={1} max={10080} disabled={disabled} value={value.retryDelayMinutes} onChange={(e) => set('retryDelayMinutes', Number(e.target.value))} />
          </Field>
          <Field label="Backoff multiplier" htmlFor="lim-back" hint="2 = delay doubles each retry">
            <Input id="lim-back" type="number" min={1} max={5} step={0.5} disabled={disabled} value={value.backoffMultiplier} onChange={(e) => set('backoffMultiplier', Number(e.target.value))} />
          </Field>
        </div>
        <div className="mt-4">
          <div className="mb-1.5 text-[13px] font-medium text-ink-700">Retry when the outcome is</div>
          <div className="flex flex-wrap gap-1.5">
            {RETRYABLE_OUTCOMES.map((o) => (
              <Chip key={o} disabled={disabled} active={value.retryOn.includes(o)} onClick={() => set('retryOn', value.retryOn.includes(o) ? value.retryOn.filter((x) => x !== o) : [...value.retryOn, o])}>
                {titleCase(o)}
              </Chip>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}

/** Lifecycle mutations shared by the list and detail pages. */
export function useCampaignActions() {
  const qc = useQueryClient();
  const nav = useNavigate();
  const confirm = useConfirm();
  const done = (msg: string) => () => {
    toast.success(msg);
    qc.invalidateQueries({ queryKey: ['campaigns'] });
    qc.invalidateQueries({ queryKey: ['campaign'] });
    qc.invalidateQueries({ queryKey: ['campaign-live'] });
    qc.invalidateQueries({ queryKey: ['tenant-current'] });
  };
  const onError = (e: unknown) => toast.error(errorMessage(e));
  const pause = useMutation({ mutationFn: (id: string) => api.post(`/campaigns/${id}/pause`), onSuccess: done('Campaign paused — no new calls will be placed'), onError });
  const resume = useMutation({ mutationFn: (id: string) => api.post(`/campaigns/${id}/resume`), onSuccess: done('Campaign resumed'), onError });
  const start = useMutation({ mutationFn: (id: string) => api.post<{ status: string }>(`/campaigns/${id}/start`), onSuccess: (r) => done(r.status === 'scheduled' ? 'Campaign scheduled' : 'Campaign launched')(), onError });
  const cancel = useMutation({ mutationFn: (id: string) => api.post(`/campaigns/${id}/cancel`), onSuccess: done('Campaign cancelled'), onError });
  const duplicate = useMutation({
    mutationFn: (id: string) => api.post<Campaign>(`/campaigns/${id}/duplicate`),
    onSuccess: (c) => {
      done('Campaign duplicated as a draft')();
      nav(`/app/campaigns/${c.id}`);
    },
    onError,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`/campaigns/${id}`),
    onSuccess: () => {
      done('Draft deleted')();
      nav('/app/campaigns');
    },
    onError,
  });
  return {
    pause,
    resume,
    duplicate,
    async start(id: string, name: string) {
      if (await confirm({ title: `Launch "${name}"?`, message: 'Calls will start within the calling window and consume credits. Ineligible contacts (no consent, DNC, invalid) are skipped automatically.', confirmLabel: 'Launch campaign' })) start.mutate(id);
    },
    startPending: start.isPending,
    async cancel(id: string, name: string) {
      if (await confirm({ title: `Cancel "${name}"?`, message: 'Pending contacts are cancelled and no new calls are placed. Calls already in progress finish normally. This cannot be undone.', tone: 'danger', confirmLabel: 'Cancel campaign', cancelLabel: 'Keep running' })) cancel.mutate(id);
    },
    cancelPending: cancel.isPending,
    async remove(id: string, name: string) {
      if (await confirm({ title: `Delete draft "${name}"?`, tone: 'danger', confirmLabel: 'Delete draft' })) remove.mutate(id);
    },
  };
}
