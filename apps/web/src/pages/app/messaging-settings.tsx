import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Activity, FlaskConical, Link2, PlugZap, Send, Unplug, Webhook } from 'lucide-react';
import { toast } from 'sonner';
import { api, errorMessage } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { fmtRelative } from '../../lib/format';
import { Badge, Button, Callout, Card, CardHeader, CopyButton, ErrorState, Field, Input, Segmented, Select, Skeleton, StatRow, StatusBadge, useConfirm } from '../../components/ui';
import { invalidateMessaging, PROVIDER_LABEL, useWaConnection, useWaTemplates, type WaConnection } from './messaging-shared';

type Provider = 'sandbox' | 'meta' | 'twilio';

function ConnectForm({ data, onDone }: { data: WaConnection; onDone?: () => void }) {
  const qc = useQueryClient();
  const current = data.connection;
  const [provider, setProvider] = useState<Provider>(current?.provider ?? 'sandbox');
  const [displayNumber, setDisplay] = useState(current?.displayNumber ?? '+1 555 0100');
  const [phoneNumberId, setPhoneId] = useState(current?.phoneNumberId ?? '');
  const [businessAccountId, setWaba] = useState(current?.businessAccountId ?? '');
  const [accessToken, setToken] = useState('');
  const [appSecret, setAppSecret] = useState('');
  const [fromNumber, setFrom] = useState(current?.fromNumber ?? '');

  const save = useMutation({
    mutationFn: () =>
      api.post('/whatsapp/connection', provider === 'sandbox' ? { provider, displayNumber } : provider === 'meta' ? { provider, phoneNumberId, businessAccountId, accessToken, displayNumber, ...(appSecret ? { appSecret } : {}) } : { provider, fromNumber }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['wa-connection'] });
      qc.invalidateQueries({ queryKey: ['wa-templates'] });
      toast.success(provider === 'sandbox' ? 'Sandbox connected — messages will be simulated' : `${PROVIDER_LABEL[provider]} connected`);
      setToken('');
      setAppSecret('');
      onDone?.();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const valid = provider === 'sandbox' ? true : provider === 'meta' ? phoneNumberId.length >= 5 && businessAccountId.length >= 5 && accessToken.length >= 20 : /^\+[1-9]\d{6,14}$/.test(fromNumber);

  return (
    <div className="space-y-4">
      <Segmented
        value={provider}
        onChange={setProvider}
        options={[
          { value: 'sandbox', label: 'Sandbox' },
          { value: 'meta', label: 'Meta Cloud API' },
          { value: 'twilio', label: 'Twilio' },
        ]}
      />
      {provider === 'sandbox' && (
        <>
          <Callout tone="amber" icon={FlaskConical} title="Simulated delivery">
            The sandbox never sends real WhatsApp messages. Statuses progress sent → delivered → read automatically, templates are auto-approved, and you can simulate replies from the inbox.
          </Callout>
          <Field label="Display number" hint="Shown in the UI only">
            <Input value={displayNumber} onChange={(e) => setDisplay(e.target.value)} maxLength={32} />
          </Field>
        </>
      )}
      {provider === 'meta' && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Phone number ID" required hint="WhatsApp Manager → API setup">
            <Input value={phoneNumberId} onChange={(e) => setPhoneId(e.target.value.trim())} placeholder="109876543210987" />
          </Field>
          <Field label="WhatsApp Business Account ID" required>
            <Input value={businessAccountId} onChange={(e) => setWaba(e.target.value.trim())} placeholder="2222333344445555" />
          </Field>
          <Field label="Permanent access token" required hint={current?.tokenHint ? `Current token ${current.tokenHint} — paste again to update` : 'System-user token with whatsapp_business_messaging'} className="sm:col-span-2">
            <Input type="password" autoComplete="off" value={accessToken} onChange={(e) => setToken(e.target.value)} placeholder="EAAG…" />
          </Field>
          <Field label="Display number">
            <Input value={displayNumber} onChange={(e) => setDisplay(e.target.value)} placeholder="+1 415 555 0100" maxLength={32} />
          </Field>
          <Field label="App secret (optional)" hint={data.available.platformMetaAppSecret ? 'Platform secret is configured — only needed for your own Meta app' : 'Needed to verify webhook signatures from your Meta app'}>
            <Input type="password" autoComplete="off" value={appSecret} onChange={(e) => setAppSecret(e.target.value)} />
          </Field>
        </div>
      )}
      {provider === 'twilio' && (
        <>
          {!data.available.twilioCredentials && (
            <Callout tone="amber" title="Twilio credentials required">
              Add your Twilio Account SID and Auth Token under Integrations → Providers first.
            </Callout>
          )}
          <Field label="WhatsApp sender number" required hint="A Twilio number enabled for WhatsApp, in E.164 format">
            <Input value={fromNumber} onChange={(e) => setFrom(e.target.value.trim())} placeholder="+14155550100" />
          </Field>
        </>
      )}
      <div className="flex justify-end">
        <Button icon={PlugZap} loading={save.isPending} disabled={!valid} onClick={() => save.mutate()}>
          {current ? 'Save connection' : 'Connect'}
        </Button>
      </div>
    </div>
  );
}

