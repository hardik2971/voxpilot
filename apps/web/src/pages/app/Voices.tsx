import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AudioLines, Bot, CheckCircle2, ChevronDown, Info, MoreHorizontal, Pencil, Play, Square, Trash2, Wand2, Zap } from 'lucide-react';
import { toast } from 'sonner';
import { api, errorMessage } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { cn, titleCase } from '../../lib/format';
import { Badge, Button, Callout, Dropdown, EmptyState, ErrorState, IconButton, PageHeader, SearchInput, Select, Skeleton, Waveform, useConfirm } from '../../components/ui';
import { useBranding } from '../../lib/branding';
import { CloneVoiceModal, RenameCloneModal, useClones } from './voices-clone';
import { playVoicePreview, stopPreview, type VoiceInfo, type VoicesResponse } from './agents/voicePreview';
import type { AgentRow } from './agents/AgentsList';

export default function Voices() {
  const { can } = useAuth();
  const manage = can('agents.manage');
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const [gender, setGender] = useState('');
  const [accent, setAccent] = useState('');
  const [language, setLanguage] = useState('');
  const [playing, setPlaying] = useState<string | null>(null);
  const [mode, setMode] = useState<Record<string, string>>({});
  const { pluginEnabled } = useBranding();
  const confirm = useConfirm();
  const canClone = can('voices.clone') && pluginEnabled('voice_cloning');
  const [cloneOpen, setCloneOpen] = useState(false);
  const [renaming, setRenaming] = useState<VoiceInfo | null>(null);
  const clones = useClones(canClone);
  const removeClone = useMutation({
    mutationFn: (v: VoiceInfo) => api.delete(`/providers/voices/clones/${v.cloneId}`),
    onSuccess: (_d, v) => {
      toast.success(`Deleted ${v.name}`);
      qc.invalidateQueries({ queryKey: ['voices'] });
      qc.invalidateQueries({ queryKey: ['voice-clones'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const askDelete = async (v: VoiceInfo) => {
    if (await confirm({ title: `Delete ${v.name}?`, message: v.sandbox ? 'The sandbox clone and its uploaded samples are removed.' : 'The voice is deleted at ElevenLabs and its samples are removed. Agents using it fall back to the carrier voice until you pick another.', confirmLabel: 'Delete voice', tone: 'danger' })) removeClone.mutate(v);
  };

  const voices = useQuery({ queryKey: ['voices'], queryFn: () => api.get<VoicesResponse>('/providers/voices'), staleTime: 300_000 });
  const agents = useQuery({ queryKey: ['agents', '', 'all'], queryFn: () => api.get<{ items: AgentRow[] }>('/agents'), enabled: manage });

  const all = voices.data?.items ?? [];
  const accents = useMemo(() => [...new Set(all.map((v) => v.accent).filter(Boolean))].sort() as string[], [all]);
  const genders = useMemo(() => [...new Set(all.map((v) => v.gender).filter(Boolean))].sort() as string[], [all]);
  const langs = useMemo(() => [...new Set(all.flatMap((v) => v.languages))].sort(), [all]);
  const filtered = all.filter(
    (v) =>
      (!q || `${v.name} ${v.description} ${v.accent} ${v.useCase}`.toLowerCase().includes(q.toLowerCase())) &&
      (!gender || v.gender === gender) &&
      (!accent || v.accent === accent) &&
      (!language || v.languages.includes(language) || !v.languages.length),
  );
  const usage = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const a of agents.data?.items ?? []) {
      const id = a.config?.voice?.voiceId;
      if (id) m.set(id, [...(m.get(id) ?? []), a.name]);
    }
    return m;
  }, [agents.data]);

  const assign = useMutation({
    mutationFn: ({ agent, voice }: { agent: AgentRow; voice: VoiceInfo }) => api.patch(`/agents/${agent.id}`, { config: { voice: { ...(agent.config?.voice ?? {}), voiceId: voice.voiceId, voiceName: voice.name, provider: voice.provider } } }),
    onSuccess: (_d, { agent, voice }) => {
      toast.success(`${voice.name} is now the voice of ${agent.name}`, { description: 'Publish the agent to use it on live calls.' });
      qc.invalidateQueries({ queryKey: ['agents'] });
      qc.invalidateQueries({ queryKey: ['agent', agent.id] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const play = async (v: VoiceInfo) => {
    if (playing === v.voiceId) {
      stopPreview();
      setPlaying(null);
      return;
    }
    setPlaying(v.voiceId);
    try {
      const m = await playVoicePreview(v);
      setMode((s) => ({ ...s, [v.voiceId]: m }));
    } catch {
      toast.error('Could not play the preview');
    } finally {
      setTimeout(() => setPlaying((p) => (p === v.voiceId ? null : p)), 300);
    }
  };

  const live = voices.data?.source === 'elevenlabs';

  return (
    <div>
      <PageHeader
        title="Voice Library"
        description="Browse provider voices, preview them and assign them to agents. Catalogs are fetched live from your voice provider."
        badge={voices.data && <Badge tone={live ? 'green' : 'amber'} dot>{live ? 'ElevenLabs connected' : 'Demo catalog'}</Badge>}
        actions={
          canClone && (
            <Button icon={Wand2} onClick={() => setCloneOpen(true)}>
              Clone a voice{clones.data && clones.data.limit >= 0 ? ` (${clones.data.used}/${clones.data.limit})` : ''}
            </Button>
          )
        }
      />
      {canClone && <CloneVoiceModal open={cloneOpen} onClose={() => setCloneOpen(false)} clones={clones.data} />}
      <RenameCloneModal voice={renaming} onClose={() => setRenaming(null)} />
      {voices.data && !live && (
        <div className="mb-5">
          <Callout tone="blue" icon={Info} title="You're viewing the demo voice catalog">
            Connect ElevenLabs to unlock its full, live voice catalog with studio-quality previews: a platform admin can add a key in <b>Super Admin → Providers & Keys</b>, or set <code className="rounded bg-white/70 px-1">ELEVENLABS_API_KEY</code> on the server. Demo previews use your browser's speech engine.
            {voices.data.error && <span className="mt-1 block text-xs">Provider error: {voices.data.error}</span>}
          </Callout>
        </div>
      )}
      <div className="vp-card mb-5 grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-[1fr_180px_180px_180px]">
        <SearchInput value={q} onChange={setQ} placeholder="Search by name, style or use case…" />
        <Select aria-label="Gender" value={gender} onChange={(e) => setGender(e.target.value)}>
          <option value="">All genders</option>
          {genders.map((g) => (
            <option key={g} value={g}>
              {titleCase(g)}
            </option>
          ))}
        </Select>
        <Select aria-label="Accent" value={accent} onChange={(e) => setAccent(e.target.value)}>
          <option value="">All accents</option>
          {accents.map((a) => (
            <option key={a} value={a}>
              {a}
            </option>
          ))}
        </Select>
        <Select aria-label="Language" value={language} onChange={(e) => setLanguage(e.target.value)}>
          <option value="">All languages</option>
          {langs.map((l) => (
            <option key={l} value={l}>
              {l.toUpperCase()}
            </option>
          ))}
        </Select>
      </div>

      {voices.error ? (
        <div className="vp-card">
          <ErrorState error={voices.error} onRetry={voices.refetch} />
        </div>
      ) : voices.isLoading ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <Skeleton key={i} className="h-52 rounded-2xl" />
          ))}
        </div>
      ) : !filtered.length ? (
        <div className="vp-card">
          <EmptyState icon={AudioLines} title="No voices match your filters" description="Try clearing a filter or searching for a different style." />
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {filtered.map((v) => {
            const isPlaying = playing === v.voiceId;
            const usedBy = usage.get(v.voiceId) ?? [];
            return (
              <div key={v.voiceId} className={cn('vp-card flex flex-col p-5 transition', isPlaying && 'ring-2 ring-brand-400')}>
                <div className="flex items-start gap-3">
                  <button
                    onClick={() => play(v)}
                    aria-label={isPlaying ? `Stop ${v.name}` : `Preview ${v.name}`}
                    className="relative inline-flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-brand-500 to-accent-500 text-white shadow-[var(--shadow-glow)] transition hover:scale-105"
                  >
                    {isPlaying ? <Waveform bars={5} /> : <Play size={22} className="ml-0.5" />}
                  </button>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <h3 className="truncate text-base font-semibold text-ink-950">{v.name}</h3>
                      {v.cloneId ? <Badge tone={v.sandbox ? 'amber' : 'brand'}>{v.sandbox ? 'Sandbox clone' : 'Cloned'}</Badge> : v.provider === 'elevenlabs' && <Badge tone="brand">{titleCase(v.category)}</Badge>}
                    </div>
                    <p className="mt-0.5 line-clamp-2 text-sm text-ink-500">{v.description || 'Natural conversational voice'}</p>
                  </div>
                </div>
                <div className="mt-4 flex flex-wrap gap-1.5">
                  {v.gender && <Badge tone="gray">{titleCase(v.gender)}</Badge>}
                  {v.accent && <Badge tone="gray">{v.accent}</Badge>}
                  {v.age && <Badge tone="gray">{titleCase(v.age)}</Badge>}
                  {v.useCase && <Badge tone="cyan">{titleCase(v.useCase)}</Badge>}
                  {v.languages.slice(0, 3).map((l) => (
                    <Badge key={l} tone="gray">
                      {l.toUpperCase()}
                    </Badge>
                  ))}
                </div>
                <div className="mt-auto pt-4">
                  {usedBy.length > 0 && (
                    <div className="mb-3 flex items-center gap-1.5 text-xs text-emerald-700">
                      <CheckCircle2 size={13} /> Used by {usedBy.join(', ')}
                    </div>
                  )}
                  {mode[v.voiceId] === 'browser' && <div className="mb-3 flex items-center gap-1.5 text-[11px] text-ink-400"><Zap size={11} /> Played with browser speech (approximation)</div>}
                  <div className="flex gap-2">
                    <Button size="sm" variant="outline" icon={isPlaying ? Square : Play} onClick={() => play(v)} className="flex-1">
                      {isPlaying ? 'Stop' : 'Preview'}
                    </Button>
                    {manage && (
                      <Dropdown
                        width="w-64"
                        header={<span className="text-xs font-semibold uppercase tracking-wide text-ink-400">Assign to agent</span>}
                        trigger={
                          <Button size="sm" variant="secondary" iconRight={ChevronDown} icon={Bot} loading={assign.isPending && assign.variables?.voice.voiceId === v.voiceId}>
                            Use
                          </Button>
                        }
                        items={
                          agents.data?.items.length
                            ? agents.data.items.map((a) => ({ label: `${a.name}${a.config?.voice?.voiceId === v.voiceId ? ' ✓' : ''}`, icon: Bot, onClick: () => assign.mutate({ agent: a, voice: v }) }))
                            : [{ label: 'No agents yet — create one first', disabled: true }]
                        }
                      />
                    )}
                    {v.cloneId && canClone && (
                      <Dropdown
                        trigger={<IconButton icon={MoreHorizontal} label={`Manage ${v.name}`} size="sm" />}
                        items={[
                          { label: 'Rename', icon: Pencil, onClick: () => setRenaming(v) },
                          { label: 'Delete', icon: Trash2, danger: true, onClick: () => void askDelete(v) },
                        ]}
                      />
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {manage && agents.data && agents.data.items.length === 0 && (
        <p className="mt-6 text-center text-sm text-ink-500">
          <Link to="/app/agents" className="font-semibold text-brand-700 hover:underline">
            Create an agent
          </Link>{' '}
          to start assigning voices.
        </p>
      )}
    </div>
  );
}
