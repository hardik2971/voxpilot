import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Info, Network, Pencil, Plus, Server, ShieldCheck, Trash2, Waypoints, XCircle, Zap } from 'lucide-react';
import { toast } from 'sonner';
import { SIP_TRUNK_KIND_LABELS, SIP_TRUNK_KINDS, type SipTrunkKind } from '@voxpilot/shared';
import { api, errorMessage } from '../../lib/api';
import { cn, fmtRelative } from '../../lib/format';
import { Badge, Button, Callout, Card, Checkbox, EmptyState, ErrorState, Field, IconButton, Input, Modal, Segmented, Select, Skeleton, Switch, Textarea, useConfirm } from '../../components/ui';

export interface TrunkTestStep {
  step: string;
  ok: boolean;
  detail: string;
  ms: number;
}
export interface TrunkTestResult {
  ok: boolean;
  message: string;
  addresses: string[];
  steps: TrunkTestStep[];
  testedAt: string;
}
export interface SipTrunk {
  id: string;
  tenantId: string | null;
  scope: 'tenant' | 'platform';
  name: string;
  kind: SipTrunkKind;
  host: string;
  port: number;
  transport: 'udp' | 'tcp' | 'tls';
  username: string | null;
  hasPassword: boolean;
  callerId: string | null;
  settings: Record<string, any>;
  status: 'active' | 'disabled' | 'error';
  lastTestAt: string | null;
  lastTestResult: TrunkTestResult | null;
  linkedNumbers?: number;
}
export interface SharedTrunk {
  id: string;
  name: string;
  kind: SipTrunkKind;
  transport: string;
  status: string;
  scope: 'platform';
}
interface TrunkList {
  items: SipTrunk[];
  platform: SharedTrunk[];
  openaiProjectId: string | null;
}

const KIND_OPTIONS = SIP_TRUNK_KINDS.map((k) => ({ value: k, label: SIP_TRUNK_KIND_LABELS[k] }));

export function TrunkStatusBadge({ status }: { status: string }) {
  if (status === 'active') return <Badge tone="green" dot>Active</Badge>;
  if (status === 'error') return <Badge tone="red" dot>Check failed</Badge>;
  return <Badge tone="gray" dot>Disabled</Badge>;
}

