import type { ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, AudioLines, BookOpen, Brain, CalendarDays, CheckCircle2, ClipboardList, Globe, Info, KeyRound, LayoutGrid, MessageCircle, Phone, Webhook, Workflow, type LucideIcon } from 'lucide-react';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { cn } from '../../lib/format';
import { Badge, Callout, Card, CardHeader, ErrorState, PageHeader, PermissionDenied, Skeleton, Tabs } from '../../components/ui';
import { WebhooksTab } from './integrations-webhooks';
import { ApiKeysTab } from './integrations-keys';
import { WorkflowsTab } from './integrations-workflows';
import { ApiDocsTab } from './integrations-docs';
import { GoogleTab, useGoogleStatus } from './integrations-google';

interface IntegrationsData {
  providers: { key: string; name: string; kind: string; connected: boolean; detail: string }[];
  counts: { webhookEndpoints: number; apiKeys: number; workflows: number };
  events: { name: string; description: string }[];
}

const PROVIDER_ICON: Record<string, LucideIcon> = { twilio: Phone, elevenlabs: AudioLines, openai: Brain };
const PROVIDER_FALLBACK: Record<string, string> = {
  twilio: 'Without Twilio, the built-in call simulator runs the full call lifecycle — transcripts, insights, credits and webhooks — without placing real calls.',
  elevenlabs: 'Without ElevenLabs, a demo voice catalog is used and previews play through your browser’s speech engine.',
  openai: 'Without OpenAI, an offline reasoning engine answers from your knowledge base and local embeddings power retrieval.',
};

/** Built-in channels and apps: Google Workspace, WhatsApp, website widget and forms. */
function AppsRow({ onTab }: { onTab: (t: string) => void }) {
  const { can } = useAuth();
  const google = useGoogleStatus();
  const conn = google.data?.connection ?? null;
  const googleBadge = !google.data ? null : conn ? (
    conn.mode === 'sandbox' ? (
      <Badge tone="amber">Sandbox</Badge>
    ) : conn.status === 'error' ? (
      <Badge tone="red" dot>
        Reconnect
      </Badge>
    ) : (
      <Badge tone="green" dot>
        Connected
      </Badge>
    )
  ) : (
    <Badge tone="gray">Not connected</Badge>
  );
  const apps: { key: string; title: string; description: string; icon: LucideIcon; to?: string; tab?: string; badge?: ReactNode; show: boolean }[] = [
    { key: 'google', title: 'Google Workspace', description: 'Two-way Calendar sync and real-time Sheets rows for calls, appointments and forms.', icon: CalendarDays, tab: 'google', badge: googleBadge, show: true },
    { key: 'whatsapp', title: 'WhatsApp', description: 'Template messages, inbound conversations and follow-ups after calls.', icon: MessageCircle, to: '/app/messaging', show: can('messaging.view') },
    { key: 'widget', title: 'Website widget', description: 'Let visitors talk to your agents from your website.', icon: Globe, to: '/app/widgets', show: can('widgets.manage') },
    { key: 'forms', title: 'Forms', description: 'Structured answers captured on calls, with routing, webhooks and Sheets sync.', icon: ClipboardList, to: '/app/forms', show: can('forms.view') },
  ];
  return (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {apps
        .filter((a) => a.show)
        .map((a) => {
          const inner = (
            <>
              <div className="flex items-start justify-between gap-2">
                <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-brand-50 text-brand-700">
                  <a.icon size={19} />
                </span>
                {a.badge}
              </div>
              <h3 className="mt-3 font-semibold text-ink-900">{a.title}</h3>
              <p className="mt-1 flex-1 text-sm text-ink-500">{a.description}</p>
              <span className="mt-3 inline-flex items-center gap-1 text-sm font-medium text-brand-700">
                Open <ArrowRight size={14} />
              </span>
            </>
          );
          const cls = 'vp-card flex min-w-0 flex-col p-5 text-left transition hover:border-brand-300';
          return a.to ? (
            <Link key={a.key} to={a.to} className={cls}>
              {inner}
            </Link>
          ) : (
            <button key={a.key} type="button" onClick={() => onTab(a.tab!)} className={cls}>
              {inner}
            </button>
          );
        })}
    </div>
  );
}

