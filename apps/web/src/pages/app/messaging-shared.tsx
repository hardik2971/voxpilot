import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, Bot, Check, CheckCheck, Clock, FlaskConical, Lock, MessageSquareText, Send, ShieldOff, Timer, Workflow } from 'lucide-react';
import { toast } from 'sonner';
import { renderTemplateBody } from '@voxpilot/shared';
import { api, errorMessage } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { cn, fmtDateTime, fmtTime } from '../../lib/format';
import { Badge, Button, Callout, EmptyState, ErrorState, Input, Segmented, Select, Skeleton, Spinner, Textarea } from '../../components/ui';

// ------------------------------------------------------------------ Types

export interface WaMessage {
  id: string;
  direction: 'inbound' | 'outbound';
  contactId: string | null;
  to: string;
  from: string | null;
  body: string;
  templateId: string | null;
  templateVars: string[];
  status: 'queued' | 'sent' | 'delivered' | 'read' | 'failed' | 'received';
  provider: string;
  simulated: boolean;
  error: string | null;
  source: string;
  createdAt: string;
}

export interface WaTemplate {
  id: string;
  name: string;
  language: string;
  category: 'UTILITY' | 'MARKETING' | 'AUTHENTICATION';
  body: string;
  headerText: string | null;
  footerText: string | null;
  buttons: { type: string; text: string; value?: string }[];
  status: 'draft' | 'pending' | 'approved' | 'rejected';
  rejectionReason: string | null;
  variableCount: number;
  contentSid: string | null;
  providerTemplateId: string | null;
  updatedAt: string;
}

export interface WaConversation {
  contactId: string;
  firstName: string;
  lastName: string;
  phone: string;
  company: string | null;
  messageId: string;
  body: string;
  direction: 'inbound' | 'outbound';
  status: WaMessage['status'];
  provider: string;
  lastMessageAt: string;
  unread: number;
  lastInboundAt: string | null;
  windowOpen: boolean;
}

export interface WaThread {
  contact: { id: string; firstName: string; lastName: string; phone: string; company: string | null; consentStatus: string; archived: boolean };
  messages: WaMessage[];
  window: { open: boolean; lastInboundAt: string | null; expiresAt: string | null; hours: number };
  blocked: string | null;
  unread: number;
}

export interface WaConnection {
  connected: boolean;
  connection: {
    id: string;
    provider: 'meta' | 'twilio' | 'sandbox';
    mode: 'live' | 'sandbox';
    status: string;
    accountLabel: string;
    displayNumber: string;
    phoneNumberId: string | null;
    businessAccountId: string | null;
    fromNumber: string | null;
    tokenHint: string | null;
    hasAppSecret: boolean;
    lastSyncAt: string | null;
    lastError: string | null;
    updatedAt: string;
  } | null;
  webhooks: { metaUrl: string; twilioUrl: string; verifyToken: string | null };
  available: { twilioCredentials: boolean; platformMetaAppSecret: boolean; platformVerifyToken: boolean };
  windowHours: number;
}

export const PROVIDER_LABEL: Record<string, string> = { meta: 'Meta Cloud API', twilio: 'Twilio WhatsApp', sandbox: 'Sandbox (simulated)', simulator: 'Sandbox' };

// ------------------------------------------------------------------ Queries

export function useWaConnection() {
  return useQuery({ queryKey: ['wa-connection'], queryFn: () => api.get<WaConnection>('/whatsapp/connection'), staleTime: 15_000 });
}

export function useWaTemplates(enabled = true) {
  return useQuery({ queryKey: ['wa-templates'], queryFn: () => api.get<{ items: WaTemplate[] }>('/whatsapp/templates'), enabled, staleTime: 10_000 });
}

export function invalidateMessaging(qc: ReturnType<typeof useQueryClient>, contactId?: string | null) {
  qc.invalidateQueries({ queryKey: ['wa-conversations'] });
  qc.invalidateQueries({ queryKey: ['wa-messages'] });
  if (contactId) qc.invalidateQueries({ queryKey: ['wa-thread', contactId] });
}

// ------------------------------------------------------------------ Small pieces

export function DeliveryTicks({ status, className }: { status: WaMessage['status']; className?: string }) {
  const label = { queued: 'Queued', sent: 'Sent', delivered: 'Delivered', read: 'Read', failed: 'Failed', received: 'Received' }[status];
  const icon =
    status === 'queued' ? <Clock size={13} /> : status === 'sent' ? <Check size={14} /> : status === 'delivered' ? <CheckCheck size={14} /> : status === 'read' ? <CheckCheck size={14} className="text-sky-500" /> : status === 'failed' ? <AlertCircle size={13} className="text-red-500" /> : null;
  if (!icon) return null;
  return (
    <span className={cn('inline-flex items-center text-ink-400', className)} title={label} aria-label={label}>
      {icon}
    </span>
  );
}

