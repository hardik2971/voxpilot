import { useRef, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AlertTriangle, BookOpen, Bot, CheckCircle2, Clock, Coins, FileDown, FileText, Gavel, Globe, Headphones, Lock, Megaphone, Play, Radio, ShieldCheck, Sparkles, User, XCircle } from 'lucide-react';
import { api, errorMessage } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import { useTenant } from '../../../lib/hooks';
import { cn, fmtDateTime, fmtTime, formatDuration, formatMoney, fullName, titleCase } from '../../../lib/format';
import { Badge, Button, Callout, Card, CardHeader, EmptyState, ErrorState, PageHeader, Skeleton, StatRow, StatusBadge, Switch, Waveform } from '../../../components/ui';
import { ChannelBadge, CHANNEL_LABELS, DirectionIcon, dispositionLabel, partyName, type CallRow } from './CallsList';

interface CallDetailData extends CallRow {
  answeredAt: string | null;
  startedAt: string | null;
  endedAt: string | null;
  billableSec: number;
  creditsReserved: number;
  providerCallId: string | null;
  providerCostMinor: number;
  failureCode: string | null;
  failureReason: string | null;
  recordingEnabled: boolean;
  agentVersion: number | null;
  insights: {
    summary: string;
    sentiment: string | null;
    sentimentScore: number | null;
    sentimentSource: string | null;
    leadScore: number | null;
    leadTemperature: string | null;
    qualified: boolean;
    keywords: string[];
    extracted: Record<string, unknown>;
    nextAction: string | null;
    model: string | null;
  } | null;
  liveConversation?: { speaker: string; text: string; at: number }[];
  recording: { id: string; durationSec: number; source: string; retentionUntil: string | null; legalHold: boolean; deletedAt: string | null; mimeType: string } | null;
  events: { id: string; eventType: string; occurredAt: string; summary?: string }[];
  permissions: { transcripts: boolean; recordings: boolean };
}

interface TranscriptData {
  transcript: { segments: { speaker: string; text: string; startSec: number; endSec: number }[]; source: string; language: string } | null;
  sources: { sourceId: string; sourceName: string; score: number; turnAt: number }[];
}

const TERMINAL = ['completed', 'busy', 'no_answer', 'failed', 'canceled'];

function ts(sec: number) {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function ScoreGauge({ score, temperature }: { score: number; temperature: string | null }) {
  const color = temperature === 'hot' ? '#EF4444' : temperature === 'warm' ? '#F59E0B' : '#3B82F6';
  const r = 34;
  const c = 2 * Math.PI * r;
  return (
    <div className="relative h-24 w-24 shrink-0">
      <svg viewBox="0 0 80 80" className="h-24 w-24 -rotate-90">
        <circle cx="40" cy="40" r={r} fill="none" stroke="#eef0f6" strokeWidth="7" />
        <circle cx="40" cy="40" r={r} fill="none" stroke={color} strokeWidth="7" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - score / 100)} className="transition-all duration-700" />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="font-display text-2xl font-bold text-ink-950">{score}</span>
        <span className="text-[8.5px] font-semibold uppercase tracking-wide text-ink-500">Score</span>
      </div>
    </div>
  );
}

function RecordingPlayer({ call, audioRef }: { call: CallDetailData; audioRef: React.RefObject<HTMLAudioElement | null> }) {
  if (call.channel === 'widget') return <WidgetSessionCard call={call} />;
  return <PhoneRecordingPlayer call={call} audioRef={audioRef} />;
}

const ENGINE_LABELS: Record<string, string> = { pipeline: 'Voice pipeline (STT → LLM → TTS)', openai_realtime: 'OpenAI Realtime', elevenlabs_convai: 'ElevenLabs Conversational AI' };

