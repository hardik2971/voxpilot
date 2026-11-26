import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Activity, KeyRound, Link2, Plus, Power, RotateCw, Stethoscope, Trash2 } from 'lucide-react';
import { api, errorMessage } from '../../lib/api';
import { fmtRelative, formatNumber, formatPercent, titleCase } from '../../lib/format';
import { Badge, Button, Callout, Card, CardHeader, CopyButton, DataTable, Dropdown, EmptyState, ErrorState, Field, IconButton, Input, Modal, PageHeader, Progress, Select, StatusBadge, Switch, useConfirm } from '../../components/ui';
import { MoreHorizontal } from 'lucide-react';
import { PROVIDER_SECRET_KEYS } from '@voxpilot/shared';
import { ReadOnlyNote, TableCard, useIsSuper } from './admin-shared';

const SECRET_FIELDS: Record<string, { key: string; label: string }[]> = {
  twilio: [{ key: 'accountSid', label: 'Account SID' }, { key: 'authToken', label: 'Auth Token' }],
  plivo: [{ key: 'authId', label: 'Auth ID' }, { key: 'authToken', label: 'Auth Token' }],
  elevenlabs: [{ key: 'apiKey', label: 'API key' }],
  openai: [{ key: 'apiKey', label: 'API key' }, { key: 'sipWebhookSecret', label: 'Realtime SIP webhook secret (whsec_…, optional)' }],
  google: [{ key: 'clientId', label: 'OAuth client ID' }, { key: 'clientSecret', label: 'OAuth client secret' }],
  whatsapp_meta: [{ key: 'appSecret', label: 'Meta app secret' }, { key: 'verifyToken', label: 'Webhook verify token' }],
  stripe: [{ key: 'secretKey', label: 'Secret key' }, { key: 'webhookSecret', label: 'Webhook signing secret' }],
  razorpay: [{ key: 'keyId', label: 'Key ID' }, { key: 'keySecret', label: 'Key secret' }, { key: 'webhookSecret', label: 'Webhook secret' }],
  paypal: [{ key: 'clientId', label: 'Client ID' }, { key: 'clientSecret', label: 'Client secret' }, { key: 'webhookId', label: 'Webhook ID' }],
};
/** Non-secret configuration stored in publicConfig. */
const PUBLIC_FIELDS: Record<string, { key: string; label: string; hint: string }[]> = {
  openai: [{ key: 'projectId', label: 'OpenAI project ID', hint: 'proj_… — used for sip:<project>@sip.api.openai.com' }],
};
const KIND: Record<string, string> = { twilio: 'Telephony', plivo: 'Telephony', elevenlabs: 'Voice', openai: 'LLM & Realtime', google: 'Google OAuth', whatsapp_meta: 'WhatsApp Cloud API', stripe: 'Payments', razorpay: 'Payments', paypal: 'Payments' };
const PROVIDER_LABEL: Record<string, string> = { openai: 'OpenAI', google: 'Google Workspace', whatsapp_meta: 'WhatsApp (Meta)', paypal: 'PayPal', elevenlabs: 'ElevenLabs' };
const providerLabel = (p: string) => PROVIDER_LABEL[p] ?? titleCase(p);
const isRequired = (provider: string, key: string) => PROVIDER_SECRET_KEYS[provider]?.required.includes(key) ?? true;
const MODE_HINT: Record<string, string> = {
  stripe: 'Use sk_test_… keys in test mode and sk_live_… in live mode.',
  paypal: 'Test mode uses the PayPal sandbox API; live mode uses api-m.paypal.com.',
  razorpay: 'rzp_test_… keys for test mode, rzp_live_… for live.',
};

