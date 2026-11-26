import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AlertTriangle, CalendarDays, CheckCircle2, ExternalLink, FileSpreadsheet, FlaskConical, History, Link2, RefreshCw, Search, ShieldCheck, Unplug } from 'lucide-react';
import { parseSpreadsheetId, type GoogleSheetTarget } from '@voxpilot/shared';
import { api, errorMessage, type Paged } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { fmtDateTime, fmtRelative } from '../../lib/format';
import { Badge, Button, Callout, Card, CardHeader, DataTable, EmptyState, ErrorState, Field, Input, Pagination, Segmented, Select, Skeleton, Spinner, StatusBadge, Switch, useConfirm } from '../../components/ui';

export interface GoogleStatus {
  oauthConfigured: boolean;
  redirectUri: string;
  scopes: string[];
  connection: null | {
    id: string;
    status: string;
    mode: 'live' | 'sandbox';
    accountEmail: string | null;
    scopes: string[];
    config: { calendar: { enabled: boolean; calendarId: string; calendarName?: string; twoWay: boolean }; sheets: { calls: GoogleSheetTarget | null; appointments: GoogleSheetTarget | null } };
    lastSyncAt: string | null;
    lastError: string | null;
    connectedAt: string;
  };
  stats24h: { success: number; failed: number; skipped: number };
}

interface SyncLog {
  id: string;
  operation: string;
  status: string;
  targetRef: string | null;
  message: string;
  mode: string | null;
  createdAt: string;
}

const OAUTH_ERRORS: Record<string, string> = {
  invalid_state: 'The sign-in link expired or was altered. Start the connection again.',
  session_mismatch: 'The Google sign-in finished in a different browser session. Start the connection again from this browser.',
  state_reused: 'That sign-in link was already used. Start the connection again.',
  access_denied: 'Access was not granted in Google. Connect again and approve the requested permissions.',
  forbidden: 'Your role is not allowed to manage integrations.',
  not_configured: 'Google OAuth is not configured on this platform.',
  missing_code: 'Google did not return an authorization code.',
  exchange_failed: 'Google rejected the authorization code. Try connecting again.',
  google_error: 'Google returned an error during sign-in.',
};

export function useGoogleStatus(enabled = true) {
  return useQuery({ queryKey: ['google-status'], queryFn: () => api.get<GoogleStatus>('/integrations/google'), enabled });
}

// ------------------------------------------------------------------ Sheet picker (shared with the form builder)

