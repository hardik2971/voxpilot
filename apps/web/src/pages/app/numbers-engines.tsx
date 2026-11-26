import { useQuery } from '@tanstack/react-query';
import { AudioLines, CheckCircle2, CircleDashed, Info, KeyRound, PhoneCall, Radio, Zap } from 'lucide-react';
import { api } from '../../lib/api';
import { cn } from '../../lib/format';
import { Badge, Callout, Card, CopyButton, ErrorState, Skeleton } from '../../components/ui';

interface EngineInfo {
  id: 'pipeline' | 'openai_realtime' | 'elevenlabs_convai';
  label: string;
  description: string;
  available: boolean;
  reasons: string[];
}
interface CredInfo {
  configured: boolean;
  source: 'tenant' | 'platform' | 'env' | null;
  enabled?: boolean;
}
interface Availability {
  engines: EngineInfo[];
  telephony: { provider: string | null; simulated: boolean; mediaStreams: boolean };
  credentials: { openai: CredInfo; elevenlabs: CredInfo; twilio: CredInfo; plivo: CredInfo };
  plugins: { realtimeVoice: boolean; sipTrunking: boolean };
  openaiSip: { webhookUrl: string; webhookSecretConfigured: boolean; projectId: string | null; sipUri: string | null };
  notes: { elevenlabs: string };
}

const ENGINE_ICON = { pipeline: AudioLines, openai_realtime: Zap, elevenlabs_convai: Radio } as const;
const SOURCE_LABEL: Record<string, string> = { tenant: 'Your key', platform: 'Platform key', env: 'Platform key' };

function CredRow({ label, c, extra }: { label: string; c: CredInfo; extra?: string }) {
  return (
    <li className="flex items-center gap-2 py-2 text-sm">
      {c.configured ? <CheckCircle2 size={16} className="shrink-0 text-emerald-600" /> : <CircleDashed size={16} className="shrink-0 text-ink-400" />}
      <span className="min-w-0 flex-1 truncate font-medium text-ink-800">{label}</span>
      {extra && <span className="hidden text-xs text-ink-500 sm:inline">{extra}</span>}
      {c.configured ? <Badge tone="green">{SOURCE_LABEL[c.source ?? ''] ?? 'Connected'}</Badge> : <Badge tone="gray">Not connected</Badge>}
    </li>
  );
}

/** Which voice engines this workspace can use right now (no secrets are ever returned by the API). */
export function EnginesPanel() {
  const q = useQuery({ queryKey: ['voice-engines'], queryFn: () => api.get<Availability>('/phone-numbers/engines') });
  if (q.isLoading)
    return (
      <div className="grid gap-4 md:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-44" />
        ))}
      </div>
    );
  if (q.error || !q.data)
    return (
      <Card>
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      </Card>
    );
  const d = q.data;
  return (
    <div className="space-y-6">
      <p className="max-w-3xl text-sm text-ink-600">
        Choose the engine per agent in the agent builder (Voice → Engine). When an engine’s requirements are missing at call time, the call automatically runs on the standard pipeline and the reason is shown on the call timeline.
      </p>
      <div className="grid gap-4 md:grid-cols-3">
        {d.engines.map((e) => {
          const Icon = ENGINE_ICON[e.id] ?? AudioLines;
          return (
            <Card key={e.id} className="flex min-w-0 flex-col">
              <div className="flex items-start gap-3">
                <span className={cn('inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl', e.available ? 'bg-brand-50 text-brand-700' : 'bg-ink-100 text-ink-500')}>
                  <Icon size={19} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="font-semibold text-ink-950">{e.label}</div>
                  <div className="mt-1">{e.available ? <Badge tone="green" dot>Available</Badge> : <Badge tone="amber" dot>Needs setup</Badge>}</div>
                </div>
              </div>
              <p className="mt-3 text-sm text-ink-600">{e.description}</p>
              {!!e.reasons.length && (
                <ul className="mt-3 space-y-1.5 text-xs text-ink-600">
                  {e.reasons.map((r) => (
                    <li key={r} className="flex items-start gap-1.5">
                      <Info size={13} className="mt-0.5 shrink-0 text-amber-600" />
                      <span>{r}</span>
                    </li>
                  ))}
                </ul>
              )}
              {e.id === 'elevenlabs_convai' && <p className="mt-3 rounded-lg bg-ink-50 p-2.5 text-xs text-ink-600">{d.notes.elevenlabs}</p>}
            </Card>
          );
        })}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <div className="mb-1 flex items-center gap-2 text-sm font-semibold text-ink-900">
            <KeyRound size={16} /> Providers
          </div>
          <ul className="divide-y divide-ink-100">
            <CredRow label="Twilio" c={d.credentials.twilio} extra="Calls, media streams, SIP" />
            <CredRow label="Plivo" c={d.credentials.plivo} extra={d.credentials.plivo.enabled ? 'Calls, media streams' : 'Disabled by the platform'} />
            <CredRow label="OpenAI" c={d.credentials.openai} extra="Realtime + SIP" />
            <CredRow label="ElevenLabs" c={d.credentials.elevenlabs} extra="Voices + Conversational AI" />
          </ul>
          <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-ink-600">
            <PhoneCall size={14} />
            Active telephony: {d.telephony.simulated ? <Badge tone="amber">Simulator</Badge> : <Badge tone="brand">{d.telephony.provider}</Badge>}
            {d.telephony.mediaStreams ? <Badge tone="green">Media streams ready</Badge> : <Badge tone="gray">No media streams</Badge>}
          </div>
        </Card>
        <Card>
          <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-ink-900">
            <Zap size={16} /> OpenAI Realtime SIP
          </div>
          <p className="text-sm text-ink-600">Send calls from your carrier straight to OpenAI; VoxPilot answers them with each number’s inbound agent and logs the transcript.</p>
          <dl className="mt-3 space-y-2 text-sm">
            <div>
              <dt className="text-xs text-ink-500">Webhook URL (configure in your OpenAI project)</dt>
              <dd className="mt-0.5 flex min-w-0 items-center gap-2">
                <code className="min-w-0 flex-1 break-all rounded-lg bg-ink-50 px-2 py-1 font-mono text-xs text-ink-800">{d.openaiSip.webhookUrl}</code>
                <CopyButton text={d.openaiSip.webhookUrl} />
              </dd>
            </div>
            {d.openaiSip.sipUri && (
              <div>
                <dt className="text-xs text-ink-500">SIP destination for your trunk</dt>
                <dd className="mt-0.5 break-all font-mono text-xs text-ink-800">{d.openaiSip.sipUri}</dd>
              </div>
            )}
          </dl>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {d.openaiSip.webhookSecretConfigured ? <Badge tone="green">Webhook secret set</Badge> : <Badge tone="amber">Webhook secret not set</Badge>}
            {d.plugins.sipTrunking ? <Badge tone="green">SIP trunking enabled</Badge> : <Badge tone="gray">SIP trunking disabled</Badge>}
            {d.plugins.realtimeVoice ? <Badge tone="green">Realtime voice enabled</Badge> : <Badge tone="gray">Realtime voice disabled</Badge>}
          </div>
        </Card>
      </div>
      {d.telephony.simulated && (
        <Callout tone="amber" icon={Info} title="Simulator mode">
          Simulated calls always use the standard pipeline. Realtime engines become available once Twilio or Plivo is connected.
        </Callout>
      )}
    </div>
  );
}