export default function AdminProviders() {
  const isSuper = useIsSuper();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['admin-providers'], queryFn: () => api.get('/admin/providers') });
  const pool = useQuery({ queryKey: ['admin-key-pool'], queryFn: () => api.get('/admin/key-pool') });
  const [adding, setAdding] = useState(false);
  const [rotating, setRotating] = useState<any>(null);
  const [f, setF] = useState<{ provider: string; label: string; mode: string; secrets: Record<string, string>; publicConfig: Record<string, string>; maxConcurrency: number; isPool: boolean }>({ provider: 'twilio', label: '', mode: 'test', secrets: {}, publicConfig: {}, maxConcurrency: 10, isPool: false });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['admin-providers'] });
    qc.invalidateQueries({ queryKey: ['admin-key-pool'] });
  };

  const create = useMutation({
    mutationFn: () => api.post('/admin/providers', { ...f, secrets: Object.fromEntries(Object.entries(f.secrets).filter(([, v]) => v.trim())), publicConfig: Object.fromEntries(Object.entries(f.publicConfig).filter(([, v]) => v.trim())) }),
    onSuccess: () => {
      toast.success('Provider added. Secrets are encrypted and will not be shown again.');
      setAdding(false);
      refresh();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const patch = useMutation({
    mutationFn: ({ id, body }: { id: string; body: any }) => api.patch(`/admin/providers/${id}`, body),
    onSuccess: () => {
      toast.success('Provider updated');
      setRotating(null);
      refresh();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const health = useMutation({
    mutationFn: (id: string) => api.post(`/admin/providers/${id}/health`),
    onSuccess: (r: any) => {
      r.ok ? toast.success(`Healthy — ${r.message}`) : toast.error(`Unhealthy — ${r.message}`);
      refresh();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const remove = useMutation({ mutationFn: (id: string) => api.delete(`/admin/providers/${id}`), onSuccess: () => { toast.success('Provider removed'); refresh(); } });

  const origin = window.location.origin;
  const hooks = [
    ['Twilio voice (answer URL)', `${origin}/api/v1/webhooks/twilio/voice`],
    ['Twilio status callback', `${origin}/api/v1/webhooks/twilio/status`],
    ['Twilio recording callback', `${origin}/api/v1/webhooks/twilio/recording`],
    ['Plivo status callback', `${origin}/api/v1/webhooks/plivo/status`],
    ['OpenAI Realtime SIP webhook', `${origin}/api/v1/webhooks/openai/sip`],
    ['WhatsApp Cloud API webhook (Meta)', `${origin}/api/v1/webhooks/whatsapp/meta`],
    ['Google OAuth redirect URI', `${origin}/api/v1/oauth/google/callback`],
    ...['stripe', 'razorpay', 'paypal'].map((p) => [`${providerLabel(p)} payment webhook`, `${origin}/api/v1/webhooks/payments/${p}`]),
  ];
  const envEntries = Object.entries(data?.env ?? {}) as [string, boolean][];

  return (
    <div>
      <PageHeader
        title="Providers & Keys"
        description="Platform-managed credentials for telephony, voice, LLM and payment gateways. Secrets are AES-256-GCM encrypted and never returned to the browser."
        actions={isSuper ? <Button icon={Plus} onClick={() => { setF({ provider: 'twilio', label: '', mode: 'test', secrets: {}, publicConfig: {}, maxConcurrency: 10, isPool: false }); setAdding(true); }}>Add provider</Button> : <ReadOnlyNote />}
      />
      {data && (
        <div className="mb-6 grid gap-4 lg:grid-cols-3">
          <Card className="lg:col-span-2">
            <CardHeader title="Environment configuration" description="Credentials supplied through .env (used when no account below is active)." icon={KeyRound} />
            <div className="flex flex-wrap gap-2">
              {envEntries.map(([k, v]) => (
                <Badge key={k} tone={v ? 'green' : 'gray'} dot>{titleCase(k)} {v ? 'set' : 'not set'}</Badge>
              ))}
            </div>
            <div className="mt-4 flex flex-wrap gap-2">
              <Badge tone={data.simulator ? 'amber' : 'green'}>{data.simulator ? 'Call simulator active when no telephony credentials' : 'Simulator disabled'}</Badge>
              <Badge tone={data.sandboxPayments ? 'blue' : 'green'}>{data.sandboxPayments ? 'Sandbox payments enabled' : 'Sandbox payments disabled'}</Badge>
            </div>
          </Card>
          <Card>
            <CardHeader title="ElevenLabs key pool" icon={Activity} />
            {pool.data && (
              <>
                <div className="flex items-end justify-between">
                  <div><div className="font-display text-2xl font-bold">{formatNumber(pool.data.load)} / {formatNumber(pool.data.capacity)}</div><div className="text-xs text-ink-500">concurrent slots in use</div></div>
                  <span className="text-sm font-semibold text-brand-700">{formatPercent(pool.data.utilization)}</span>
                </div>
                <Progress className="mt-3" value={pool.data.utilization} tone={pool.data.utilization > 0.85 ? 'red' : pool.data.utilization > 0.6 ? 'amber' : 'brand'} />
                <div className="mt-4 space-y-3">
                  {pool.data.items.length === 0 && <p className="text-sm text-ink-500">No ElevenLabs keys. Add one with “Use in key pool” to load-balance voice traffic.</p>}
                  {pool.data.items.map((k: any) => (
                    <div key={k.id}>
                      <div className="mb-1 flex justify-between text-xs"><span className="font-medium text-ink-700">{k.label} <span className="text-ink-400">{k.secretHint}</span></span><span>{k.currentLoad}/{k.maxConcurrency}</span></div>
                      <Progress size="sm" value={k.maxConcurrency ? k.currentLoad / k.maxConcurrency : 0} />
                    </div>
                  ))}
                </div>
              </>
            )}
          </Card>
        </div>
      )}

      <TableCard>
        {error ? <ErrorState error={error} onRetry={refetch} /> : (
          <DataTable
            rows={data?.items}
            loading={isLoading}
            rowKey={(r: any) => r.id}
            empty={<EmptyState icon={KeyRound} title="No platform provider accounts" description="Add Twilio, ElevenLabs, OpenAI or a payment gateway. Until then the platform runs on .env credentials or built-in simulators." />}
            columns={[
              { key: 'p', header: 'Provider', cell: (p) => <div><div className="font-semibold text-ink-900">{providerLabel(p.provider)}</div><div className="text-xs text-ink-500">{KIND[p.provider] ?? 'Other'}</div></div> },
              { key: 'label', header: 'Label', cell: (p) => <div><div className="text-ink-800">{p.label}</div><div className="font-mono text-xs text-ink-400">{p.secretHint}</div>{Object.entries(p.publicConfig ?? {}).map(([k, v]) => <div key={k} className="font-mono text-[11px] text-ink-500">{k}: {String(v)}</div>)}</div> },
              { key: 'mode', header: 'Mode', cell: (p) => <Badge tone={p.mode === 'live' ? 'green' : 'blue'}>{p.mode}</Badge> },
              { key: 'status', header: 'Status', cell: (p) => <StatusBadge status={p.status} /> },
              { key: 'pool', header: 'Pool', cell: (p) => (p.isPool ? <Badge tone="brand">Pool</Badge> : '—') },
              { key: 'load', header: 'Load', align: 'right', cell: (p) => `${p.currentLoad}/${p.maxConcurrency}` },
              { key: 'health', header: 'Last health check', cell: (p) => p.lastHealthCheckAt ? <div><StatusBadge status={p.lastHealthStatus} /><div className="mt-0.5 text-xs text-ink-500">{fmtRelative(p.lastHealthCheckAt)}</div>{p.lastError && <div className="max-w-[220px] truncate text-xs text-red-600" title={p.lastError}>{p.lastError}</div>}</div> : <span className="text-xs text-ink-400">Never</span> },
              { key: 'act', header: '', align: 'right', cell: (p) => (
                <div className="flex justify-end gap-1">
                  <Button size="xs" variant="outline" icon={Stethoscope} loading={health.isPending && health.variables === p.id} onClick={() => health.mutate(p.id)}>Check</Button>
                  {isSuper && (
                    <Dropdown
                      trigger={<IconButton icon={MoreHorizontal} label="More actions" size="sm" />}
                      items={[
                        { label: p.status === 'disabled' ? 'Enable' : 'Disable', icon: Power, onClick: () => patch.mutate({ id: p.id, body: { status: p.status === 'disabled' ? 'active' : 'disabled' } }) },
                        { label: PUBLIC_FIELDS[p.provider] ? 'Rotate secret / settings' : 'Rotate secret', icon: RotateCw, onClick: () => { setRotating(p); setF((x) => ({ ...x, secrets: {}, publicConfig: { ...(p.publicConfig ?? {}) } })); } },
                        { divider: true, label: '' },
                        { label: 'Delete', icon: Trash2, danger: true, onClick: async () => (await confirm({ title: `Delete ${p.label}?`, message: 'Traffic will fall back to other accounts or .env credentials.', tone: 'danger', confirmLabel: 'Delete' })) && remove.mutate(p.id) },
                      ]}
                    />
                  )}
                </div>
              ) },
            ]}
          />
        )}
      </TableCard>

      <Card className="mt-6">
        <CardHeader title="Webhook URLs" description="Configure these public HTTPS endpoints in each provider console. Every request is signature-verified." icon={Link2} />
        <div className="divide-y divide-ink-100">
          {hooks.map(([label, url]) => (
            <div key={url} className="flex flex-wrap items-center gap-3 py-2.5">
              <span className="w-full shrink-0 text-sm text-ink-600 sm:w-56">{label}</span>
              <code className="min-w-0 flex-1 truncate rounded-lg bg-ink-50 px-2.5 py-1.5 font-mono text-xs text-ink-800">{url}</code>
              <CopyButton text={url!} size="xs" />
            </div>
          ))}
        </div>
      </Card>

      <Modal open={adding} onClose={() => setAdding(false)} size="lg" title="Add provider account" description="Credentials are encrypted at rest. They cannot be viewed after saving — only rotated." icon={KeyRound}
        footer={<><Button variant="outline" onClick={() => setAdding(false)}>Cancel</Button><Button loading={create.isPending} disabled={!f.label || SECRET_FIELDS[f.provider]!.some((s) => isRequired(f.provider, s.key) && !f.secrets[s.key]?.trim())} onClick={() => create.mutate()}>Save provider</Button></>}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Provider">
            <Select value={f.provider} onChange={(e) => setF({ ...f, provider: e.target.value, secrets: {}, publicConfig: {} })}>
              {Object.keys(SECRET_FIELDS).map((p) => <option key={p} value={p}>{providerLabel(p)} · {KIND[p]}</option>)}
            </Select>
          </Field>
          <Field label="Label" required><Input value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} placeholder="Primary production account" /></Field>
          <Field label="Mode">
            <Select value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value })}><option value="test">Test / sandbox</option><option value="live">Live</option></Select>
          </Field>
          <Field label="Max concurrency" hint="Concurrent calls/requests this key may serve"><Input type="number" min={1} value={f.maxConcurrency} onChange={(e) => setF({ ...f, maxConcurrency: Number(e.target.value) })} /></Field>
          {MODE_HINT[f.provider] && <p className="-mt-2 text-xs text-ink-500 sm:col-span-2">{MODE_HINT[f.provider]}</p>}
          {SECRET_FIELDS[f.provider]!.map((s) => (
            <Field key={s.key} label={s.label} required={isRequired(f.provider, s.key)} className="sm:col-span-2">
              <Input type="password" autoComplete="off" value={f.secrets[s.key] ?? ''} onChange={(e) => setF({ ...f, secrets: { ...f.secrets, [s.key]: e.target.value } })} />
            </Field>
          ))}
          {(PUBLIC_FIELDS[f.provider] ?? []).map((pf) => (
            <Field key={pf.key} label={pf.label} hint={pf.hint} className="sm:col-span-2">
              <Input autoComplete="off" value={f.publicConfig[pf.key] ?? ''} onChange={(e) => setF({ ...f, publicConfig: { ...f.publicConfig, [pf.key]: e.target.value } })} />
            </Field>
          ))}
          {KIND[f.provider] === 'Payments' && <div className="sm:col-span-2"><Callout tone="amber">Add the webhook secret / ID and register the payment webhook URL below — payments are only confirmed by verified webhooks.</Callout></div>}
          {f.provider === 'elevenlabs' && <div className="sm:col-span-2"><Switch checked={f.isPool} onChange={(v) => setF({ ...f, isPool: v })} label="Use in key pool" description="Load-balance voice traffic across pooled keys (only where your ElevenLabs terms permit multiple keys)." /></div>}
          <div className="sm:col-span-2"><Callout tone="blue">Run a health check after saving to validate the credentials against the provider API.</Callout></div>
        </div>
      </Modal>

      <Modal open={!!rotating} onClose={() => setRotating(null)} title={`Rotate secret · ${rotating?.label ?? ''}`} icon={RotateCw}
        footer={<><Button variant="outline" onClick={() => setRotating(null)}>Cancel</Button><Button loading={patch.isPending} disabled={!Object.values(f.secrets).some(Boolean) && !PUBLIC_FIELDS[rotating?.provider ?? '']} onClick={() => patch.mutate({ id: rotating.id, body: { secrets: Object.fromEntries(Object.entries(f.secrets).filter(([, v]) => v.trim())), ...(PUBLIC_FIELDS[rotating.provider] ? { publicConfig: Object.fromEntries(Object.entries(f.publicConfig).filter(([, v]) => v.trim())) } : {}) } })}>Rotate</Button></>}>
        <div className="space-y-4">
          {rotating && SECRET_FIELDS[rotating.provider]?.map((s) => (
            <Field key={s.key} label={s.label}><Input type="password" autoComplete="off" value={f.secrets[s.key] ?? ''} onChange={(e) => setF({ ...f, secrets: { ...f.secrets, [s.key]: e.target.value } })} /></Field>
          ))}
          {rotating && (PUBLIC_FIELDS[rotating.provider] ?? []).map((pf) => (
            <Field key={pf.key} label={pf.label} hint={pf.hint}><Input autoComplete="off" value={f.publicConfig[pf.key] ?? ''} onChange={(e) => setF({ ...f, publicConfig: { ...f.publicConfig, [pf.key]: e.target.value } })} /></Field>
          ))}
          <p className="text-xs text-ink-500">All fields replace the stored secret set — fill every value the provider requires (optional fields left empty are removed).</p>
        </div>
      </Modal>
    </div>
  );
}
