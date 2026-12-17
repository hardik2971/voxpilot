import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Building2, Check, CircleAlert, Database, Disc3, KeyRound, LogOut, Monitor, Plus, Save, ScrollText, ShieldCheck, UserRound } from 'lucide-react';
import { TIMEZONES } from '@voxpilot/shared';
import { api, errorMessage, type Paged } from '../../lib/api';
import { useAuth, type Session } from '../../lib/auth';
import { useTenant, type TenantInfo } from '../../lib/hooks';
import { RolesPanel } from './team-roles';
import { StoragePanel } from './settings-storage';
import { DeleteAccountCard } from './settings-delete-account';
import { cn, fmtDateTime, fmtRelative, titleCase } from '../../lib/format';
import { Badge, Button, Callout, Card, CardHeader, Checkbox, DataTable, EmptyState, ErrorState, Field, Input, PageHeader, Pagination, PermissionDenied, Select, Skeleton, Switch, Tabs, Textarea, useConfirm, type Column } from '../../components/ui';

const COUNTRIES: { code: string; name: string }[] = [
  { code: 'US', name: 'United States' },
  { code: 'CA', name: 'Canada' },
  { code: 'GB', name: 'United Kingdom' },
  { code: 'AU', name: 'Australia' },
  { code: 'IN', name: 'India' },
  { code: 'DE', name: 'Germany' },
  { code: 'FR', name: 'France' },
  { code: 'ES', name: 'Spain' },
  { code: 'IT', name: 'Italy' },
  { code: 'NL', name: 'Netherlands' },
  { code: 'IE', name: 'Ireland' },
  { code: 'MX', name: 'Mexico' },
  { code: 'BR', name: 'Brazil' },
  { code: 'AE', name: 'United Arab Emirates' },
  { code: 'SG', name: 'Singapore' },
  { code: 'ZA', name: 'South Africa' },
  { code: 'NG', name: 'Nigeria' },
  { code: 'NZ', name: 'New Zealand' },
];