function Overview({ data, onTab }: { data: IntegrationsData; onTab: (t: string) => void }) {
  const tiles = [
    { tab: 'webhooks', label: 'Webhook endpoints', value: data.counts.webhookEndpoints, icon: Webhook },
    { tab: 'api-keys', label: 'API keys', value: data.counts.apiKeys, icon: KeyRound },
    { tab: 'workflows', label: 'Workflows', value: data.counts.workflows, icon: Workflow },
  ];
  return (
    <div className="space-y-6">
      <AppsRow onTab={onTab} />
      <div className="grid gap-4 lg:grid-cols-3">
        {data.providers.map((p) => {
          const Icon = PROVIDER_ICON[p.key] ?? LayoutGrid;
          return (
            <Card key={p.key} className="flex flex-col">
              <div className="flex items-start gap-3">
                <span className={cn('inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl', p.connected ? 'bg-gradient-to-br from-brand-500 to-accent-500 text-white' : 'bg-ink-100 text-ink-500')}>
                  <Icon size={20} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-semibold text-ink-900">{p.name}</h3>
                    {p.connected ? (
                      <Badge tone="green" dot>
                        Connected
                      </Badge>
                    ) : (
                      <Badge tone="amber" dot>
                        Fallback active
                      </Badge>
                    )}
                  </div>
                  <p className="text-xs font-medium uppercase tracking-wide text-ink-400">{p.kind}</p>
                </div>
              </div>
              <p className="mt-3 text-sm font-medium text-ink-700">{p.detail}</p>
              {!p.connected && <p className="mt-1.5 text-xs leading-relaxed text-ink-500">{PROVIDER_FALLBACK[p.key]}</p>}
            </Card>
          );
        })}
      </div>
      <Callout tone="blue" icon={Info} title="Provider credentials are managed by your platform administrator">
        Telephony, voice and AI keys are encrypted at rest and never sent to the browser. Contact support to connect your own Twilio, ElevenLabs or OpenAI accounts.
      </Callout>
      <div className="grid gap-4 sm:grid-cols-3">
        {tiles.map((t) => (
          <button key={t.tab} onClick={() => onTab(t.tab)} className="vp-card flex items-center gap-4 p-5 text-left transition hover:border-brand-300">
            <span className="inline-flex h-11 w-11 items-center justify-center rounded-xl bg-brand-50 text-brand-700">
              <t.icon size={20} />
            </span>
            <span>
              <span className="block font-display text-2xl font-bold text-ink-950">{t.value}</span>
              <span className="text-sm text-ink-500">{t.label}</span>
            </span>
          </button>
        ))}
      </div>
      <Card>
        <CardHeader icon={CheckCircle2} title="Available events" description="Subscribe webhook endpoints or trigger workflows on any of these events. Payloads are versioned." />
        <div className="grid gap-x-8 gap-y-1 md:grid-cols-2">
          {data.events.map((e) => (
            <div key={e.name} className="flex items-start gap-3 border-b border-ink-100 py-2.5">
              <code className="w-44 shrink-0 font-mono text-xs font-semibold text-brand-700">{e.name}</code>
              <span className="text-sm text-ink-600">{e.description}</span>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}

const TABS = [
  { id: 'overview', label: 'Overview', icon: LayoutGrid },
  { id: 'google', label: 'Google Workspace', icon: CalendarDays },
  { id: 'webhooks', label: 'Webhooks', icon: Webhook },
  { id: 'api-keys', label: 'API keys', icon: KeyRound },
  { id: 'workflows', label: 'Workflows', icon: Workflow },
  { id: 'api-docs', label: 'API docs', icon: BookOpen },
];

export default function IntegrationsPage() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const tab = TABS.some((t) => t.id === params.get('tab')) ? params.get('tab')! : 'overview';
  const setTab = (t: string) => setParams(t === 'overview' ? {} : { tab: t }, { replace: true });
  const q = useQuery({ queryKey: ['integrations'], queryFn: () => api.get<IntegrationsData>('/integrations'), enabled: can('integrations.view') });

  if (!can('integrations.view')) return <PermissionDenied what="integrations" />;

  return (
    <div>
      <PageHeader title="Integrations" description="Connect VoxPilot to your CRM and tools with signed webhooks, scoped API keys and no-code workflows." />
      <Tabs
        className="mb-6"
        value={tab}
        onChange={setTab}
        tabs={TABS.map((t) => ({ ...t, count: t.id === 'webhooks' ? q.data?.counts.webhookEndpoints : t.id === 'api-keys' ? q.data?.counts.apiKeys : t.id === 'workflows' ? q.data?.counts.workflows : undefined }))}
      />
      {tab === 'overview' &&
        (q.isLoading ? (
          <div className="grid gap-4 lg:grid-cols-3">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-40" />
            ))}
          </div>
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : (
          q.data && <Overview data={q.data} onTab={setTab} />
        ))}
      {tab === 'google' && <GoogleTab />}
      {tab === 'webhooks' && <WebhooksTab />}
      {tab === 'api-keys' && <ApiKeysTab />}
      {tab === 'workflows' && <WorkflowsTab />}
      {tab === 'api-docs' && <ApiDocsTab />}
    </div>
  );
}