export function SheetPicker({ value, onChange, disabled }: { value: GoogleSheetTarget | null; onChange: (v: GoogleSheetTarget | null) => void; disabled?: boolean }) {
  const { can } = useAuth();
  const status = useGoogleStatus(can('integrations.view'));
  const conn = status.data?.connection ?? null;
  const live = conn?.mode === 'live' && conn.status === 'connected';
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [pasted, setPasted] = useState('');
  const [browsing, setBrowsing] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(search), 300);
    return () => clearTimeout(t);
  }, [search]);
  const files = useQuery({
    queryKey: ['google-spreadsheets', debounced],
    queryFn: () => api.get<{ items: { id: string; name: string; modifiedTime?: string }[] }>('/integrations/google/spreadsheets', { q: debounced }),
    enabled: live && browsing,
  });
  const tabs = useQuery({
    queryKey: ['google-sheet-tabs', value?.spreadsheetId],
    queryFn: () => api.get<{ title: string; items: { sheetId: number; title: string }[] }>(`/integrations/google/spreadsheets/${value!.spreadsheetId}/sheets`),
    enabled: !!conn && !!value?.spreadsheetId && !!parseSpreadsheetId(value.spreadsheetId),
    retry: false,
  });
  useEffect(() => {
    if (tabs.data?.title && value && !value.spreadsheetName) onChange({ ...value, spreadsheetName: tabs.data.title });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabs.data?.title]);

  const usePasted = () => {
    const id = parseSpreadsheetId(pasted);
    if (!id) return toast.error('Paste a Google Sheets URL or spreadsheet id');
    onChange({ spreadsheetId: id, sheetName: value?.sheetName || 'Sheet1' });
    setPasted('');
  };

  if (value) {
    const tabOptions = tabs.data?.items.map((t) => t.title) ?? [];
    return (
      <div className="space-y-3 rounded-xl border border-ink-200 p-3">
        <div className="flex min-w-0 items-start gap-3">
          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700">
            <FileSpreadsheet size={18} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-semibold text-ink-900">{value.spreadsheetName || tabs.data?.title || 'Google Sheet'}</div>
            <div className="truncate font-mono text-[11px] text-ink-500">{value.spreadsheetId}</div>
          </div>
          <Button size="xs" variant="ghost" disabled={disabled} onClick={() => onChange(null)}>
            Remove
          </Button>
        </div>
        <Field label="Sheet (tab)" hint={tabs.isError ? 'Could not read the tabs; a missing tab is created on the first sync.' : undefined}>
          {tabOptions.length ? (
            <Select value={tabOptions.includes(value.sheetName) ? value.sheetName : '__custom'} disabled={disabled} onChange={(e) => onChange({ ...value, sheetName: e.target.value === '__custom' ? value.sheetName : e.target.value })}>
              {tabOptions.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
              {!tabOptions.includes(value.sheetName) && <option value="__custom">{value.sheetName} (new tab)</option>}
            </Select>
          ) : (
            <Input value={value.sheetName} disabled={disabled} maxLength={100} onChange={(e) => onChange({ ...value, sheetName: e.target.value })} placeholder="Sheet1" />
          )}
        </Field>
      </div>
    );
  }

  return (
    <div className="space-y-3 rounded-xl border border-dashed border-ink-300 p-3">
      {live && (
        <div>
          {browsing ? (
            <div className="space-y-2">
              <Input icon={Search} value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search your Google Drive…" autoFocus />
              <div className="vp-scroll max-h-56 overflow-y-auto rounded-lg border border-ink-100">
                {files.isLoading ? (
                  <div className="flex items-center gap-2 p-3 text-sm text-ink-500">
                    <Spinner size={14} /> Searching…
                  </div>
                ) : files.error ? (
                  <div className="p-3 text-sm text-red-600">{errorMessage(files.error)}</div>
                ) : files.data?.items.length ? (
                  files.data.items.map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      className="flex w-full min-w-0 items-center gap-2 border-b border-ink-100 px-3 py-2 text-left text-sm last:border-0 hover:bg-brand-50"
                      onClick={() => {
                        onChange({ spreadsheetId: f.id, spreadsheetName: f.name, sheetName: 'Sheet1' });
                        setBrowsing(false);
                      }}
                    >
                      <FileSpreadsheet size={15} className="shrink-0 text-emerald-600" />
                      <span className="min-w-0 flex-1 truncate">{f.name}</span>
                      {f.modifiedTime && <span className="hidden shrink-0 text-xs text-ink-400 sm:inline">{fmtRelative(f.modifiedTime)}</span>}
                    </button>
                  ))
                ) : (
                  <div className="p-3 text-sm text-ink-500">No spreadsheets found.</div>
                )}
              </div>
            </div>
          ) : (
            <Button size="sm" variant="outline" icon={Search} disabled={disabled} onClick={() => setBrowsing(true)}>
              Choose from Google Drive
            </Button>
          )}
        </div>
      )}
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input value={pasted} disabled={disabled} onChange={(e) => setPasted(e.target.value)} placeholder="Paste a Google Sheets URL or id" className="min-w-0 flex-1" />
        <Button size="md" variant="secondary" icon={Link2} disabled={disabled || !pasted.trim()} onClick={usePasted}>
          Use sheet
        </Button>
      </div>
      {!conn && <p className="text-xs text-ink-500">Google Workspace is not connected yet. Rows sync once it is connected in Integrations → Google Workspace.</p>}
      {conn?.mode === 'sandbox' && <p className="text-xs text-ink-500">Sandbox connection: Drive search is unavailable and rows are only recorded in the sync log, never sent to Google.</p>}
    </div>
  );
}

// ------------------------------------------------------------------ Google Workspace tab