function useSaveTenant() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: Record<string, unknown>) => api.patch('/tenants/current', body),
    onSuccess: () => {
      toast.success('Settings saved');
      qc.invalidateQueries({ queryKey: ['tenant-current'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
}

export default function SettingsPage() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'workspace';
  const tenant = useTenant();
  const tabs = [
    { id: 'workspace', label: 'Workspace', icon: Building2 },
    { id: 'compliance', label: 'Compliance', icon: ShieldCheck },
    { id: 'recording', label: 'Recording & retention', icon: Disc3 },
    ...(can('tenant.manage') ? [{ id: 'storage', label: 'Storage', icon: Database }] : []),
    { id: 'profile', label: 'Profile & security', icon: UserRound },
    { id: 'workspaces', label: 'Workspaces', icon: Building2 },
    ...(can('members.view') ? [{ id: 'roles', label: 'Roles & permissions', icon: ShieldCheck }] : []),
    ...(can('audit.view') ? [{ id: 'audit', label: 'Audit log', icon: ScrollText }] : []),
  ];
  const needsTenant = ['workspace', 'compliance', 'recording'].includes(tab);
  return (
    <div className="space-y-6">
      <PageHeader title="Settings" description="Workspace profile, calling compliance, data retention and your account security." />
      <Tabs tabs={tabs} value={tab} onChange={(id) => setParams({ tab: id })} />
      {needsTenant && tenant.error ? (
        <ErrorState error={tenant.error} onRetry={() => tenant.refetch()} />
      ) : needsTenant && !tenant.data ? (
        <Skeleton className="h-96" />
      ) : (
        <>
          {tab === 'workspace' && <WorkspaceTab t={tenant.data!} editable={can('tenant.manage')} />}
          {tab === 'compliance' && <ComplianceTab t={tenant.data!} editable={can('compliance.manage')} />}
          {tab === 'recording' && <RecordingTab t={tenant.data!} editable={can('compliance.manage')} />}
          {tab === 'storage' && (can('tenant.manage') ? <StoragePanel editable={can('tenant.manage')} /> : <PermissionDenied what="storage settings" />)}
          {tab === 'profile' && <ProfileTab />}
          {tab === 'workspaces' && <WorkspacesTab />}
          {tab === 'roles' && (can('members.view') ? <RolesPanel /> : <PermissionDenied what="roles" />)}
          {tab === 'audit' && (can('audit.view') ? <AuditTab /> : <PermissionDenied what="the audit log" />)}
        </>
      )}
    </div>
  );
}

function ReadOnlyNote({ editable }: { editable: boolean }) {
  return editable ? null : <Callout tone="amber" icon={CircleAlert}>Your role can view these settings but not change them.</Callout>;
}

// ---------------------------------------------------------------- Workspace
function WorkspaceTab({ t, editable }: { t: TenantInfo; editable: boolean }) {
  const save = useSaveTenant();
  const [f, setF] = useState({ name: t.name, timezone: t.timezone, country: t.country, industry: t.industry ?? '', website: t.website ?? '', lowCreditThreshold: t.lowCreditThreshold });
  const tzs = TIMEZONES.includes(f.timezone) ? TIMEZONES : [f.timezone, ...TIMEZONES];
  const countries = COUNTRIES.some((c) => c.code === f.country) ? COUNTRIES : [{ code: f.country, name: f.country }, ...COUNTRIES];
  return (
    <Card>
      <CardHeader title="Workspace profile" description="Used in agent greetings ({{company}}), schedules and reports." icon={Building2} />
      <ReadOnlyNote editable={editable} />
      <form
        className="mt-4 grid gap-5 md:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate({ ...f, lowCreditThreshold: Number(f.lowCreditThreshold) });
        }}
      >
        <fieldset disabled={!editable} className="contents">
          <Field label="Workspace name" required htmlFor="ws-name">
            <Input id="ws-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
          </Field>
          <Field label="Industry" htmlFor="ws-ind">
            <Input id="ws-ind" value={f.industry} placeholder="e.g. Solar Energy" onChange={(e) => setF({ ...f, industry: e.target.value })} />
          </Field>
          <Field label="Timezone" hint="Schedules and analytics use this timezone. Data is stored in UTC." htmlFor="ws-tz">
            <Select id="ws-tz" value={f.timezone} onChange={(e) => setF({ ...f, timezone: e.target.value })} options={tzs.map((z) => ({ value: z, label: z.replace('_', ' ') }))} />
          </Field>
          <Field label="Default country" hint="Used to normalize phone numbers without a country code." htmlFor="ws-country">
            <Select id="ws-country" value={f.country} onChange={(e) => setF({ ...f, country: e.target.value })} options={countries.map((c) => ({ value: c.code, label: `${c.name} (${c.code})` }))} />
          </Field>
          <Field label="Website" htmlFor="ws-web">
            <Input id="ws-web" type="url" placeholder="https://" value={f.website} onChange={(e) => setF({ ...f, website: e.target.value })} />
          </Field>
          <Field label="Low-credit alert threshold" hint="You’ll be notified (and a webhook fires) when available credits drop below this." htmlFor="ws-low">
            <Input id="ws-low" type="number" min={0} value={f.lowCreditThreshold} onChange={(e) => setF({ ...f, lowCreditThreshold: Number(e.target.value) })} />
          </Field>
          <div className="flex items-center justify-between gap-3 border-t border-ink-100 pt-4 md:col-span-2">
            <span className="text-xs text-ink-500">
              Workspace ID <code className="rounded bg-ink-100 px-1.5 py-0.5">{t.slug}</code>
            </span>
            {editable && (
              <Button type="submit" icon={Save} loading={save.isPending}>
                Save changes
              </Button>
            )}
          </div>
        </fieldset>
      </form>
    </Card>
  );
}

