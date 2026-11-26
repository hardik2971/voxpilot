import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AudioLines, ClipboardList, Coffee, Languages, PhoneCall, Play, Square, Timer } from 'lucide-react';
import { AMBIENT_SOUNDS, AMBIENT_SOUND_LABELS, DEFAULT_AMBIENT_VOLUME, DEFAULT_REALTIME_MODEL, LANGUAGES, REALTIME_MODELS, REALTIME_REASONING_EFFORTS, REALTIME_VOICES, VOICE_ENGINES, VOICE_ENGINE_LABELS, realtimeModelSupportsReasoning, type AmbientSound } from '@voxpilot/shared';
import { playAmbiencePreview, stopAmbiencePreview } from './ambiencePreview';
import { api } from '../../../lib/api';
import { cn } from '../../../lib/format';
import { Button, Callout, Card, CardHeader, Checkbox, Field, Input, SearchInput, Select, Switch } from '../../../components/ui';

type Config = any;

export function SettingsTab({ c, setC, ro, language }: { c: Config; setC: (p: Record<string, unknown>) => void; ro: boolean; language: string }) {
  const [langQ, setLangQ] = useState('');
  const turn = Number(c.behavior?.turnTimeoutSec ?? 1.2);
  const extra: string[] = c.additionalLanguages ?? [];
  const realtime = { model: DEFAULT_REALTIME_MODEL, voice: 'marin', elevenlabsAgentId: '', reasoningEffort: 'low', ...(c.realtime ?? {}) };
  const ambience: { sound: AmbientSound; volume: number } = { sound: 'off', volume: DEFAULT_AMBIENT_VOLUME, ...(c.ambience ?? {}) };
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  useEffect(() => () => stopAmbiencePreview(), []);
  const togglePreview = async () => {
    setPreviewError(null);
    if (previewing) {
      stopAmbiencePreview();
      return setPreviewing(false);
    }
    try {
      setPreviewing(true);
      await playAmbiencePreview(ambience.sound, ambience.volume, { onEnd: () => setPreviewing(false) });
    } catch (e) {
      setPreviewing(false);
      setPreviewError((e as Error).message);
    }
  };
  const telephony = c.telephony ?? { provider: 'default', sipTrunkId: null };
  const trunksQ = useQuery({ queryKey: ['sip-trunks'], queryFn: () => api.get<{ items: { id: string; name: string; isActive?: boolean; host?: string }[] }>('/sip-trunks'), retry: false, staleTime: 60_000, enabled: telephony.provider === 'sip' });
  const formsQ = useQuery({ queryKey: ['forms-for-agents'], queryFn: () => api.get<{ items: { id: string; name: string; isActive?: boolean }[] }>('/forms'), retry: false, staleTime: 60_000 });
  const langs = LANGUAGES.filter((l) => l.code !== language && (!langQ || l.label.toLowerCase().includes(langQ.toLowerCase()) || l.code.toLowerCase().includes(langQ.toLowerCase())));

  return (
    <>
      <Card>
        <CardHeader icon={Timer} title="Turn-taking" description="How long the caller can pause before the agent replies." />
        <div>
          <div className="mb-1.5 flex items-center justify-between text-[13px]">
            <span className="font-medium text-ink-700">Turn timeout</span>
            <span className="rounded-md bg-ink-100 px-1.5 py-0.5 font-mono text-xs text-ink-700">{turn.toFixed(1)}s</span>
          </div>
          <input
            type="range"
            min={0.5}
            max={5}
            step={0.1}
            value={turn}
            disabled={ro}
            aria-label="Turn timeout in seconds"
            onChange={(e) => setC({ behavior: { ...c.behavior, turnTimeoutSec: Math.round(Number(e.target.value) * 10) / 10 } })}
            className="w-full accent-brand-600"
          />
          <div className="mt-1 flex justify-between text-[11px] text-ink-400">
            <span>0.5s · snappy</span>
            <span>5.0s · patient</span>
          </div>
          <p className="mt-2 text-xs text-ink-500">0.8–1.5s suits most sales calls; raise it for callers who give long, considered answers.</p>
        </div>
      </Card>

      <Card>
        <CardHeader icon={Languages} title="Languages" description={`Primary language: ${LANGUAGES.find((l) => l.code === language)?.label ?? language}. Change it on the Overview tab.`} />
        <div className="space-y-4">
          <Switch disabled={ro} checked={!!c.autoLanguage} onChange={(v) => setC({ autoLanguage: v })} label="Automatic language selection" description="Detects the caller’s language and answers in it when it is one of the languages below." />
          {c.autoLanguage && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-medium text-ink-700">Additional languages ({extra.length}/30)</span>
                <SearchInput value={langQ} onChange={setLangQ} placeholder="Filter languages…" className="w-full sm:w-56" debounce={0} />
              </div>
              <div className="vp-scroll grid max-h-64 gap-1.5 overflow-y-auto rounded-xl border border-ink-200 p-2 sm:grid-cols-2 lg:grid-cols-3">
                {langs.map((l) => {
                  const on = extra.includes(l.code);
                  return (
                    <label key={l.code} className={cn('flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm', on ? 'bg-brand-50 text-brand-800' : 'hover:bg-ink-50', ro && 'pointer-events-none opacity-70')}>
                      <Checkbox checked={on} disabled={ro || (!on && extra.length >= 30)} onChange={(v) => setC({ additionalLanguages: v ? [...extra, l.code] : extra.filter((x) => x !== l.code) })} />
                      <span className="truncate">{l.label}</span>
                    </label>
                  );
                })}
              </div>
              <p className="text-xs text-ink-500">Generative replies switch language; fixed flow texts are spoken as written. Pick a multilingual voice model (Turbo v2.5, Multilingual v2 or Eleven v3).</p>
            </div>
          )}
        </div>
      </Card>

      <Card>
        <CardHeader icon={AudioLines} title="Voice engine" description="How call audio is processed." />
        <div className="grid gap-3 lg:grid-cols-3">
          {VOICE_ENGINES.map((e) => {
            const on = (c.engine ?? 'pipeline') === e;
            const meta = VOICE_ENGINE_LABELS[e];
            return (
              <button
                key={e}
                type="button"
                disabled={ro}
                onClick={() => setC({ engine: e })}
                className={cn('rounded-xl border p-3.5 text-left transition disabled:cursor-not-allowed', on ? 'border-brand-500 bg-brand-50/60 ring-4 ring-brand-500/10' : 'border-ink-200 hover:border-ink-300')}
                aria-pressed={on}
              >
                <div className="text-sm font-semibold text-ink-900">{meta.label}</div>
                <p className="mt-1 text-xs text-ink-500">{meta.description}</p>
                {meta.requires.length > 0 && <p className="mt-2 text-[11px] font-medium text-ink-400">Requires: {meta.requires.join(', ')}</p>}
              </button>
            );
          })}
        </div>
        {c.engine === 'openai_realtime' && (
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <Field label="Realtime model">
              <Select disabled={ro} value={realtime.model} onChange={(e) => setC({ realtime: { ...realtime, model: e.target.value } })} options={REALTIME_MODELS.map((m) => ({ value: m.id, label: m.label }))} />
            </Field>
            {realtimeModelSupportsReasoning(realtime.model) && (
              <Field label="Reasoning effort" hint="Higher effort thinks longer before speaking or calling tools (more latency and output tokens). Low suits most calls.">
                <Select disabled={ro} value={realtime.reasoningEffort} onChange={(e) => setC({ realtime: { ...realtime, reasoningEffort: e.target.value } })} options={REALTIME_REASONING_EFFORTS.map((r) => ({ value: r, label: r === 'xhigh' ? 'Extra high' : r[0]!.toUpperCase() + r.slice(1) }))} />
              </Field>
            )}
            <Field label="Realtime voice">
              <Select disabled={ro} value={realtime.voice} onChange={(e) => setC({ realtime: { ...realtime, voice: e.target.value } })} options={REALTIME_VOICES.map((v) => ({ value: v, label: v[0]!.toUpperCase() + v.slice(1) }))} />
            </Field>
          </div>
        )}
        {c.engine === 'elevenlabs_convai' && (
          <div className="mt-4">
            <Field label="ElevenLabs agent ID" required hint="From your ElevenLabs Conversational AI dashboard.">
              <Input disabled={ro} value={realtime.elevenlabsAgentId} maxLength={120} placeholder="agent_…" onChange={(e) => setC({ realtime: { ...realtime, elevenlabsAgentId: e.target.value.trim() } })} />
            </Field>
          </div>
        )}
        {(c.engine ?? 'pipeline') !== 'pipeline' && (
          <div className="mt-4">
            <Callout tone="blue" title="Needs a connected provider">
              Realtime engines stream audio to the provider and need its API key under Super Admin → Providers. Without one, calls fall back to the standard pipeline (or the call simulator).
            </Callout>
          </div>
        )}
      </Card>

      <Card>
        <CardHeader
          icon={Coffee}
          title="Background sound"
          description="Subtle ambience under the agent’s voice so calls sound like they come from a real office. Ducks slightly while the agent speaks."
          actions={
            <Button size="sm" variant="secondary" icon={previewing ? Square : Play} disabled={ambience.sound === 'off'} onClick={togglePreview}>
              {previewing ? 'Stop' : 'Preview'}
            </Button>
          }
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Sound" hint={AMBIENT_SOUND_LABELS[ambience.sound].description}>
            <Select
              disabled={ro}
              value={ambience.sound}
              onChange={(e) => {
                stopAmbiencePreview();
                setPreviewing(false);
                setC({ ambience: { ...ambience, sound: e.target.value } });
              }}
              options={AMBIENT_SOUNDS.map((a) => ({ value: a, label: AMBIENT_SOUND_LABELS[a].label }))}
            />
          </Field>
          <div>
            <div className="mb-1.5 flex items-center justify-between text-[13px]">
              <span className="font-medium text-ink-700">Volume</span>
              <span className="rounded-md bg-ink-100 px-1.5 py-0.5 font-mono text-xs text-ink-700">{ambience.volume}%</span>
            </div>
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={ambience.volume}
              disabled={ro || ambience.sound === 'off'}
              aria-label="Background sound volume"
              onChange={(e) => setC({ ambience: { ...ambience, volume: Math.round(Number(e.target.value)) } })}
              className="w-full accent-brand-600"
            />
            <p className="mt-1 text-[11px] text-ink-400">10–25% is usually enough to be noticed without distracting.</p>
          </div>
        </div>
        {previewError && <p className="mt-2 text-xs text-red-600">{previewError}</p>}
        {ambience.sound !== 'off' && (
          <p className="mt-3 text-xs text-ink-500">
            Realtime engines (Twilio/Plivo media streams) hear it continuously. On the standard pipeline it is mixed into the agent’s ElevenLabs speech; pauses while the caller talks and carrier-voice fallbacks stay quiet. Not available on OpenAI SIP calls.
          </p>
        )}
      </Card>

      <Card>
        <CardHeader icon={PhoneCall} title="Telephony route" description="Which carrier places this agent’s outbound calls." />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Route">
            <Select
              disabled={ro}
              value={telephony.provider}
              onChange={(e) => setC({ telephony: { provider: e.target.value, sipTrunkId: e.target.value === 'sip' ? telephony.sipTrunkId : null } })}
              options={[
                { value: 'default', label: 'Workspace default' },
                { value: 'twilio', label: 'Twilio' },
                { value: 'plivo', label: 'Plivo' },
                { value: 'sip', label: 'SIP trunk' },
              ]}
            />
          </Field>
          {telephony.provider === 'sip' && (
            <Field label="SIP trunk" required hint={trunksQ.isError ? 'SIP trunks are not available in this workspace yet.' : undefined}>
              <Select
                disabled={ro || trunksQ.isError}
                value={telephony.sipTrunkId ?? ''}
                onChange={(e) => setC({ telephony: { ...telephony, sipTrunkId: e.target.value || null } })}
                options={[{ value: '', label: trunksQ.isLoading ? 'Loading trunks…' : 'Choose a trunk…' }, ...(trunksQ.data?.items ?? []).filter((t) => t.isActive !== false).map((t) => ({ value: t.id, label: t.name }))]}
              />
            </Field>
          )}
        </div>
      </Card>

      <Card>
        <CardHeader icon={ClipboardList} title="Forms" description="Forms this agent may fill in from the conversation." />
        {formsQ.isError ? (
          <p className="text-sm text-ink-500">Forms are not available in this workspace yet.</p>
        ) : !formsQ.data?.items.length ? (
          <p className="text-sm text-ink-500">{formsQ.isLoading ? 'Loading forms…' : 'No forms yet. Create one under Forms to let agents capture structured details.'}</p>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2">
            {formsQ.data.items.map((f) => {
              const ids: string[] = c.formIds ?? [];
              const on = ids.includes(f.id);
              return (
                <label key={f.id} className={cn('flex cursor-pointer items-center gap-2.5 rounded-xl border p-3 text-sm', on ? 'border-brand-400 bg-brand-50/50' : 'border-ink-200 hover:border-ink-300', ro && 'pointer-events-none opacity-70')}>
                  <Checkbox checked={on} disabled={ro || (!on && ids.length >= 10)} onChange={(v) => setC({ formIds: v ? [...ids, f.id] : ids.filter((x) => x !== f.id) })} />
                  <span className="truncate font-medium text-ink-800">{f.name}</span>
                </label>
              );
            })}
          </div>
        )}
      </Card>
    </>
  );
}