/** Website widget conversations have no phone recording: the transcript is the record. */
function WidgetSessionCard({ call }: { call: CallDetailData }) {
  return (
    <Card>
      <CardHeader icon={Globe} title="Website conversation" description="Started from the embeddable voice widget" actions={<ChannelBadge channel="widget" />} />
      <div className="space-y-1 text-sm">
        <StatRow label="Engine" value={ENGINE_LABELS[call.engine ?? 'pipeline'] ?? call.engine} />
        <StatRow label="Talk time" value={formatDuration(call.durationSec)} />
        <StatRow label="Billable" value={formatDuration(call.billableSec)} />
      </div>
      <p className="mt-3 flex items-start gap-1.5 text-xs text-ink-500">
        <ShieldCheck size={13} className="mt-0.5 shrink-0" /> No audio is stored for widget conversations — speech is transcribed in the visitor’s browser and the transcript is the record.
      </p>
      <Link to="/app/widgets" className="mt-3 inline-block text-sm font-medium text-brand-700 hover:underline">
        Manage widgets →
      </Link>
    </Card>
  );
}

function PhoneRecordingPlayer({ call, audioRef }: { call: CallDetailData; audioRef: React.RefObject<HTMLAudioElement | null> }) {
  const [access, setAccess] = useState<{ url: string; expiresAt: string; source: string } | null>(null);
  const load = useMutation({
    mutationFn: () => api.post<{ url: string; expiresAt: string; source: string }>(`/calls/${call.id}/recording-access`),
    onSuccess: (d) => {
      setAccess(d);
      setTimeout(() => audioRef.current?.play().catch(() => undefined), 100);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const rec = call.recording;
  return (
    <Card>
      <CardHeader icon={Headphones} title="Recording" description={rec && !rec.deletedAt ? `${formatDuration(rec.durationSec)} · retained until ${rec.retentionUntil ? fmtDateTime(rec.retentionUntil) : 'policy end'}` : undefined} actions={rec?.legalHold ? <Badge tone="amber" icon={Gavel}>Legal hold</Badge> : undefined} />
      {!rec || rec.deletedAt ? (
        <div className="rounded-xl border border-dashed border-ink-200 bg-ink-50/60 px-4 py-6 text-center text-sm text-ink-500">
          {rec?.deletedAt ? 'This recording was deleted under the retention policy.' : !call.recordingEnabled ? 'Recording was disabled for this call, so no audio was stored.' : TERMINAL.includes(call.status) ? 'No recording is available for this call.' : 'The recording will be available after the call ends.'}
        </div>
      ) : !call.permissions.recordings ? (
        <Callout tone="amber" icon={Lock} title="Recording access restricted">
          Your role can’t play recordings. Ask an admin for the recordings permission.
        </Callout>
      ) : access ? (
        <div className="space-y-3">
          <div className="rounded-2xl bg-gradient-to-br from-ink-900 to-brand-950 p-4">
            <div className="mb-3 flex items-center justify-between">
              <Waveform bars={18} color="bg-brand-300" />
              {access.source === 'simulator' && <Badge tone="brand" className="!bg-white/10 !text-brand-100 !ring-white/20">Simulated audio</Badge>}
            </div>
            <audio ref={audioRef} controls src={access.url} className="w-full" preload="metadata">
              Your browser does not support audio playback.
            </audio>
          </div>
          <p className="flex items-center gap-1.5 text-xs text-ink-500">
            <ShieldCheck size={13} /> Access is time-limited (expires {fmtTime(access.expiresAt)}) and audited.
            {access.source === 'simulator' && ' This call was placed by the simulator, so the audio is a placeholder tone track that follows the transcript timing.'}
          </p>
        </div>
      ) : (
        <div className="flex flex-col items-center gap-3 rounded-2xl bg-gradient-to-br from-brand-50 to-white px-4 py-6 text-center ring-1 ring-brand-100">
          <Waveform bars={14} color="bg-brand-400" active={false} />
          <Button icon={Play} loading={load.isPending} onClick={() => load.mutate()}>
            Load recording
          </Button>
          <p className="flex items-center gap-1.5 text-xs text-ink-500">
            <ShieldCheck size={13} /> A short-lived secure link is generated and the access is audited.
          </p>
        </div>
      )}
    </Card>
  );
}

function Transcript({ call, audioRef }: { call: CallDetailData; audioRef: React.RefObject<HTMLAudioElement | null> }) {
  const live = !TERMINAL.includes(call.status);
  const q = useQuery({ queryKey: ['call-transcript', call.id], queryFn: () => api.get<TranscriptData>(`/calls/${call.id}/transcript`), enabled: call.permissions.transcripts && !live });
  if (!call.permissions.transcripts)
    return (
      <Card>
        <CardHeader icon={FileText} title="Transcript" />
        <Callout tone="amber" icon={Lock} title="Transcript access restricted">
          Your role can see call metadata but not conversation content.
        </Callout>
      </Card>
    );
  const segments = live
    ? (call.liveConversation ?? []).map((c) => ({ speaker: c.speaker, text: c.text, startSec: c.at, endSec: c.at }))
    : (q.data?.transcript?.segments ?? []);
  const seek = (sec: number) => {
    const a = audioRef.current;
    if (!a) {
      toast.info('Load the recording first to jump to this moment.');
      return;
    }
    a.currentTime = sec;
    a.play().catch(() => undefined);
  };
  return (
    <Card padded={false}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-100 px-5 py-4">
        <div className="flex items-center gap-3">
          <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-brand-50 text-brand-700">
            <FileText size={18} />
          </span>
          <div>
            <h3 className="text-[15px] font-semibold text-ink-900">{live ? 'Live conversation' : 'Transcript'}</h3>
            <p className="text-xs text-ink-500">
              {live ? 'Updating every 3 seconds' : q.data?.transcript ? `Transcript source: ${titleCase(q.data.transcript.source)} · ${q.data.transcript.language}` : 'Speaker-labelled conversation'}
            </p>
          </div>
        </div>
        {live && (
          <Badge tone="green" dot pulse>
            Live
          </Badge>
        )}
      </div>
      <div className="vp-scroll max-h-[620px] space-y-3 overflow-y-auto bg-ink-50/40 px-5 py-5">
        {q.isLoading && !live && Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className={cn('h-14', i % 2 ? 'ml-auto w-2/3' : 'w-3/4')} />)}
        {q.isError && <ErrorState error={q.error} onRetry={() => q.refetch()} />}
        {!q.isLoading && !segments.length && (
          <EmptyState icon={FileText} title={live ? 'Waiting for the conversation to start' : 'No transcript'} description={live ? 'Turns appear here as the agent and caller speak.' : 'This call was not answered or produced no conversation.'} />
        )}
        {segments.map((s, i) => {
          const agent = s.speaker === 'agent';
          return (
            <div key={i} className={cn('flex gap-2.5', agent ? 'justify-start' : 'flex-row-reverse')}>
              <span className={cn('mt-1 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full', agent ? 'bg-gradient-to-br from-brand-500 to-accent-500 text-white' : 'bg-ink-200 text-ink-700')}>{agent ? <Bot size={14} /> : <User size={14} />}</span>
              <div className={cn('max-w-[82%]', !agent && 'text-right')}>
                <div className={cn('mb-1 flex items-center gap-2 text-[11px] text-ink-500', !agent && 'justify-end')}>
                  <span className="font-semibold uppercase tracking-wide">{agent ? (call.agentName?.split(' ')[0] ?? 'Agent') : call.channel === 'widget' ? 'Visitor' : 'Caller'}</span>
                  {!live && call.channel !== 'widget' && (
                    <button onClick={() => seek(s.startSec)} className="rounded px-1 font-mono text-brand-700 hover:bg-brand-50" title="Play from here">
                      {ts(s.startSec)}
                    </button>
                  )}
                </div>
                <div className={cn('inline-block rounded-2xl px-4 py-2.5 text-left text-sm leading-relaxed shadow-xs', agent ? 'rounded-tl-md bg-white text-ink-800 ring-1 ring-brand-100' : 'rounded-tr-md bg-gradient-to-br from-brand-600 to-brand-700 text-white')}>{s.text}</div>
              </div>
            </div>
          );
        })}
      </div>
      {!live && q.data?.sources && q.data.sources.length > 0 && (
        <div className="border-t border-ink-100 px-5 py-4">
          <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-ink-800">
            <BookOpen size={15} className="text-brand-600" /> Knowledge used
          </div>
          <ul className="flex flex-wrap gap-2">
            {Object.values(
              q.data.sources.reduce<Record<string, { name: string; best: number; uses: number }>>((acc, s) => {
                const cur = acc[s.sourceId] ?? { name: s.sourceName, best: 0, uses: 0 };
                acc[s.sourceId] = { name: s.sourceName, best: Math.max(cur.best, s.score), uses: cur.uses + 1 };
                return acc;
              }, {}),
            ).map((s) => (
              <li key={s.name} className="rounded-xl border border-ink-200 bg-white px-3 py-1.5 text-xs text-ink-700">
                {s.name} <span className="text-ink-400">· {s.uses} turn{s.uses > 1 ? 's' : ''} · relevance {(s.best * 100).toFixed(0)}%</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}

function Insights({ call }: { call: CallDetailData }) {
  const i = call.insights;
  if (!call.permissions.transcripts) return null;
  if (!i)
    return (
      <Card>
        <CardHeader icon={Sparkles} title="AI insights" />
        <p className="text-sm text-ink-500">{TERMINAL.includes(call.status) ? 'No AI analysis — the call was not connected to a person.' : 'Insights are generated when the call ends.'}</p>
      </Card>
    );
  const extracted = Object.entries(i.extracted ?? {});
  return (
    <Card className="relative overflow-hidden">
      <div className="pointer-events-none absolute -right-16 -top-16 h-40 w-40 rounded-full bg-brand-200/30 blur-2xl" />
      <CardHeader icon={Sparkles} title="AI insights" description="AI-generated analysis — verify before acting" actions={<Badge tone="brand">AI-generated</Badge>} />
      <div className="flex items-center gap-4">
        <ScoreGauge score={i.leadScore ?? 0} temperature={i.leadTemperature} />
        <div className="space-y-2">
          <div className="flex flex-wrap gap-1.5">
            {i.leadTemperature && <StatusBadge status={i.leadTemperature} label={`${titleCase(i.leadTemperature)} lead`} />}
            {i.qualified ? <Badge tone="green" icon={CheckCircle2}>Qualified</Badge> : <Badge tone="gray" icon={XCircle}>Not qualified</Badge>}
          </div>
          <div className="text-sm text-ink-600">
            Sentiment <StatusBadge status={i.sentiment} />
            {i.sentimentScore != null && <span className="ml-1.5 text-xs text-ink-400">score {i.sentimentScore.toFixed(2)}</span>}
          </div>
        </div>
      </div>
      <div className="mt-4 rounded-xl bg-brand-50/60 p-3.5 text-sm leading-relaxed text-ink-800 ring-1 ring-brand-100">{i.summary}</div>
      {i.nextAction && (
        <div className="mt-3 flex items-start gap-2 text-sm">
          <span className="mt-0.5 font-semibold text-brand-700">Next:</span>
          <span className="text-ink-700">{i.nextAction}</span>
        </div>
      )}
      {i.keywords.length > 0 && (
        <div className="mt-4 flex flex-wrap gap-1.5">
          <span className="mr-1 self-center text-[11px] font-semibold uppercase tracking-wide text-ink-400">Keywords</span>
          {i.keywords.map((k) => (
            <Link key={k} to={`/app/calls?q=${encodeURIComponent(k)}`} title={`Find calls mentioning “${k}”`} className="rounded-lg bg-brand-50 px-2 py-0.5 text-xs font-medium text-brand-700 ring-1 ring-brand-100 hover:bg-brand-100">
              {k}
            </Link>
          ))}
        </div>
      )}
      {extracted.length > 0 && (
        <div className="mt-4">
          <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-ink-500">Extracted fields</div>
          <div className="divide-y divide-ink-100 rounded-xl border border-ink-200">
            {extracted.map(([k, v]) => (
              <div key={k} className="grid grid-cols-[120px_1fr] gap-3 px-3 py-2 text-sm">
                <span className="font-medium text-ink-600">{titleCase(k)}</span>
                <span className={cn(v == null || v === '' ? 'text-ink-400' : 'text-ink-800')}>{v == null || v === '' ? 'Not mentioned' : String(v)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
      <p className="mt-4 text-[11px] text-ink-400">
        Model: {i.model ?? 'unknown'}
        {i.sentimentSource && i.sentimentSource !== i.model ? ` · sentiment: ${i.sentimentSource}` : ''}
      </p>
    </Card>
  );
}

function Detail({ label, children, icon: Icon }: { label: string; children: ReactNode; icon?: typeof Clock }) {
  return (
    <div className="min-w-0">
      <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-ink-400">
        {Icon && <Icon size={12} />}
        {label}
      </div>
      <div className="mt-1 truncate text-sm font-medium text-ink-900">{children}</div>
    </div>
  );
}

export default function CallDetail() {
  const { id } = useParams();
  const { can } = useAuth();
  const { data: tenant } = useTenant();
  const qc = useQueryClient();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [exporting, setExporting] = useState(false);
  const q = useQuery({
    queryKey: ['call', id],
    queryFn: () => api.get<CallDetailData>(`/calls/${id}`),
    refetchInterval: (query) => (query.state.data && !TERMINAL.includes(query.state.data.status) ? 3000 : false),
  });
  const hold = useMutation({
    mutationFn: (h: boolean) => api.post(`/calls/${id}/legal-hold`, { hold: h }),
    onSuccess: (_d, h) => {
      toast.success(h ? 'Legal hold applied — the recording will not be deleted' : 'Legal hold removed');
      qc.invalidateQueries({ queryKey: ['call', id] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (q.isLoading)
    return (
      <div className="space-y-4">
        <Skeleton className="h-10 w-72" />
        <Skeleton className="h-32" />
        <div className="grid gap-4 lg:grid-cols-3">
          <Skeleton className="h-96 lg:col-span-2" />
          <Skeleton className="h-96" />
        </div>
      </div>
    );
  if (q.isError || !q.data) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const c = q.data;
  const name = partyName(c);
  const widget = c.channel === 'widget';
  const live = !TERMINAL.includes(c.status);
  const failed = ['failed', 'busy', 'no_answer', 'canceled'].includes(c.status);
  const tz = tenant?.timezone;

  return (
    <div>
      <PageHeader
        breadcrumbs={[{ label: 'Calls', to: '/app/calls' }, { label: name }]}
        title={
          <span className="flex items-center gap-3">
            <DirectionIcon direction={c.direction} channel={c.channel} className="h-10 w-10" />
            {name}
          </span>
        }
        badge={
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={c.status} />
            {c.disposition && c.disposition !== c.status && <Badge tone="brand">{dispositionLabel(c.disposition)}</Badge>}
            <ChannelBadge channel={c.channel} always />
            {c.engine && c.engine !== 'pipeline' && <Badge tone="pink">{ENGINE_LABELS[c.engine] ?? c.engine}</Badge>}
            {c.provider === 'simulator' && <Badge tone="gray">Simulated call</Badge>}
            {c.isTest && <Badge tone="blue">Test call</Badge>}
          </div>
        }
        description={`${widget ? 'Website widget conversation' : `${c.direction === 'inbound' ? 'Inbound call from' : 'Outbound call to'} ${(c.direction === 'inbound' ? c.fromNumber : c.toNumber) ?? 'unknown number'}`} · ${fmtDateTime(c.createdAt, tz)}${tz ? ` (${tz})` : ''}`}
        actions={
          <>
            {c.contactId && (
              <Link to={`/app/contacts/${c.contactId}`}>
                <Button variant="outline" icon={User}>
                  View contact
                </Button>
              </Link>
            )}
            {can('calls.transcripts') && !live && (
              <Button
                variant="outline"
                icon={FileDown}
                loading={exporting}
                onClick={async () => {
                  setExporting(true);
                  try {
                    await api.download(`/reports/calls/${c.id}.pdf`, undefined, `call-${c.id.slice(0, 8)}.pdf`);
                    toast.success('PDF downloaded');
                  } catch (e) {
                    toast.error(errorMessage(e));
                  } finally {
                    setExporting(false);
                  }
                }}
              >
                Export PDF
              </Button>
            )}
          </>
        }
      />

      {live && (
        <div className="mb-4">
          <Callout tone="green" icon={Radio} title="This call is in progress">
            Status and conversation update automatically every few seconds.
          </Callout>
        </div>
      )}
      {failed && (
        <div className="mb-4">
          <Callout tone={c.status === 'failed' ? 'red' : 'amber'} icon={AlertTriangle} title={`Call ${dispositionLabel(c.status).toLowerCase()}`}>
            {c.failureReason ?? 'The call did not connect.'}
            {c.failureCode && <span className="ml-1 font-mono text-xs opacity-80">(code {c.failureCode})</span>}
          </Callout>
        </div>
      )}

      <Card className="mb-6">
        <div className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-3 lg:grid-cols-6">
          <Detail label="Duration" icon={Clock}>
            {formatDuration(c.durationSec)} <span className="text-xs font-normal text-ink-500">({formatDuration(c.billableSec)} billable)</span>
          </Detail>
          <Detail label="Campaign" icon={Megaphone}>
            {c.campaignId ? (
              <Link className="text-brand-700 hover:underline" to={`/app/campaigns/${c.campaignId}`}>
                {c.campaignName}
              </Link>
            ) : (
              <span className="text-ink-500">{widget ? (c.isTest ? 'Widget preview' : 'Website widget') : c.direction === 'inbound' ? 'Inbound line' : c.isTest ? 'Agent test' : '—'}</span>
            )}
          </Detail>
          <Detail label="Agent" icon={Bot}>
            {c.agentId ? (
              <Link className="text-brand-700 hover:underline" to={`/app/agents/${c.agentId}`}>
                {c.agentName}
                {c.agentVersion ? <span className="ml-1 text-xs text-ink-500">v{c.agentVersion}</span> : null}
              </Link>
            ) : (
              '—'
            )}
          </Detail>
          <Detail label="Credits charged" icon={Coins}>
            {c.creditsCharged} <span className="text-xs font-normal text-ink-500">platform credits</span>
          </Detail>
          <Detail label="Provider cost (est.)">
            {formatMoney(c.providerCostMinor)} <span className="text-xs font-normal text-ink-500">billed by provider</span>
          </Detail>
          <Detail label={widget ? 'Channel' : 'Provider'}>
            <span className="capitalize">{widget ? CHANNEL_LABELS.widget : c.channel === 'sip' ? `SIP · ${c.provider}` : c.provider}</span>
            <div className="truncate font-mono text-[11px] font-normal text-ink-400" title={c.providerCallId ?? ''}>
              {c.providerCallId ?? '—'}
            </div>
          </Detail>
        </div>
      </Card>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="space-y-6">
          <Transcript call={c} audioRef={audioRef} />
        </div>
        <div className="space-y-6">
          <RecordingPlayer call={c} audioRef={audioRef} />
          <Insights call={c} />
          <Card>
            <CardHeader icon={Clock} title="Call timeline" />
            <ol className="relative space-y-4 border-l border-ink-200 pl-5">
              {c.events.map((e) => (
                <li key={e.id} className="relative">
                  <span className="absolute -left-[26px] top-1 h-3 w-3 rounded-full border-2 border-white bg-brand-500 ring-2 ring-brand-100" />
                  <div className="text-sm font-medium text-ink-800">{titleCase(e.eventType.replace(/^status\./, ''))}</div>
                  <div className="text-xs text-ink-500">{fmtDateTime(e.occurredAt, tz)}</div>
                  {e.summary && <div className="text-xs text-ink-600">{e.summary}</div>}
                </li>
              ))}
              {!c.events.length && <li className="text-sm text-ink-500">No provider events yet.</li>}
            </ol>
            <div className="mt-4 border-t border-ink-100 pt-3">
              <StatRow label="Started" value={fmtDateTime(c.startedAt, tz)} />
              <StatRow label="Answered" value={fmtDateTime(c.answeredAt, tz)} />
              <StatRow label="Ended" value={fmtDateTime(c.endedAt, tz)} />
            </div>
          </Card>
          {can('compliance.manage') && c.recording && !c.recording.deletedAt && (
            <Card>
              <CardHeader icon={Gavel} title="Legal hold" description="Prevents the recording from being deleted by retention policies." />
              <Switch checked={c.recording.legalHold} disabled={hold.isPending} onChange={(v) => hold.mutate(v)} label={c.recording.legalHold ? 'Hold active' : 'No hold'} description="Changes are recorded in the audit log." />
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
