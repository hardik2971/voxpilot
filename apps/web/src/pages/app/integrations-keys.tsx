import { useState, type KeyboardEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Gauge, Globe2, KeyRound, Pencil, Plus, RefreshCw, Shield, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import { API_KEY_LIMITS, API_SCOPES, API_SCOPE_INFO, type ApiScope } from '@voxpilot/shared';
import { api, errorMessage } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { fmtDate, fmtRelative } from '../../lib/format';
import { Badge, Button, Callout, Card, CardHeader, Checkbox, DataTable, EmptyState, ErrorState, Field, IconButton, Input, Modal, Select, useConfirm } from '../../components/ui';
import { SecretOnceModal } from './integrations-shared';

interface ApiKey {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  ipAllowlist: string[];
  rateLimitPerMin: number;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

const READ_SCOPES = API_SCOPES.filter((s) => API_SCOPE_INFO[s].access === 'read');
const WRITE_SCOPES = API_SCOPES.filter((s) => API_SCOPE_INFO[s].access === 'write');

// ------------------------------------------------------------------ IP / CIDR validation (light; the API is authoritative)
const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
function isValidIpRule(raw: string): boolean {
  const [ip, prefix, extra] = raw.split('/');
  if (extra !== undefined || !ip) return false;
  if (IPV4.test(ip)) return prefix === undefined || (/^\d{1,2}$/.test(prefix) && Number(prefix) <= 32);
  if (ip.includes(':') && /^[0-9a-fA-F:.]+$/.test(ip)) {
    const doubleColons = ip.split('::').length - 1;
    if (doubleColons > 1) return false;
    const groups = ip.split(':');
    if (groups.length > 8 || (doubleColons === 0 && groups.length < 3)) return false;
    const last = groups[groups.length - 1]!;
    if (last.includes('.') && !IPV4.test(last)) return false;
    if (groups.some((g, i) => g.length > 4 && !(i === groups.length - 1 && g.includes('.')))) return false;
    return prefix === undefined || (/^\d{1,3}$/.test(prefix) && Number(prefix) <= 128);
  }
  return false;
}

function IpAllowlistEditor({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const add = () => {
    const entries = draft
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!entries.length) return;
    const bad = entries.find((e) => !isValidIpRule(e));
    if (bad) return setError(`“${bad}” is not a valid IPv4/IPv6 address or CIDR range.`);
    const next = [...value];
    for (const e of entries) if (!next.includes(e)) next.push(e);
    if (next.length > API_KEY_LIMITS.maxIpRules) return setError(`At most ${API_KEY_LIMITS.maxIpRules} entries are allowed.`);
    onChange(next);
    setDraft('');
    setError(null);
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      add();
    }
  };
  return (
    <Field
      label="IP allowlist"
      htmlFor="api-key-ip"
      error={error}
      hint={`Leave empty to accept requests from any IP. Up to ${API_KEY_LIMITS.maxIpRules} IPv4/IPv6 addresses or CIDR ranges (e.g. 203.0.113.0/24). Other IPs receive 403 ip_not_allowed.`}
    >
      <div className="flex gap-2">
        <Input id="api-key-ip" value={draft} invalid={!!error} onChange={(e) => { setDraft(e.target.value); setError(null); }} onKeyDown={onKey} placeholder="203.0.113.7 or 2001:db8::/32" className="font-mono" />
        <Button type="button" variant="outline" onClick={add} disabled={!draft.trim() || value.length >= API_KEY_LIMITS.maxIpRules}>
          Add
        </Button>
      </div>
      {value.length > 0 && (
        <ul className="mt-2 flex flex-wrap gap-1.5" aria-label="Allowed IP addresses">
          {value.map((ip) => (
            <li key={ip} className="inline-flex max-w-full items-center gap-1 rounded-lg bg-ink-100 py-0.5 pl-2 pr-0.5 font-mono text-xs text-ink-700">
              <span className="break-all">{ip}</span>
              <button type="button" aria-label={`Remove ${ip}`} onClick={() => onChange(value.filter((x) => x !== ip))} className="rounded-md p-0.5 text-ink-400 hover:bg-ink-200 hover:text-ink-800">
                <X size={13} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </Field>
  );
}

function ScopeColumn({ title, scopes, selected, onToggle }: { title: string; scopes: ApiScope[]; selected: string[]; onToggle: (s: ApiScope, on: boolean) => void }) {
  const allOn = scopes.every((s) => selected.includes(s));
  return (
    <fieldset className="min-w-0">
      <div className="mb-2 flex items-center justify-between gap-2">
        <legend className="text-[11px] font-semibold uppercase tracking-wider text-ink-400">{title}</legend>
        <button type="button" className="text-xs font-medium text-brand-700 hover:underline" onClick={() => scopes.forEach((s) => onToggle(s, !allOn))}>
          {allOn ? 'Clear' : 'Select all'}
        </button>
      </div>
      <div className="space-y-2">
        {scopes.map((s) => (
          <div key={s} className="rounded-xl border border-ink-200 p-3 transition hover:border-brand-300">
            <Checkbox
              checked={selected.includes(s)}
              onChange={(v) => onToggle(s, v)}
              label={
                <span className="min-w-0">
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium text-ink-900">{API_SCOPE_INFO[s].resource}</span>
                    <span className="font-mono text-[11px] text-ink-500">{s}</span>
                  </span>
                  <span className="block text-xs text-ink-500">{API_SCOPE_INFO[s].description}</span>
                </span>
              }
            />
          </div>
        ))}
      </div>
    </fieldset>
  );
}

function KeyFormModal({ keyToEdit, onClose, onCreated }: { keyToEdit: ApiKey | null; onClose: () => void; onCreated: (key: string) => void }) {
  const qc = useQueryClient();
  const editing = !!keyToEdit;
  const [name, setName] = useState(keyToEdit?.name ?? '');
  const [scopes, setScopes] = useState<string[]>(keyToEdit?.scopes ?? ['contacts:read', 'calls:read']);
  const [expiry, setExpiry] = useState('365');
  const [ipAllowlist, setIpAllowlist] = useState<string[]>(keyToEdit?.ipAllowlist ?? []);
  const [rate, setRate] = useState(String(keyToEdit?.rateLimitPerMin ?? API_KEY_LIMITS.rateLimitDefault));
  const [error, setError] = useState<string | null>(null);

  const rateNum = Number(rate);
  const rateValid = Number.isInteger(rateNum) && rateNum >= API_KEY_LIMITS.rateLimitMin && rateNum <= API_KEY_LIMITS.rateLimitMax;

  const save = useMutation({
    mutationFn: () => {
      const common = { name: name.trim(), scopes, ipAllowlist, rateLimitPerMin: rateNum };
      return editing ? api.patch<ApiKey>(`/api-keys/${keyToEdit!.id}`, common) : api.post<{ key: string }>('/api-keys', { ...common, expiresInDays: expiry === 'never' ? null : Number(expiry) });
    },
    onSuccess: (r: any) => {
      qc.invalidateQueries({ queryKey: ['api-keys'] });
      qc.invalidateQueries({ queryKey: ['integrations'] });
      onClose();
      if (editing) toast.success('API key updated');
      else if (r?.key) onCreated(r.key);
    },
    onError: (e) => setError(errorMessage(e)),
  });

  const toggle = (s: ApiScope, on: boolean) => setScopes((cur) => (on ? (cur.includes(s) ? cur : [...cur, s]) : cur.filter((x) => x !== s)));

  return (
    <Modal
      open
      onClose={onClose}
      size="xl"
      icon={editing ? Pencil : KeyRound}
      title={editing ? `Edit “${keyToEdit!.name}”` : 'Create API key'}
      description={editing ? 'Changes apply to the next request made with this key. The key value itself does not change.' : 'Keys are scoped to this workspace and grant only the permissions you select.'}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} disabled={name.trim().length < 2 || !scopes.length || !rateValid} onClick={() => { setError(null); save.mutate(); }}>
            {editing ? 'Save changes' : 'Create key'}
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        {error && <Callout tone="red">{error}</Callout>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" required htmlFor="api-key-name">
            <Input id="api-key-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Zapier — lead sync" autoFocus />
          </Field>
          {editing ? (
            <Field label="Expires">
              <div className="flex h-10 items-center text-sm text-ink-700">{keyToEdit!.expiresAt ? fmtDate(keyToEdit!.expiresAt) : 'Never'}</div>
            </Field>
          ) : (
            <Field label="Expires" htmlFor="api-key-expiry">
              <Select id="api-key-expiry" value={expiry} onChange={(e) => setExpiry(e.target.value)}>
                <option value="30">In 30 days</option>
                <option value="90">In 90 days</option>
                <option value="365">In 1 year</option>
                <option value="730">In 2 years</option>
                <option value="never">Never</option>
              </Select>
            </Field>
          )}
        </div>
        <div>
          <div className="mb-2 text-[13px] font-medium text-ink-700">
            Scopes <span className="font-normal text-ink-500">({scopes.length} selected)</span>
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            <ScopeColumn title="Read" scopes={READ_SCOPES} selected={scopes} onToggle={toggle} />
            <ScopeColumn title="Write" scopes={WRITE_SCOPES} selected={scopes} onToggle={toggle} />
          </div>
        </div>
        <div className="grid gap-4 md:grid-cols-[1fr_220px]">
          <IpAllowlistEditor value={ipAllowlist} onChange={setIpAllowlist} />
          <Field
            label="Rate limit"
            htmlFor="api-key-rate"
            error={rateValid ? null : `Enter a whole number between ${API_KEY_LIMITS.rateLimitMin} and ${API_KEY_LIMITS.rateLimitMax}.`}
            hint="Requests per minute; exceeding returns 429 with RateLimit headers."
          >
            <div className="relative">
              <Input id="api-key-rate" type="number" inputMode="numeric" min={API_KEY_LIMITS.rateLimitMin} max={API_KEY_LIMITS.rateLimitMax} step={10} value={rate} invalid={!rateValid} onChange={(e) => setRate(e.target.value)} className="pr-16" />
              <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-ink-400">/ min</span>
            </div>
          </Field>
        </div>
      </div>
    </Modal>
  );
}

export function ApiKeysTab() {
  const { can } = useAuth();
  const canManage = can('integrations.manage');
  const qc = useQueryClient();
  const confirm = useConfirm();
  const [editing, setEditing] = useState<ApiKey | 'new' | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const keys = useQuery({ queryKey: ['api-keys'], queryFn: () => api.get<{ items: ApiKey[] }>('/api-keys') });

  const rotate = async (k: ApiKey) => {
    if (!(await confirm({ title: `Rotate “${k.name}”?`, message: 'The current key is revoked immediately and a new key with the same scopes, allowlist and rate limit is created.', confirmLabel: 'Rotate key' }))) return;
    try {
      const r = await api.post<{ key: string }>(`/api-keys/${k.id}/rotate`);
      qc.invalidateQueries({ queryKey: ['api-keys'] });
      setSecret(r.key);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const revoke = async (k: ApiKey) => {
    if (!(await confirm({ title: `Revoke “${k.name}”?`, message: 'Integrations using this key will stop working immediately. This cannot be undone.', confirmLabel: 'Revoke', tone: 'danger' }))) return;
    try {
      await api.delete(`/api-keys/${k.id}`);
      qc.invalidateQueries({ queryKey: ['api-keys'] });
      qc.invalidateQueries({ queryKey: ['integrations'] });
      toast.success('API key revoked');
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const isExpired = (k: ApiKey) => !!k.expiresAt && new Date(k.expiresAt) < new Date();
  const status = (k: ApiKey) =>
    k.revokedAt ? (
      <div>
        <Badge tone="gray">Revoked</Badge>
        <div className="mt-0.5 text-[11px] text-ink-400">{fmtDate(k.revokedAt)}</div>
      </div>
    ) : isExpired(k) ? (
      <Badge tone="red">Expired</Badge>
    ) : (
      <Badge tone="green" dot>
        Active
      </Badge>
    );

  return (
    <Card padded={false}>
      <div className="p-5 pb-3">
        <CardHeader
          icon={KeyRound}
          title="API keys"
          description={<>Authenticate requests to the public API with <code className="break-all font-mono text-xs">Authorization: Bearer vp_live_…</code></>}
          actions={
            canManage && (
              <Button icon={Plus} onClick={() => setEditing('new')}>
                Create key
              </Button>
            )
          }
        />
        <Callout tone="blue">Keys are shown once at creation and stored only as a SHA-256 hash. Never embed keys in browser or mobile code.</Callout>
      </div>
      {keys.error ? (
        <ErrorState error={keys.error} onRetry={() => keys.refetch()} />
      ) : (
        <DataTable
          rows={keys.data?.items}
          loading={keys.isLoading}
          rowKey={(k) => k.id}
          empty={<EmptyState icon={KeyRound} title="No API keys" description="Create a key to connect Zapier, your CRM or custom code." />}
          columns={[
            {
              key: 'name',
              header: 'Name',
              cell: (k) => (
                <div className={k.revokedAt ? 'opacity-60' : undefined}>
                  <div className="font-medium text-ink-900">{k.name}</div>
                  <div className="font-mono text-xs text-ink-400">{k.prefix}••••••••</div>
                  <div className="text-[11px] text-ink-400">Created {fmtDate(k.createdAt)}</div>
                </div>
              ),
            },
            {
              key: 'scopes',
              header: 'Scopes',
              cell: (k) => (
                <div className="flex max-w-xs flex-wrap gap-1">
                  {k.scopes.map((s) => (
                    <span key={s} title={API_SCOPE_INFO[s as ApiScope]?.description} className={`rounded-md px-1.5 py-0.5 font-mono text-[11px] ${s.endsWith(':write') ? 'bg-amber-50 text-amber-800' : 'bg-brand-50 text-brand-700'}`}>
                      {s}
                    </span>
                  ))}
                </div>
              ),
            },
            {
              key: 'access',
              header: 'Access',
              cell: (k) => (
                <div className="space-y-1 text-xs">
                  <div className="flex items-start gap-1.5 text-ink-600">
                    <Globe2 size={13} className="mt-0.5 shrink-0 text-ink-400" aria-hidden />
                    {k.ipAllowlist?.length ? (
                      <span className="max-w-[200px] break-all font-mono" title={k.ipAllowlist.join(', ')}>
                        {k.ipAllowlist.slice(0, 2).join(', ')}
                        {k.ipAllowlist.length > 2 && <span className="font-sans text-ink-400"> +{k.ipAllowlist.length - 2} more</span>}
                      </span>
                    ) : (
                      <span>Any IP</span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 text-ink-600">
                    <Gauge size={13} className="shrink-0 text-ink-400" aria-hidden />
                    <span>{(k.rateLimitPerMin ?? API_KEY_LIMITS.rateLimitDefault).toLocaleString()} req/min</span>
                  </div>
                </div>
              ),
            },
            { key: 'status', header: 'Status', cell: status },
            { key: 'used', header: 'Last used', cell: (k) => (k.lastUsedAt ? <span title={fmtDate(k.lastUsedAt)}>{fmtRelative(k.lastUsedAt)}</span> : <span className="text-ink-400">Never</span>) },
            { key: 'expires', header: 'Expires', cell: (k) => (k.expiresAt ? <span className={isExpired(k) ? 'text-red-600' : undefined}>{fmtDate(k.expiresAt)}</span> : 'Never') },
            {
              key: 'actions',
              header: <span className="sr-only">Actions</span>,
              align: 'right',
              cell: (k) =>
                canManage && !k.revokedAt ? (
                  <div className="flex justify-end gap-1">
                    <IconButton icon={Pencil} label={`Edit ${k.name}`} size="sm" onClick={() => setEditing(k)} />
                    <IconButton icon={RefreshCw} label={`Rotate ${k.name}`} size="sm" onClick={() => rotate(k)} />
                    <IconButton icon={Trash2} label={`Revoke ${k.name}`} size="sm" className="hover:!text-red-600" onClick={() => revoke(k)} />
                  </div>
                ) : null,
            },
          ]}
        />
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-ink-100 px-5 py-3 text-xs text-ink-500">
        <span className="inline-flex items-center gap-1.5">
          <Shield size={13} aria-hidden /> Requests from IPs outside a key’s allowlist are rejected with 403.
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Gauge size={13} aria-hidden /> Default limit {API_KEY_LIMITS.rateLimitDefault} req/min per key.
        </span>
      </div>
      {editing && <KeyFormModal keyToEdit={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onCreated={setSecret} />}
      <SecretOnceModal open={!!secret} onClose={() => setSecret(null)} title="Your new API key" secret={secret} description="Store it in your secrets manager or integration settings." />
    </Card>
  );
}