// ---------------------------------------------------------------- Compliance
function ComplianceTab({ t, editable }: { t: TenantInfo; editable: boolean }) {
  const save = useSaveTenant();
  const [c, setC] = useState(t.compliance);
  useEffect(() => setC(t.compliance), [t.compliance]);
  const gaps = t.complianceGaps;
  const toggleCountry = (code: string) => setC({ ...c, allowedCountries: c.allowedCountries.includes(code) ? c.allowedCountries.filter((x) => x !== code) : [...c.allowedCountries, code] });
  return (
    <div className="space-y-4">
      {gaps.length ? (
        <Callout tone="red" icon={CircleAlert} title="Outbound campaigns are blocked until these items are complete">
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {gaps.map((g) => (
              <li key={g}>{g}</li>
            ))}
          </ul>
        </Callout>
      ) : (
        <Callout tone="green" icon={ShieldCheck} title="Compliance setup complete">
          Outbound campaigns can launch. Every recipient is still checked for consent, do-not-call status and local calling hours before dialing.
        </Callout>
      )}
      <ReadOnlyNote editable={editable} />
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const { acknowledgedAt: _a, ...rest } = c;
          save.mutate({ compliance: rest });
        }}
      >
        <fieldset disabled={!editable} className="space-y-4">
          <Card>
            <CardHeader title="Destinations & calling hours" description="Calls are only placed to enabled countries, inside the contact’s local calling hours." />
            <Field label="Permitted destination countries">
              <div className="flex flex-wrap gap-2">
                {COUNTRIES.map((co) => {
                  const on = c.allowedCountries.includes(co.code);
                  return (
                    <button
                      type="button"
                      key={co.code}
                      aria-pressed={on}
                      onClick={() => toggleCountry(co.code)}
                      className={cn('inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm transition', on ? 'border-brand-500 bg-brand-50 text-brand-700' : 'border-ink-200 text-ink-600 hover:border-ink-300')}
                    >
                      {on && <Check size={13} />}
                      {co.name}
                    </button>
                  );
                })}
              </div>
            </Field>
            <div className="mt-5 grid gap-5 sm:grid-cols-2">
              <Field label="Calling hours start (contact local time)" htmlFor="ch-start">
                <Input id="ch-start" type="time" value={c.callingHoursStart} onChange={(e) => setC({ ...c, callingHoursStart: e.target.value })} />
              </Field>
              <Field label="Calling hours end" htmlFor="ch-end">
                <Input id="ch-end" type="time" value={c.callingHoursEnd} onChange={(e) => setC({ ...c, callingHoursEnd: e.target.value })} />
              </Field>
            </div>
          </Card>
          <Card>
            <CardHeader title="Consent & disclosures" description="Applied to every outbound call." />
            <div className="space-y-5">
              <Switch checked={c.requireConsent} onChange={(v) => setC({ ...c, requireConsent: v })} label="Require recorded consent" description="Contacts with unknown or missing consent are never dialed." />
              <Switch checked={c.aiDisclosureEnabled} onChange={(v) => setC({ ...c, aiDisclosureEnabled: v })} label="Automated / AI voice disclosure" description="The agent states it is an AI assistant at the start of every call." />
              <Field label="AI disclosure message" hint="Use {{company}} to insert your workspace name." htmlFor="ai-msg">
                <Textarea id="ai-msg" rows={2} value={c.aiDisclosureMessage} onChange={(e) => setC({ ...c, aiDisclosureMessage: e.target.value })} />
              </Field>
              <Field label="Recording disclosure message" hint="Played when recording is enabled for the call." htmlFor="rec-msg">
                <Textarea id="rec-msg" rows={2} value={c.recordingDisclosureMessage} onChange={(e) => setC({ ...c, recordingDisclosureMessage: e.target.value })} />
              </Field>
            </div>
          </Card>
          <Card>
            <CardHeader title="Attestations" />
            <div className="space-y-3">
              <Checkbox checked={c.dncListReviewed} onChange={(v) => setC({ ...c, dncListReviewed: v })} label="Our do-not-call list has been reviewed and imported into VoxPilot." />
              <Checkbox checked={c.acknowledgedTerms} onChange={(v) => setC({ ...c, acknowledgedTerms: v })} label="I confirm we have a lawful basis to call our contacts and will follow applicable calling rules." />
              {t.compliance.acknowledgedAt && <p className="text-xs text-ink-500">Acknowledged {fmtDateTime(t.compliance.acknowledgedAt)}</p>}
              <p className="rounded-xl bg-ink-50 p-3 text-xs leading-relaxed text-ink-500">
                These settings are a technical gate, not legal advice. Review the rules for each market you call — for example TCPA, FCC/FTC and state laws in the US, TRAI and DLT requirements in India, and GDPR/PECR in the UK and EU — with qualified counsel before running campaigns.
              </p>
            </div>
          </Card>
          {editable && (
            <div className="flex justify-end">
              <Button type="submit" icon={Save} loading={save.isPending}>
                Save compliance settings
              </Button>
            </div>
          )}
        </fieldset>
      </form>
    </div>
  );
}