export function TemplateStatusBadge({ status }: { status: WaTemplate['status'] }) {
  const tone = status === 'approved' ? 'green' : status === 'pending' ? 'amber' : status === 'rejected' ? 'red' : 'gray';
  return (
    <Badge tone={tone} dot>
      {status.charAt(0).toUpperCase() + status.slice(1)}
    </Badge>
  );
}

export function WindowIndicator({ window: w }: { window: WaThread['window'] }) {
  if (w.open && w.expiresAt) {
    const hrs = Math.max(0, (new Date(w.expiresAt).getTime() - Date.now()) / 3600_000);
    return (
      <Badge tone="green" icon={Timer}>
        Reply window open · {hrs >= 1 ? `${Math.floor(hrs)}h` : `${Math.max(1, Math.round(hrs * 60))}m`} left
      </Badge>
    );
  }
  return (
    <Badge tone="amber" icon={Lock}>
      Template required
    </Badge>
  );
}

function sourceIcon(m: WaMessage) {
  if (m.source === 'workflow') return <Workflow size={11} aria-label="Sent by a workflow" />;
  if (m.source === 'flow') return <Bot size={11} aria-label="Sent by a flow agent" />;
  return null;
}

export function MessageBubble({ m }: { m: WaMessage }) {
  const out = m.direction === 'outbound';
  return (
    <div className={cn('flex', out ? 'justify-end' : 'justify-start')}>
      <div className={cn('max-w-[85%] rounded-2xl px-3 py-2 text-sm shadow-xs sm:max-w-[75%]', out ? 'rounded-br-md bg-emerald-50 text-ink-900 ring-1 ring-emerald-100' : 'rounded-bl-md bg-white text-ink-900 ring-1 ring-ink-200')}>
        {m.templateId && <div className="mb-0.5 text-[10px] font-semibold uppercase tracking-wide text-emerald-700">Template</div>}
        <p className="whitespace-pre-wrap break-words">{m.body}</p>
        {m.status === 'failed' && m.error && <p className="mt-1 text-xs text-red-600">{m.error}</p>}
        <div className="mt-1 flex items-center justify-end gap-1 text-[11px] text-ink-400">
          {sourceIcon(m)}
          {m.simulated && <span title="Sandbox — not delivered to a real phone">simulated ·</span>}
          <span title={fmtDateTime(m.createdAt)}>{fmtTime(m.createdAt)}</span>
          {out && <DeliveryTicks status={m.status} />}
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ Composer

export function Composer({ contactId, thread, compact }: { contactId: string; thread: WaThread; compact?: boolean }) {
  const qc = useQueryClient();
  const conn = useWaConnection();
  const templates = useWaTemplates();
  const approved = useMemo(() => (templates.data?.items ?? []).filter((t) => t.status === 'approved'), [templates.data]);
  const [mode, setMode] = useState<'template' | 'text'>(thread.window.open ? 'text' : 'template');
  const [templateId, setTemplateId] = useState('');
  const [vars, setVars] = useState<string[]>([]);
  const [text, setText] = useState('');
  const tpl = approved.find((t) => t.id === templateId) ?? null;

  useEffect(() => {
    if (!thread.window.open) setMode('template');
  }, [thread.window.open]);
  useEffect(() => {
    setVars((v) => Array.from({ length: tpl?.variableCount ?? 0 }, (_, i) => v[i] ?? (i === 0 ? thread.contact.firstName : '')));
  }, [tpl?.id, tpl?.variableCount, thread.contact.firstName]);

  const send = useMutation({
    mutationFn: () => api.post<WaMessage>('/messages', mode === 'template' ? { contactId, templateId, templateVars: vars } : { contactId, body: text }),
    onSuccess: (m) => {
      toast.success(m.simulated ? 'Queued in sandbox — delivery is simulated' : 'Message queued');
      setText('');
      invalidateMessaging(qc, contactId);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (!conn.data?.connected)
    return (
      <Callout tone="amber" title="WhatsApp is not connected">
        Connect Meta, Twilio or the sandbox in Messaging → Settings to send messages.
      </Callout>
    );
  if (thread.blocked)
    return (
      <Callout tone="red" icon={ShieldOff} title="Messaging blocked">
        {thread.blocked}
      </Callout>
    );

  const canSend = mode === 'template' ? !!tpl && vars.every((v) => v.trim()) : !!text.trim() && thread.window.open;
  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Segmented
          size="sm"
          value={mode}
          onChange={setMode}
          options={[
            { value: 'text', label: 'Free text' },
            { value: 'template', label: 'Template' },
          ]}
        />
        <WindowIndicator window={thread.window} />
      </div>
      {mode === 'text' ? (
        thread.window.open ? (
          <div className="flex items-end gap-2">
            <Textarea
              rows={2}
              value={text}
              maxLength={4096}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && canSend) send.mutate();
              }}
              placeholder="Type a message… (Ctrl+Enter to send)"
              aria-label="Message"
              className="min-w-0 flex-1"
            />
            <Button icon={Send} loading={send.isPending} disabled={!canSend} onClick={() => send.mutate()} aria-label="Send message">
              <span className="hidden sm:inline">Send</span>
            </Button>
          </div>
        ) : (
          <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-800">
            WhatsApp only allows free-form messages within {thread.window.hours} hours of the contact’s last message. {thread.window.lastInboundAt ? 'That window has closed' : 'This contact hasn’t messaged you yet'} — switch to an approved template.
          </p>
        )
      ) : (
        <div className="space-y-2">
          {templates.isLoading ? (
            <Skeleton className="h-10" />
          ) : !approved.length ? (
            <p className="text-sm text-ink-500">No approved templates yet. Create one in the Templates tab.</p>
          ) : (
            <Select value={templateId} onChange={(e) => setTemplateId(e.target.value)} aria-label="Template">
              <option value="">Choose an approved template…</option>
              {approved.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.language})
                </option>
              ))}
            </Select>
          )}
          {tpl && (
            <>
              {tpl.variableCount > 0 && (
                <div className="grid gap-2 sm:grid-cols-2">
                  {vars.map((v, i) => (
                    <Input key={i} value={v} maxLength={500} onChange={(e) => setVars((all) => all.map((x, j) => (j === i ? e.target.value : x)))} placeholder={`Value for {{${i + 1}}}`} aria-label={`Variable ${i + 1}`} />
                  ))}
                </div>
              )}
              <div className="rounded-xl bg-emerald-50/60 px-3 py-2 text-sm text-ink-800 ring-1 ring-emerald-100">
                {tpl.headerText && <div className="font-semibold">{tpl.headerText}</div>}
                <p className="whitespace-pre-wrap break-words">{renderTemplateBody(tpl.body, vars)}</p>
                {tpl.footerText && <div className="mt-1 text-xs text-ink-500">{tpl.footerText}</div>}
              </div>
            </>
          )}
          <div className="flex justify-end">
            <Button icon={Send} loading={send.isPending} disabled={!canSend} onClick={() => send.mutate()}>
              Send template
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ Thread

function SimulateReply({ contactId }: { contactId: string }) {
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const sim = useMutation({
    mutationFn: () => api.post('/whatsapp/sandbox/inbound', { contactId, body: text }),
    onSuccess: () => {
      setText('');
      toast.success('Simulated reply received');
      invalidateMessaging(qc, contactId);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <div className="flex items-center gap-2 rounded-xl border border-dashed border-ink-300 px-2 py-1.5">
      <FlaskConical size={14} className="shrink-0 text-ink-400" />
      <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Simulate a reply from the contact (sandbox)" aria-label="Simulated reply" className="!h-8 min-w-0 flex-1 !border-0 !shadow-none" />
      <Button size="xs" variant="ghost" disabled={!text.trim()} loading={sim.isPending} onClick={() => sim.mutate()}>
        Simulate
      </Button>
    </div>
  );
}

export function ThreadView({ contactId, compact, header }: { contactId: string; compact?: boolean; header?: (t: WaThread) => ReactNode }) {
  const qc = useQueryClient();
  const { can } = useAuth();
  const conn = useWaConnection();
  const thread = useQuery({ queryKey: ['wa-thread', contactId], queryFn: () => api.get<WaThread>(`/whatsapp/conversations/${contactId}`), refetchInterval: 5000 });
  const scroller = useRef<HTMLDivElement>(null);
  const markRead = useMutation({
    mutationFn: () => api.post(`/whatsapp/conversations/${contactId}/read`, {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['wa-conversations'] }),
  });
  const unread = thread.data?.unread ?? 0;
  useEffect(() => {
    if (unread > 0 && !markRead.isPending) markRead.mutate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unread, contactId]);
  const count = thread.data?.messages.length ?? 0;
  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  }, [count, contactId]);

  if (thread.isLoading) return <Skeleton className="h-64" />;
  if (thread.error || !thread.data) return <ErrorState error={thread.error} onRetry={() => thread.refetch()} />;
  const t = thread.data;
  return (
    <div className="flex h-full min-h-0 flex-col">
      {header?.(t)}
      <div ref={scroller} className={cn('vp-scroll min-h-0 flex-1 space-y-2 overflow-y-auto bg-ink-50/70 p-3', compact ? 'max-h-80 rounded-xl' : '')}>
        {!t.messages.length ? (
          <EmptyState icon={MessageSquareText} title="No messages yet" description="Start the conversation with an approved template." />
        ) : (
          t.messages.map((m) => <MessageBubble key={m.id} m={m} />)
        )}
        {thread.isFetching && <Spinner size={14} className="mx-auto block" />}
      </div>
      {can('messaging.send') && (
        <div className="space-y-2 border-t border-ink-100 p-3">
          <Composer contactId={contactId} thread={t} compact={compact} />
          {conn.data?.connection?.provider === 'sandbox' && !t.blocked && <SimulateReply contactId={contactId} />}
        </div>
      )}
    </div>
  );
}