function ConnectCard({ status }: { status: GoogleStatus }) {
  const qc = useQueryClient();
  const { can } = useAuth();
  const manage = can('integrations.manage');
  const connect = useMutation({
    mutationFn: () => api.post<{ authUrl: string }>('/integrations/google/connect'),
    onSuccess: (r) => {
      window.location.href = r.authUrl;
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const sandbox = useMutation({
    mutationFn: () => api.post('/integrations/google/sandbox'),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['google-status'] });
      toast.success('Sandbox connection created — nothing will be sent to Google');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Card>
      <div className="flex flex-col gap-5 md:flex-row md:items-start">
        <span className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-brand-500 to-accent-500 text-white">
          <CalendarDays size={22} />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="font-display text-lg font-semibold text-ink-950">Connect Google Workspace</h3>
          <p className="mt-1 text-sm text-ink-600">Two-way Google Calendar sync for appointments and real-time Google Sheets rows for calls, appointments and form submissions.</p>
          <ul className="mt-3 grid gap-1.5 text-sm text-ink-600 sm:grid-cols-2">
            {['Create, update and delete calendar events', 'Reschedules and cancellations in Google flow back', 'Append calls and appointments to a sheet', 'Each form can sync to its own sheet'].map((t) => (
              <li key={t} className="flex items-start gap-2">
                <CheckCircle2 size={15} className="mt-0.5 shrink-0 text-emerald-600" />
                {t}
              </li>
            ))}
          </ul>
          {status.oauthConfigured ? (
            <div className="mt-5 space-y-3">
              <Button icon={ShieldCheck} loading={connect.isPending} disabled={!manage} onClick={() => connect.mutate()}>
                Connect Google account
              </Button>
              <p className="text-xs text-ink-500">You will sign in with Google and approve calendar, spreadsheet and Drive (file names only) access. Tokens are encrypted and never shown in the browser.</p>
            </div>
          ) : (
            <div className="mt-5 space-y-3">
              <Callout tone="amber" icon={AlertTriangle} title="Google OAuth is not configured on this platform">
                A platform administrator must add a Google OAuth client (Super Admin → Providers, or GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET). Until then you can try the integration with a sandbox connection: every sync is recorded in the sync log, but nothing is sent to Google.
              </Callout>
              <Button variant="outline" icon={FlaskConical} loading={sandbox.isPending} disabled={!manage} onClick={() => sandbox.mutate()}>
                Use a sandbox connection
              </Button>
            </div>
          )}
          {!manage && <p className="mt-2 text-xs text-ink-500">You need the “manage integrations” permission to connect.</p>}
        </div>
      </div>
    </Card>
  );
}

function CalendarCard({ status }: { status: GoogleStatus }) {
  const qc = useQueryClient();
  const { can } = useAuth();
  const manage = can('integrations.manage');
  const conn = status.connection!;
  const [cal, setCal] = useState(conn.config.calendar);
  useEffect(() => setCal(conn.config.calendar), [conn.config.calendar]);
  const calendars = useQuery({ queryKey: ['google-calendars'], queryFn: () => api.get<{ items: { id: string; summary: string; primary: boolean }[] }>('/integrations/google/calendars'), retry: false });
  const save = useMutation({
    mutationFn: () => api.patch('/integrations/google/config', { calendar: cal }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['google-status'] });
      toast.success('Calendar settings saved');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const dirty = JSON.stringify(cal) !== JSON.stringify(conn.config.calendar);
  const items = calendars.data?.items ?? [];
  return (
    <Card>
      <CardHeader icon={CalendarDays} title="Google Calendar" description="Appointments booked by agents or your team become calendar events, including contact details, notes and a link to the call." />
      <div className="space-y-4">
        <Switch checked={cal.enabled} disabled={!manage} onChange={(v) => setCal({ ...cal, enabled: v })} label="Sync appointments to Google Calendar" description="Creates, updates and deletes events as appointments change." />
        <Switch checked={cal.twoWay} disabled={!manage || !cal.enabled} onChange={(v) => setCal({ ...cal, twoWay: v })} label="Two-way sync" description="Every 5 minutes, reschedules and cancellations made in Google are applied to the appointment." />
        <Field label="Calendar" error={calendars.error ? errorMessage(calendars.error) : null}>
          {calendars.isLoading ? (
            <Skeleton className="h-10" />
          ) : (
            <Select
              value={cal.calendarId}
              disabled={!manage || !cal.enabled}
              onChange={(e) => setCal({ ...cal, calendarId: e.target.value, calendarName: items.find((i) => i.id === e.target.value)?.summary })}
            >
              {!items.some((i) => i.id === cal.calendarId) && <option value={cal.calendarId}>{cal.calendarName ?? cal.calendarId}</option>}
              {items.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.summary}
                  {c.primary ? ' (primary)' : ''}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {manage && (
          <div className="flex justify-end">
            <Button size="sm" disabled={!dirty} loading={save.isPending} onClick={() => save.mutate()}>
              Save calendar settings
            </Button>
          </div>
        )}
      </div>
    </Card>
  );
}

function SheetsCard({ status }: { status: GoogleStatus }) {
  const qc = useQueryClient();
  const { can } = useAuth();
  const manage = can('integrations.manage');
  const conn = status.connection!;
  const [sheets, setSheets] = useState(conn.config.sheets);
  useEffect(() => setSheets(conn.config.sheets), [conn.config.sheets]);
  const save = useMutation({
    mutationFn: () => api.patch('/integrations/google/config', { sheets }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['google-status'] });
      toast.success('Sheet mappings saved');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const dirty = JSON.stringify(sheets) !== JSON.stringify(conn.config.sheets);
  return (
    <Card>
      <CardHeader icon={FileSpreadsheet} title="Google Sheets" description="New rows are appended in real time. A header row is written when the sheet is empty; cells that look like formulas are stored as text." />
      <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-1 2xl:grid-cols-2">
        <div>
          <div className="mb-2 text-sm font-semibold text-ink-800">Completed calls</div>
          <SheetPicker value={sheets.calls} disabled={!manage} onChange={(v) => setSheets({ ...sheets, calls: v })} />
        </div>
        <div>
          <div className="mb-2 text-sm font-semibold text-ink-800">Booked appointments</div>
          <SheetPicker value={sheets.appointments} disabled={!manage} onChange={(v) => setSheets({ ...sheets, appointments: v })} />
        </div>
      </div>
      <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm text-ink-500">
          Form submissions sync to the sheet chosen on each form in{' '}
          <Link to="/app/forms" className="font-medium text-brand-700 hover:underline">
            Forms
          </Link>
          .
        </p>
        {manage && (
          <Button size="sm" disabled={!dirty} loading={save.isPending} onClick={() => save.mutate()}>
            Save sheet mappings
          </Button>
        )}
      </div>
    </Card>
  );
}

function SyncLogCard() {
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<'all' | 'success' | 'failed' | 'skipped'>('all');
  const q = useQuery({ queryKey: ['google-logs', page, status], queryFn: () => api.get<Paged<SyncLog>>('/integrations/google/logs', { page, pageSize: 15, status: status === 'all' ? undefined : status }) });
  return (
    <Card padded={false}>
      <div className="flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between">
        <CardHeader icon={History} title="Sync log" description="Every calendar and sheet operation, newest first." className="!mb-0" />
        <Segmented
          size="sm"
          value={status}
          onChange={(v) => {
            setStatus(v);
            setPage(1);
          }}
          options={[
            { value: 'all', label: 'All' },
            { value: 'success', label: 'Success' },
            { value: 'failed', label: 'Failed' },
            { value: 'skipped', label: 'Skipped' },
          ]}
        />
      </div>
      {q.error ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} className="m-5" />
      ) : (
        <>
          <DataTable<SyncLog>
            dense
            rows={q.data?.items}
            loading={q.isLoading}
            rowKey={(r) => r.id}
            empty={<EmptyState icon={History} title="No sync activity yet" description="Operations appear here as appointments, calls and forms sync." />}
            columns={[
              { key: 'time', header: 'When', cell: (r) => <span className="whitespace-nowrap text-ink-600" title={fmtDateTime(r.createdAt)}>{fmtRelative(r.createdAt)}</span> },
              { key: 'op', header: 'Operation', cell: (r) => <code className="font-mono text-xs text-brand-700">{r.operation}</code> },
              {
                key: 'status',
                header: 'Result',
                cell: (r) => (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {r.status === 'success' ? <Badge tone="green" dot>{r.mode === 'sandbox' ? 'Recorded' : 'Synced'}</Badge> : <StatusBadge status={r.status} />}
                    {r.mode === 'sandbox' && <Badge tone="amber">Sandbox</Badge>}
                  </div>
                ),
              },
              { key: 'msg', header: 'Details', cell: (r) => <span className="line-clamp-2 text-ink-600">{r.message}</span> },
            ]}
          />
          {q.data && q.data.pageCount > 1 && (
            <div className="border-t border-ink-100 px-5 py-3">
              <Pagination page={q.data.page} pageCount={q.data.pageCount} total={q.data.total} pageSize={q.data.pageSize} onPage={setPage} />
            </div>
          )}
        </>
      )}
    </Card>
  );
}

export function GoogleTab() {
  const qc = useQueryClient();
  const { can } = useAuth();
  const manage = can('integrations.manage');
  const confirm = useConfirm();
  const [params, setParams] = useSearchParams();
  const q = useGoogleStatus();
  const oauthError = params.get('error');

  useEffect(() => {
    if (params.get('connected') === '1') {
      toast.success('Google account connected');
      setParams({ tab: 'google' }, { replace: true });
    }
  }, [params, setParams]);

  const sync = useMutation({
    mutationFn: () => api.post<{ mode: string; message: string }>('/integrations/google/sync'),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['google-status'] });
      qc.invalidateQueries({ queryKey: ['google-logs'] });
      toast.success(r.message);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const disconnect = useMutation({
    mutationFn: () => api.delete<{ revoked: boolean }>('/integrations/google'),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['google-status'] });
      qc.invalidateQueries({ queryKey: ['google-logs'] });
      toast.success('Google Workspace disconnected');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const conn = q.data?.connection ?? null;
  const sandbox = conn?.mode === 'sandbox';
  const headerBadge = useMemo(() => {
    if (!conn) return null;
    if (conn.status === 'error') return <Badge tone="red" dot>Needs reconnect</Badge>;
    return sandbox ? <Badge tone="amber" icon={FlaskConical}>Sandbox — not sending to Google</Badge> : <Badge tone="green" dot>Connected</Badge>;
  }, [conn, sandbox]);

  if (q.isLoading) return <Skeleton className="h-64" />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const status = q.data!;

  return (
    <div className="space-y-6">
      {oauthError && (
        <Callout tone="red" icon={AlertTriangle} title="Google connection failed" action={<Button size="xs" variant="outline" onClick={() => setParams({ tab: 'google' }, { replace: true })}>Dismiss</Button>}>
          {OAUTH_ERRORS[oauthError] ?? 'Something went wrong while connecting Google.'}
        </Callout>
      )}
      {!conn ? (
        <ConnectCard status={status} />
      ) : (
        <>
          <Card>
            <div className="flex flex-col gap-4 md:flex-row md:items-center">
              <span className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-brand-500 to-accent-500 text-white">
                {sandbox ? <FlaskConical size={22} /> : <ShieldCheck size={22} />}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-display text-lg font-semibold text-ink-950">Google Workspace</h3>
                  {headerBadge}
                </div>
                <p className="mt-0.5 truncate text-sm text-ink-600">{sandbox ? 'Sandbox connection — syncs are recorded in the log below, nothing reaches Google.' : (conn.accountEmail ?? 'Google account')}</p>
                <p className="mt-0.5 text-xs text-ink-500">
                  Last sync {conn.lastSyncAt ? fmtRelative(conn.lastSyncAt) : 'never'} · last 24h: {status.stats24h.success} ok, {status.stats24h.failed} failed, {status.stats24h.skipped} skipped
                </p>
              </div>
              {manage && (
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" icon={RefreshCw} loading={sync.isPending} onClick={() => sync.mutate()}>
                    Sync now
                  </Button>
                  {conn.status === 'error' && status.oauthConfigured && (
                    <Button size="sm" icon={ExternalLink} onClick={() => api.post<{ authUrl: string }>('/integrations/google/connect').then((r) => (window.location.href = r.authUrl), (e) => toast.error(errorMessage(e)))}>
                      Reconnect
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={Unplug}
                    loading={disconnect.isPending}
                    onClick={async () => {
                      if (await confirm({ title: 'Disconnect Google Workspace?', message: sandbox ? 'The sandbox connection and its settings are removed.' : 'VoxPilot revokes its Google access. Existing calendar events and sheet rows stay in Google.', tone: 'danger', confirmLabel: 'Disconnect' })) disconnect.mutate();
                    }}
                  >
                    Disconnect
                  </Button>
                </div>
              )}
            </div>
            {conn.lastError && (
              <div className="mt-4">
                <Callout tone="red" icon={AlertTriangle} title="Last sync problem">
                  {conn.lastError}
                </Callout>
              </div>
            )}
          </Card>
          <div className="grid gap-6 xl:grid-cols-2">
            <CalendarCard status={status} />
            <SheetsCard status={status} />
          </div>
        </>
      )}
      {conn && <SyncLogCard />}
    </div>
  );
}