// ---------------------------------------------------------------- Recording & retention
function RecordingTab({ t, editable }: { t: TenantInfo; editable: boolean }) {
  const save = useSaveTenant();
  const [r, setR] = useState(t.recordingPolicy);
  useEffect(() => setR(t.recordingPolicy), [t.recordingPolicy]);
  return (
    <Card>
      <CardHeader title="Recording & data retention" description="Recordings are stored privately and only accessible through short-lived, audited links." icon={Disc3} />
      <ReadOnlyNote editable={editable} />
      <form
        className="mt-4 space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate({ recordingPolicy: { ...r, retentionDays: Number(r.retentionDays), transcriptRetentionDays: Number(r.transcriptRetentionDays) } });
        }}
      >
        <fieldset disabled={!editable} className="space-y-5">
          <Switch checked={r.enabled} onChange={(v) => setR({ ...r, enabled: v })} label="Record calls" description="When off, no call audio is stored. Transcripts from the conversation log are still kept." />
          <Switch checked={r.requireConsent} onChange={(v) => setR({ ...r, requireConsent: v })} label="Require recording consent" description="Audio is only stored when the recording disclosure was played and consent applies." />
          <div className="grid gap-5 sm:grid-cols-2">
            <Field label="Recording retention (days)" hint="Recordings are deleted automatically after this period unless on legal hold." htmlFor="ret-rec">
              <Input id="ret-rec" type="number" min={1} max={3650} value={r.retentionDays} onChange={(e) => setR({ ...r, retentionDays: Number(e.target.value) })} />
            </Field>
            <Field label="Transcript retention (days)" htmlFor="ret-tr">
              <Input id="ret-tr" type="number" min={1} max={3650} value={r.transcriptRetentionDays} onChange={(e) => setR({ ...r, transcriptRetentionDays: Number(e.target.value) })} />
            </Field>
          </div>
          {editable && (
            <div className="flex justify-end border-t border-ink-100 pt-4">
              <Button type="submit" icon={Save} loading={save.isPending}>
                Save retention policy
              </Button>
            </div>
          )}
        </fieldset>
      </form>
    </Card>
  );
}

// ---------------------------------------------------------------- Profile & security
function passwordChecks(p: string) {
  return [
    { ok: p.length >= 8, label: 'At least 8 characters' },
    { ok: /[A-Z]/.test(p), label: 'An uppercase letter' },
    { ok: /[a-z]/.test(p), label: 'A lowercase letter' },
    { ok: /[0-9]/.test(p), label: 'A number' },
  ];
}