function TestSend() {
  const qc = useQueryClient();
  const templates = useWaTemplates();
  const approved = (templates.data?.items ?? []).filter((t) => t.status === 'approved');
  const [to, setTo] = useState('');
  const [templateId, setTemplateId] = useState('');
  const tpl = approved.find((t) => t.id === templateId);
  const [vars, setVars] = useState<string[]>([]);
  const send = useMutation({
    mutationFn: () => api.post<{ simulated: boolean }>('/messages', { to, templateId, templateVars: Array.from({ length: tpl?.variableCount ?? 0 }, (_, i) => vars[i] || `test${i + 1}`) }),
    onSuccess: (m) => {
      invalidateMessaging(qc);
      toast.success(m.simulated ? 'Test queued (simulated — no real message is sent)' : 'Test message queued');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
      <Field label="To">
        <Input value={to} onChange={(e) => setTo(e.target.value.trim())} placeholder="+14155550123" />
      </Field>
      <Field label="Template">
        <Select value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
          <option value="">Choose…</option>
          {approved.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </Select>
      </Field>
      <Button icon={Send} loading={send.isPending} disabled={!/^\+[1-9]\d{6,14}$/.test(to) || !tpl} onClick={() => send.mutate()}>
        Send test
      </Button>
      {tpl && tpl.variableCount > 0 && (
        <div className="grid gap-2 sm:col-span-3 sm:grid-cols-3">
          {Array.from({ length: tpl.variableCount }, (_, i) => (
            <Input key={i} value={vars[i] ?? ''} onChange={(e) => setVars((v) => Object.assign([...v], { [i]: e.target.value }))} placeholder={`{{${i + 1}}}`} aria-label={`Variable ${i + 1}`} />
          ))}
        </div>
      )}
    </div>
  );
}

function UrlRow({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-500">{label}</div>
      <div className="flex items-center gap-2 rounded-xl bg-ink-50 px-3 py-2">
        <code className="min-w-0 flex-1 break-all text-xs text-ink-800">{value}</code>
        <CopyButton text={value} size="xs" />
      </div>
    </div>
  );
}

export function SettingsTab() {
  const { can } = useAuth();
  const manage = can('integrations.manage');
  const qc = useQueryClient();
  const confirm = useConfirm();
  const conn = useWaConnection();
  const [editing, setEditing] = useState(false);
  const test = useMutation({
    mutationFn: () => api.post<{ ok: boolean; message: string }>('/whatsapp/connection/test', {}),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['wa-connection'] });
      if (r.ok) toast.success(r.message);
      else toast.error(r.message);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const disconnect = useMutation({
    mutationFn: () => api.delete('/whatsapp/connection'),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['wa-connection'] });
      toast.success('WhatsApp disconnected');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (conn.isLoading) return <Skeleton className="h-72" />;
  if (conn.error || !conn.data) return <ErrorState error={conn.error} onRetry={() => conn.refetch()} />;
  const d = conn.data;
  const c = d.connection;

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <Card>
        <CardHeader
          icon={Link2}
          title="Connection"
          description="Choose how VoxPilot sends and receives WhatsApp messages."
          actions={c ? <Badge tone={c.mode === 'sandbox' ? 'amber' : 'green'}>{c.mode === 'sandbox' ? 'Sandbox' : 'Live'}</Badge> : null}
        />
        {c && !editing ? (
          <div className="space-y-4">
            <div className="divide-y divide-ink-100 rounded-xl border border-ink-200 px-3">
              <StatRow label="Provider" value={PROVIDER_LABEL[c.provider]} />
              <StatRow label="Status" value={<StatusBadge status={c.status === 'connected' ? 'active' : c.status === 'error' ? 'failed' : c.status} label={c.status === 'connected' ? 'Connected' : undefined} />} />
              <StatRow label="Number" value={c.displayNumber || c.fromNumber || '—'} />
              {c.phoneNumberId && <StatRow label="Phone number ID" value={<span className="break-all font-mono text-xs">{c.phoneNumberId}</span>} />}
              {c.businessAccountId && <StatRow label="WABA ID" value={<span className="break-all font-mono text-xs">{c.businessAccountId}</span>} />}
              {c.tokenHint && <StatRow label="Access token" value={<span className="font-mono text-xs">{c.tokenHint}</span>} />}
              {c.lastSyncAt && <StatRow label="Last template sync" value={fmtRelative(c.lastSyncAt)} />}
            </div>
            {c.lastError && (
              <Callout tone="red" title="Last error">
                {c.lastError}
              </Callout>
            )}
            {c.mode === 'sandbox' && (
              <Callout tone="amber" icon={FlaskConical} title="Sandbox mode">
                No real messages are sent. Connect Meta or Twilio to go live.
              </Callout>
            )}
            {manage && (
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" icon={Activity} loading={test.isPending} onClick={() => test.mutate()}>
                  Test connection
                </Button>
                <Button variant="outline" onClick={() => setEditing(true)}>
                  Change provider
                </Button>
                <Button
                  variant="ghost"
                  icon={Unplug}
                  className="text-red-600"
                  loading={disconnect.isPending}
                  onClick={async () => {
                    if (await confirm({ title: 'Disconnect WhatsApp?', message: 'Queued messages will fail and workflows using WhatsApp will stop sending. Message history is kept.', confirmLabel: 'Disconnect', tone: 'danger' })) disconnect.mutate();
                  }}
                >
                  Disconnect
                </Button>
              </div>
            )}
          </div>
        ) : manage ? (
          <>
            <ConnectForm data={d} onDone={() => setEditing(false)} />
            {editing && (
              <Button variant="ghost" size="sm" className="mt-2" onClick={() => setEditing(false)}>
                Cancel
              </Button>
            )}
          </>
        ) : (
          <p className="text-sm text-ink-500">WhatsApp isn’t connected. Ask an admin to connect it.</p>
        )}
      </Card>

      <div className="space-y-5">
        <Card>
          <CardHeader icon={Webhook} title="Webhooks" description="Paste these into your provider so replies and delivery receipts reach VoxPilot." />
          <div className="space-y-3">
            <UrlRow label="Meta callback URL" value={d.webhooks.metaUrl} />
            {d.webhooks.verifyToken ? (
              <UrlRow label="Meta verify token" value={d.webhooks.verifyToken} />
            ) : (
              <p className="text-xs text-ink-500">A verify token is generated when you connect.</p>
            )}
            <p className="text-xs text-ink-500">In Meta: App → WhatsApp → Configuration → subscribe to the <code>messages</code> field. Requests are verified with X-Hub-Signature-256.</p>
            <UrlRow label="Twilio incoming message & status callback URL" value={d.webhooks.twilioUrl} />
            <p className="text-xs text-ink-500">In Twilio: set this as the WhatsApp sender’s “When a message comes in” URL. Requests are verified with X-Twilio-Signature.</p>
          </div>
        </Card>
        {c && can('messaging.send') && (
          <Card>
            <CardHeader icon={Send} title="Send a test" description={c.mode === 'sandbox' ? 'Simulated — appears in the inbox but is not delivered.' : 'Sends a real WhatsApp template message.'} />
            <TestSend />
          </Card>
        )}
      </div>
    </div>
  );
}