function TestResultView({ result, compact }: { result: TrunkTestResult; compact?: boolean }) {
  return (
    <div className={cn('rounded-xl border p-3 text-xs', result.ok ? 'border-emerald-200 bg-emerald-50/60' : 'border-red-200 bg-red-50/60')}>
      <div className="flex items-start gap-2">
        {result.ok ? <CheckCircle2 size={15} className="mt-0.5 shrink-0 text-emerald-600" /> : <XCircle size={15} className="mt-0.5 shrink-0 text-red-600" />}
        <div className="min-w-0 flex-1">
          <div className={cn('break-words font-medium', result.ok ? 'text-emerald-800' : 'text-red-800')}>{result.message}</div>
          <div className="mt-0.5 text-ink-500">Tested {fmtRelative(result.testedAt)}</div>
        </div>
      </div>
      {!compact && (
        <ul className="mt-2 space-y-1 border-t border-black/5 pt-2">
          {result.steps.map((s, i) => (
            <li key={i} className="flex items-start gap-2">
              <span className={cn('mt-1 h-1.5 w-1.5 shrink-0 rounded-full', s.ok ? 'bg-emerald-500' : 'bg-red-500')} />
              <span className="font-semibold uppercase text-ink-600">{s.step}</span>
              <span className="min-w-0 flex-1 break-words text-ink-700">{s.detail}</span>
              {s.ms > 0 && <span className="shrink-0 text-ink-400">{s.ms} ms</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

interface FormState {
  name: string;
  kind: SipTrunkKind;
  host: string;
  port: string;
  transport: 'udp' | 'tcp' | 'tls';
  username: string;
  password: string;
  clearPassword: boolean;
  callerId: string;
  notes: string;
  projectId: string;
  enabled: boolean;
}

function initialForm(t: SipTrunk | null, projectId: string | null): FormState {
  return {
    name: t?.name ?? '',
    kind: t?.kind ?? 'custom',
    host: t?.host ?? '',
    port: String(t?.port ?? 5060),
    transport: t?.transport ?? 'udp',
    username: t?.username ?? '',
    password: '',
    clearPassword: false,
    callerId: t?.callerId ?? '',
    notes: String(t?.settings?.notes ?? ''),
    projectId: String(t?.settings?.projectId ?? projectId ?? ''),
    enabled: t ? t.status !== 'disabled' : true,
  };
}

function TrunkDialog({ basePath, trunk, projectId, onClose }: { basePath: string; trunk: SipTrunk | null; projectId: string | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState<FormState>(() => initialForm(trunk, projectId));
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setF((p) => ({ ...p, [k]: v }));
  const isOpenAI = f.kind === 'openai_sip';
  const save = useMutation({
    mutationFn: () => {
      const body: Record<string, unknown> = {
        name: f.name.trim(),
        kind: f.kind,
        callerId: f.callerId.trim() || null,
        settings: { ...(trunk?.settings ?? {}), notes: f.notes.trim(), ...(isOpenAI ? { projectId: f.projectId.trim() } : {}) },
        status: f.enabled ? 'active' : 'disabled',
      };
      if (!isOpenAI) {
        Object.assign(body, { host: f.host.trim(), port: Number(f.port) || 5060, transport: f.transport, username: f.username.trim() || null });
        if (f.password) body.password = f.password;
        else if (f.clearPassword) body.password = null;
      }
      return trunk ? api.patch(`${basePath}/${trunk.id}`, body) : api.post(basePath, body);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['sip-trunks', basePath] });
      qc.invalidateQueries({ queryKey: ['phone-numbers'] });
      toast.success(trunk ? 'SIP trunk updated' : 'SIP trunk added');
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const valid = f.name.trim().length >= 2 && (isOpenAI ? /^proj_\w{6,}$/.test(f.projectId.trim()) : f.host.trim().length >= 3);
  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      icon={Network}
      title={trunk ? `Edit ${trunk.name}` : 'Add SIP trunk'}
      description="Connect your own carrier, PBX or OpenAI Realtime SIP."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} disabled={!valid} onClick={() => save.mutate()}>
            {trunk ? 'Save changes' : 'Add trunk'}
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name" required>
          <Input value={f.name} onChange={(e) => set('name', e.target.value)} placeholder="Office PBX" maxLength={80} />
        </Field>
        <Field label="Type">
          <Select value={f.kind} onChange={(e) => set('kind', e.target.value as SipTrunkKind)} options={KIND_OPTIONS} />
        </Field>
        {isOpenAI ? (
          <>
            <Field label="OpenAI project ID" required hint="Found in your OpenAI project settings (proj_…)." className="sm:col-span-2">
              <Input value={f.projectId} onChange={(e) => set('projectId', e.target.value)} placeholder="proj_…" />
            </Field>
            <div className="sm:col-span-2">
              <Callout tone="blue" icon={Info} title="How OpenAI SIP works">
                Point your carrier’s SIP trunk at <code className="break-all font-mono text-xs">sip:{f.projectId || 'proj_…'}@sip.api.openai.com;transport=tls</code>. Incoming calls to your numbers are answered by the number’s inbound agent with OpenAI Realtime. The platform administrator configures the OpenAI webhook secret.
              </Callout>
            </div>
          </>
        ) : (
          <>
            <Field label="Host" required hint="Hostname or IP only — no sip: prefix or port." className="sm:col-span-2">
              <Input value={f.host} onChange={(e) => set('host', e.target.value)} placeholder="sip.example.com" autoCapitalize="off" spellCheck={false} />
            </Field>
            <Field label="Transport">
              <Segmented
                value={f.transport}
                onChange={(v) => {
                  set('transport', v);
                  if (v === 'tls' && f.port === '5060') set('port', '5061');
                  if (v !== 'tls' && f.port === '5061') set('port', '5060');
                }}
                options={[
                  { value: 'udp', label: 'UDP' },
                  { value: 'tcp', label: 'TCP' },
                  { value: 'tls', label: 'TLS' },
                ]}
              />
            </Field>
            <Field label="Port">
              <Input type="number" min={1} max={65535} value={f.port} onChange={(e) => set('port', e.target.value)} inputMode="numeric" />
            </Field>
            <Field label="Username" hint="Digest auth username, if your gateway requires it.">
              <Input value={f.username} onChange={(e) => set('username', e.target.value)} autoComplete="off" />
            </Field>
            <Field label="Password" hint={trunk?.hasPassword ? 'A password is stored. Leave blank to keep it.' : 'Stored encrypted and never shown again.'}>
              <Input type="password" value={f.password} onChange={(e) => set('password', e.target.value)} autoComplete="new-password" placeholder={trunk?.hasPassword ? '••••••••' : ''} disabled={f.clearPassword} />
            </Field>
            {trunk?.hasPassword && (
              <div className="sm:col-span-2">
                <Checkbox checked={f.clearPassword} onChange={(v) => set('clearPassword', v)} label="Remove the stored password" />
              </div>
            )}
          </>
        )}
        <Field label="Caller ID override" hint="Optional E.164 number presented on calls over this trunk.">
          <Input value={f.callerId} onChange={(e) => set('callerId', e.target.value)} placeholder="+14155550123" inputMode="tel" />
        </Field>
        <div className="flex items-end pb-1">
          <Switch checked={f.enabled} onChange={(v) => set('enabled', v)} label="Enabled" description="Disabled trunks are never used for calls." />
        </div>
        <Field label="Notes" className="sm:col-span-2">
          <Textarea rows={2} value={f.notes} onChange={(e) => set('notes', e.target.value)} placeholder="e.g. Asterisk at HQ — overflow and warm transfers" maxLength={500} />
        </Field>
      </div>
    </Modal>
  );
}

function TrunkCard({ t, basePath, canManage, platform, onEdit }: { t: SipTrunk; basePath: string; canManage: boolean; platform?: boolean; onEdit: () => void }) {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const [result, setResult] = useState<TrunkTestResult | null>(null);
  const test = useMutation({
    mutationFn: () => api.post<{ result: TrunkTestResult; trunk: SipTrunk }>(`${basePath}/${t.id}/test`),
    onSuccess: (r) => {
      setResult(r.result);
      qc.invalidateQueries({ queryKey: ['sip-trunks', basePath] });
      if (r.result.ok) toast.success('Gateway reachable');
      else toast.error(r.result.message);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const remove = async () => {
    const linked = t.linkedNumbers ? ` ${t.linkedNumbers} linked number${t.linkedNumbers === 1 ? '' : 's'} will go back to standard routing.` : '';
    if (!(await confirm({ title: `Delete ${t.name}?`, message: `Calls stop using this trunk immediately.${linked}${platform ? ' Tenants linking this platform trunk are affected too.' : ''}`, confirmLabel: 'Delete trunk', tone: 'danger' }))) return;
    try {
      await api.delete(`${basePath}/${t.id}`);
      qc.invalidateQueries({ queryKey: ['sip-trunks', basePath] });
      qc.invalidateQueries({ queryKey: ['phone-numbers'] });
      toast.success('SIP trunk deleted');
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const shown = result ?? t.lastTestResult;
  return (
    <Card className="flex min-w-0 flex-col">
      <div className="flex items-start gap-3">
        <span className={cn('inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-white shadow-sm', t.kind === 'openai_sip' ? 'bg-gradient-to-br from-ink-700 to-ink-950' : 'bg-gradient-to-br from-brand-500 to-accent-500')}>
          {t.kind === 'openai_sip' ? <Zap size={19} /> : <Server size={19} />}
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold text-ink-950">{t.name}</div>
          <div className="truncate text-sm text-ink-500">{SIP_TRUNK_KIND_LABELS[t.kind] ?? t.kind}</div>
        </div>
        <TrunkStatusBadge status={t.status} />
      </div>
      <div className="mt-4 rounded-xl bg-ink-50 p-3 font-mono text-[13px] text-ink-800">
        <div className="break-all">
          {t.transport.toUpperCase()} · {t.host}:{t.port}
        </div>
        {t.kind === 'openai_sip' && t.settings?.sipUri && <div className="mt-1 break-all text-xs text-ink-500">{t.settings.sipUri}</div>}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-1.5 text-xs">
        {t.hasPassword && (
          <Badge tone="gray" icon={ShieldCheck}>
            Credentials stored
          </Badge>
        )}
        {t.username && <Badge tone="gray">User {t.username}</Badge>}
        {t.callerId && <Badge tone="gray">Caller ID {t.callerId}</Badge>}
        {!platform && <Badge tone={t.linkedNumbers ? 'brand' : 'gray'}>{t.linkedNumbers ?? 0} linked number{t.linkedNumbers === 1 ? '' : 's'}</Badge>}
      </div>
      {t.settings?.notes && <p className="mt-3 text-sm text-ink-600">{t.settings.notes}</p>}
      <div className="mt-3">{shown ? <TestResultView result={shown} compact={!result} /> : <p className="text-xs text-ink-500">Not tested yet.</p>}</div>
      {canManage && (
        <div className="mt-4 flex flex-wrap items-center justify-end gap-2 border-t border-ink-100 pt-3">
          <IconButton icon={Trash2} label="Delete trunk" size="sm" className="hover:!text-red-600" onClick={remove} />
          <Button size="sm" variant="outline" icon={Pencil} onClick={onEdit}>
            Edit
          </Button>
          <Button size="sm" variant="secondary" icon={Waypoints} loading={test.isPending} onClick={() => test.mutate()}>
            Test connection
          </Button>
        </div>
      )}
    </Card>
  );
}

/** SIP trunk list + create/edit/test. Used by the tenant Numbers page and the Super Admin console. */
export function SipTrunkManager({ basePath, canManage, platform }: { basePath: '/sip-trunks' | '/admin/sip-trunks'; canManage: boolean; platform?: boolean }) {
  const q = useQuery({ queryKey: ['sip-trunks', basePath], queryFn: () => api.get<TrunkList>(basePath) });
  const [editing, setEditing] = useState<SipTrunk | 'new' | null>(null);
  const items = q.data?.items ?? [];
  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="max-w-2xl text-sm text-ink-600">
          {platform
            ? 'Platform-wide trunks are available to every workspace as a shared route. Credentials are encrypted and never displayed.'
            : 'Route calls over your own carrier or PBX. Outbound calls use a trunk when an agent’s telephony route is set to SIP or the caller-ID number is linked to a trunk.'}
        </p>
        {canManage && (
          <Button icon={Plus} onClick={() => setEditing('new')} className="shrink-0">
            Add SIP trunk
          </Button>
        )}
      </div>
      {q.isLoading ? (
        <div className="grid gap-4 md:grid-cols-2">
          {[0, 1].map((i) => (
            <Skeleton key={i} className="h-56" />
          ))}
        </div>
      ) : q.error ? (
        <Card>
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        </Card>
      ) : !items.length ? (
        <Card>
          <EmptyState
            icon={Network}
            title="No SIP trunks yet"
            description="Add a custom SIP gateway, a Twilio BYOC trunk or OpenAI Realtime SIP to bring your own carrier."
            action={canManage && <Button icon={Plus} onClick={() => setEditing('new')}>Add SIP trunk</Button>}
          />
        </Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {items.map((t) => (
            <TrunkCard key={t.id} t={t} basePath={basePath} canManage={canManage} platform={platform} onEdit={() => setEditing(t)} />
          ))}
        </div>
      )}
      {!platform && !!q.data?.platform.length && (
        <Card>
          <div className="mb-3 text-sm font-semibold text-ink-900">Provided by the platform</div>
          <ul className="divide-y divide-ink-100">
            {q.data.platform.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center gap-2 py-2.5 text-sm">
                <Server size={15} className="text-ink-400" />
                <span className="min-w-0 flex-1 truncate font-medium text-ink-800">{t.name}</span>
                <Badge tone="gray">{SIP_TRUNK_KIND_LABELS[t.kind] ?? t.kind}</Badge>
                <Badge tone="gray">{t.transport.toUpperCase()}</Badge>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-ink-500">Link these to your numbers from the number’s Configure panel.</p>
        </Card>
      )}
      <Callout tone="brand" icon={Info} title="How SIP routing works">
        Outbound calls over a trunk are placed to <code className="font-mono text-xs">sip:+E164@host</code> with the stored credentials; compliance checks, calling hours and credit reservations apply exactly as for regular calls. Transfers to <code className="font-mono text-xs">sip:</code> addresses are supported.
      </Callout>
      {editing && <TrunkDialog basePath={basePath} trunk={editing === 'new' ? null : editing} projectId={q.data?.openaiProjectId ?? null} onClose={() => setEditing(null)} />}
    </div>
  );
}