function ProfileTab() {
  const { user, reload, logout } = useAuth();
  const nav = useNavigate();
  const confirm = useConfirm();
  const [name, setName] = useState(user?.name ?? '');
  const [pw, setPw] = useState({ currentPassword: '', newPassword: '', confirm: '' });
  const sessions = useQuery({ queryKey: ['auth-sessions'], queryFn: () => api.get<{ items: { id: string; userAgent: string | null; ip: string | null; createdAt: string; lastUsedAt: string }[] }>('/auth/sessions') });
  const saveName = useMutation({
    mutationFn: () => api.patch('/auth/profile', { name }),
    onSuccess: async () => {
      toast.success('Profile updated');
      await reload().catch(() => undefined);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const changePw = useMutation({
    mutationFn: () => api.post('/auth/change-password', { currentPassword: pw.currentPassword, newPassword: pw.newPassword }),
    onSuccess: () => {
      toast.success('Password changed');
      setPw({ currentPassword: '', newPassword: '', confirm: '' });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const logoutAll = useMutation({
    mutationFn: () => api.post('/auth/logout-all'),
    onSuccess: async () => {
      toast.success('Signed out of all devices');
      await logout();
      nav('/login');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const checks = passwordChecks(pw.newPassword);
  const pwValid = checks.every((c) => c.ok) && pw.newPassword === pw.confirm && pw.currentPassword.length > 0;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader title="Profile" icon={UserRound} />
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            saveName.mutate();
          }}
        >
          <Field label="Full name" htmlFor="pf-name">
            <Input id="pf-name" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Email" hint={user?.emailVerified ? 'Verified' : 'Not verified yet — check your inbox.'} htmlFor="pf-email">
            <Input id="pf-email" value={user?.email ?? ''} disabled />
          </Field>
          <div className="flex justify-end">
            <Button type="submit" icon={Save} loading={saveName.isPending} disabled={name.trim().length < 2 || name === user?.name}>
              Save profile
            </Button>
          </div>
        </form>
      </Card>
      <Card>
        <CardHeader title="Change password" icon={KeyRound} />
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (pwValid) changePw.mutate();
          }}
        >
          <Field label="Current password" htmlFor="pw-cur">
            <Input id="pw-cur" type="password" autoComplete="current-password" value={pw.currentPassword} onChange={(e) => setPw({ ...pw, currentPassword: e.target.value })} />
          </Field>
          <Field label="New password" htmlFor="pw-new">
            <Input id="pw-new" type="password" autoComplete="new-password" value={pw.newPassword} onChange={(e) => setPw({ ...pw, newPassword: e.target.value })} />
          </Field>
          <ul className="grid grid-cols-2 gap-1 text-xs">
            {checks.map((c) => (
              <li key={c.label} className={cn('flex items-center gap-1.5', c.ok ? 'text-emerald-600' : 'text-ink-400')}>
                <Check size={12} /> {c.label}
              </li>
            ))}
          </ul>
          <Field label="Confirm new password" error={pw.confirm && pw.confirm !== pw.newPassword ? 'Passwords do not match' : null} htmlFor="pw-conf">
            <Input id="pw-conf" type="password" autoComplete="new-password" value={pw.confirm} onChange={(e) => setPw({ ...pw, confirm: e.target.value })} />
          </Field>
          <div className="flex justify-end">
            <Button type="submit" icon={KeyRound} disabled={!pwValid} loading={changePw.isPending}>
              Update password
            </Button>
          </div>
        </form>
      </Card>
      <Card className="lg:col-span-2">
        <CardHeader
          title="Active sessions"
          description="Devices currently signed in to your account."
          icon={Monitor}
          actions={
            <Button
              variant="outline"
              size="sm"
              icon={LogOut}
              loading={logoutAll.isPending}
              onClick={async () => {
                if (await confirm({ title: 'Sign out of all devices?', message: 'Every session, including this one, will be revoked.', confirmLabel: 'Sign out everywhere', tone: 'danger' })) logoutAll.mutate();
              }}
            >
              Sign out all devices
            </Button>
          }
        />
        {sessions.isLoading ? (
          <Skeleton className="h-24" />
        ) : sessions.error ? (
          <ErrorState error={sessions.error} onRetry={() => sessions.refetch()} />
        ) : (
          <ul className="divide-y divide-ink-100">
            {sessions.data?.items.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
                <div className="flex items-center gap-3">
                  <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-ink-100 text-ink-500">
                    <Monitor size={16} />
                  </span>
                  <div>
                    <div className="max-w-md truncate font-medium text-ink-800">{describeAgent(s.userAgent)}</div>
                    <div className="text-xs text-ink-500">
                      {s.ip ?? 'Unknown IP'} · signed in {fmtRelative(s.createdAt)}
                    </div>
                  </div>
                </div>
                <span className="text-xs text-ink-500">Last active {fmtRelative(s.lastUsedAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <DeleteAccountCard />
    </div>
  );
}

function describeAgent(ua: string | null) {
  if (!ua) return 'Unknown device';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : ua.split(' ')[0];
  const os = /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'macOS' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${browser} on ${os}` : browser;
}

// ---------------------------------------------------------------- Workspaces
function WorkspacesTab() {
  const { session, tenant, switchTenant, applySession } = useAuth();
  const nav = useNavigate();
  const [name, setName] = useState('');
  const create = useMutation({
    mutationFn: () => api.post<Session>('/auth/workspaces', { companyName: name, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
    onSuccess: (s) => {
      applySession(s);
      toast.success(`Workspace "${name}" created`);
      setName('');
      nav('/app');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <Card className="lg:col-span-2">
        <CardHeader title="Your workspaces" description="Each workspace has its own agents, contacts, billing and team." icon={Building2} />
        {session?.memberships.length ? (
          <ul className="divide-y divide-ink-100">
            {session.memberships.map((m) => (
              <li key={m.tenantId} className="flex items-center justify-between gap-3 py-3">
                <div className="flex items-center gap-3">
                  <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-ink-800 to-ink-950 text-white">
                    <Building2 size={16} />
                  </span>
                  <div>
                    <div className="font-medium text-ink-900">{m.name}</div>
                    <div className="text-xs text-ink-500">
                      {titleCase(m.role)} · {titleCase(m.status)}
                    </div>
                  </div>
                </div>
                {m.tenantId === tenant?.id ? (
                  <Badge tone="brand">Current</Badge>
                ) : (
                  <Button size="sm" variant="outline" onClick={() => switchTenant(m.tenantId).then(() => nav('/app')).catch((e) => toast.error(errorMessage(e)))}>
                    Switch
                  </Button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState icon={Building2} title="No workspaces" />
        )}
      </Card>
      <Card>
        <CardHeader title="Create a workspace" description="Starts on the free plan with trial credits." icon={Plus} />
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <Field label="Company or brand name" htmlFor="new-ws">
            <Input id="new-ws" placeholder="Acme Home Services" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Button type="submit" block icon={Plus} loading={create.isPending} disabled={name.trim().length < 2}>
            Create workspace
          </Button>
        </form>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------- Audit
interface AuditRow {
  id: string;
  actorEmail: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  ip: string | null;
  createdAt: string;
  metadata: Record<string, unknown>;
}
function AuditTab() {
  const [page, setPage] = useState(1);
  const q = useQuery({ queryKey: ['tenant-audit', page], queryFn: () => api.get<Paged<AuditRow>>('/audit-logs', { page, pageSize: 25 }) });
  const cols: Column<AuditRow>[] = [
    { key: 'time', header: 'Time', cell: (r) => <span className="whitespace-nowrap text-ink-600">{fmtDateTime(r.createdAt)}</span> },
    { key: 'actor', header: 'Actor', cell: (r) => <span className="text-ink-800">{r.actorEmail ?? 'System / API'}</span> },
    { key: 'action', header: 'Action', cell: (r) => <code className="rounded-md bg-brand-50 px-1.5 py-0.5 text-xs text-brand-800">{r.action}</code> },
    { key: 'target', header: 'Target', cell: (r) => (r.targetType ? <span className="text-ink-600">{titleCase(r.targetType)}{r.targetId ? <span className="ml-1 font-mono text-[11px] text-ink-400">{r.targetId.slice(0, 8)}</span> : null}</span> : '—') },
    { key: 'ip', header: 'IP', cell: (r) => <span className="font-mono text-xs text-ink-500">{r.ip ?? '—'}</span> },
  ];
  return (
    <Card padded={false}>
      <div className="p-5 pb-3">
        <CardHeader title="Audit log" description="Privileged actions and access to sensitive call content in this workspace." icon={ScrollText} className="!mb-0" />
      </div>
      {q.error ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <>
          <DataTable columns={cols} rows={q.data?.items} loading={q.isLoading} rowKey={(r) => r.id} dense empty={<EmptyState icon={ScrollText} title="No audit events yet" />} />
          {q.data && <Pagination page={q.data.page} pageCount={q.data.pageCount} total={q.data.total} pageSize={q.data.pageSize} onPage={setPage} />}
        </>
      )}
    </Card>
  );
}
