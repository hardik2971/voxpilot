import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Blocks, Braces, Code2, FileText, Globe2, Layers, MessageCircle, Mic, Network, Puzzle, Save, ShieldCheck, Workflow, type LucideIcon } from 'lucide-react';
import { api, errorMessage } from '../../lib/api';
import { cn, fmtRelative, titleCase } from '../../lib/format';
import { Badge, Button, Callout, Drawer, EmptyState, ErrorState, PageHeader, Segmented, Skeleton, Switch, Textarea, useConfirm } from '../../components/ui';
import { ReadOnlyNote, useIsSuper } from './admin-shared';

interface PluginRow {
  key: string;
  name: string;
  description: string;
  category: string;
  version: string;
  enabled: boolean;
  isCore: boolean;
  config: Record<string, unknown>;
  features: string[];
  navPaths: string[];
  updatedAt: string;
}

const ICONS: Record<string, LucideIcon> = {
  flow_builder: Workflow,
  realtime_voice: Mic,
  sip_trunking: Network,
  website_widget: Globe2,
  forms: FileText,
  google_workspace: Layers,
  whatsapp: MessageCircle,
  kyc: ShieldCheck,
  rest_api: Code2,
  pdf_reports: FileText,
};

function ConfigDrawer({ plugin, onClose, readOnly }: { plugin: PluginRow | null; onClose: () => void; readOnly: boolean }) {
  const qc = useQueryClient();
  const [text, setText] = useState('{}');
  useEffect(() => setText(JSON.stringify(plugin?.config ?? {}, null, 2)), [plugin]);
  const parsed = useMemo(() => {
    try {
      const v = JSON.parse(text);
      if (!v || typeof v !== 'object' || Array.isArray(v)) return { error: 'Configuration must be a JSON object' } as const;
      if (text.length > 16_000) return { error: 'Configuration must be under 16 KB' } as const;
      return { value: v as Record<string, unknown> } as const;
    } catch (e) {
      return { error: (e as Error).message } as const;
    }
  }, [text]);
  const save = useMutation({
    mutationFn: () => api.patch(`/admin/plugins/${plugin!.key}`, { config: 'value' in parsed ? parsed.value : {} }),
    onSuccess: () => {
      toast.success('Plugin configuration saved');
      qc.invalidateQueries({ queryKey: ['admin-plugins'] });
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Drawer
      open={!!plugin}
      onClose={onClose}
      title={plugin ? `${plugin.name} configuration` : ''}
      description="Free-form JSON settings read by this module. Validated as a JSON object, max 16 KB. Secrets belong in Providers & Keys, not here."
      footer={
        !readOnly && (
          <>
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button icon={Save} loading={save.isPending} disabled={'error' in parsed} onClick={() => save.mutate()}>
              Save configuration
            </Button>
          </>
        )
      }
    >
      <Textarea rows={16} spellCheck={false} readOnly={readOnly} className="font-mono text-[12.5px]" value={text} onChange={(e) => setText(e.target.value)} invalid={'error' in parsed} aria-label="Plugin configuration JSON" />
      <div className={cn('mt-2 text-xs', 'error' in parsed ? 'text-red-600' : 'text-emerald-700')}>{'error' in parsed ? parsed.error : 'Valid JSON object'}</div>
      {plugin && plugin.features.length > 0 && (
        <div className="mt-6">
          <div className="mb-2 text-sm font-semibold text-ink-800">Tenant features provided</div>
          <ul className="space-y-1.5 text-sm text-ink-600">
            {plugin.features.map((f) => (
              <li key={f} className="flex gap-2">
                <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-brand-500" />
                {f}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Drawer>
  );
}

export default function AdminPlugins() {
  const isSuper = useIsSuper();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const [filter, setFilter] = useState<'all' | 'enabled' | 'disabled'>('all');
  const [editing, setEditing] = useState<PluginRow | null>(null);
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['admin-plugins'], queryFn: () => api.get<{ items: PluginRow[] }>('/admin/plugins') });
  const toggle = useMutation({
    mutationFn: ({ key, enabled }: { key: string; enabled: boolean }) => api.patch(`/admin/plugins/${key}`, { enabled }),
    onSuccess: (_r, v) => {
      toast.success(v.enabled ? 'Plugin enabled for every workspace' : 'Plugin disabled platform-wide');
      qc.invalidateQueries({ queryKey: ['admin-plugins'] });
      qc.invalidateQueries({ queryKey: ['public-config'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const items = (data?.items ?? []).filter((p) => filter === 'all' || (filter === 'enabled' ? p.enabled : !p.enabled));
  const enabledCount = (data?.items ?? []).filter((p) => p.enabled).length;

  return (
    <div>
      <PageHeader
        title="Plugins"
        description="Registry of VoxPilot's built-in feature modules. Switch a module off to hide it from every workspace and block its API routes; per-plugin JSON settings are stored here. Uploading or running third-party code is intentionally not supported."
        actions={!isSuper && <ReadOnlyNote />}
      />
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <Segmented
          size="sm"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: `All (${data?.items.length ?? 0})` },
            { value: 'enabled', label: `Enabled (${enabledCount})` },
            { value: 'disabled', label: `Disabled (${(data?.items.length ?? 0) - enabledCount})` },
          ]}
        />
        <span className="text-xs text-ink-500">Changes apply platform-wide within ~15 seconds.</span>
      </div>
      {error && <ErrorState error={error} onRetry={refetch} />}
      {isLoading && (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <Skeleton key={i} className="h-56" />
          ))}
        </div>
      )}
      {data && items.length === 0 && <EmptyState icon={Puzzle} title="No plugins match this filter" />}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {items.map((p) => {
          const Icon = ICONS[p.key] ?? Blocks;
          const configKeys = Object.keys(p.config ?? {}).length;
          return (
            <div key={p.key} className={cn('vp-card flex flex-col p-5 transition', !p.enabled && 'bg-ink-50/60')}>
              <div className="flex items-start gap-3">
                <span className={cn('inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl', p.enabled ? 'bg-brand-50 text-brand-700' : 'bg-ink-100 text-ink-400')}>
                  <Icon size={20} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <h3 className="font-semibold text-ink-900">{p.name}</h3>
                    <span className="font-mono text-[11px] text-ink-400">v{p.version}</span>
                  </div>
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    <Badge tone="gray">{titleCase(p.category)}</Badge>
                    <Badge tone={p.enabled ? 'green' : 'gray'} dot>
                      {p.enabled ? 'Enabled' : 'Disabled'}
                    </Badge>
                  </div>
                </div>
                <Switch
                  checked={p.enabled}
                  disabled={!isSuper || (toggle.isPending && toggle.variables?.key === p.key)}
                  onChange={async (v) => {
                    const ok = v
                      ? await confirm({ title: `Enable ${p.name}?`, message: 'The feature becomes available to every workspace immediately.', confirmLabel: 'Enable' })
                      : await confirm({ title: `Disable ${p.name}?`, message: `Workspaces lose access to: ${p.features.join(', ') || 'this module'}. Data is kept and returns when re-enabled.`, tone: 'danger', confirmLabel: 'Disable' });
                    if (ok) toggle.mutate({ key: p.key, enabled: v });
                  }}
                />
              </div>
              <p className="mt-3 text-sm leading-relaxed text-ink-600">{p.description}</p>
              {p.features.length > 0 && (
                <div className="mt-3">
                  <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-ink-400">Tenant features that depend on it</div>
                  <div className="flex flex-wrap gap-1.5">
                    {p.features.map((f) => (
                      <span key={f} className="rounded-md bg-white px-2 py-0.5 text-xs text-ink-700 ring-1 ring-ink-200">
                        {f}
                      </span>
                    ))}
                  </div>
                </div>
              )}
              <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-ink-100 pt-3 text-xs text-ink-500">
                <span className="font-mono">{p.key}</span>
                <span className="flex items-center gap-2">
                  {p.updatedAt && <span>Updated {fmtRelative(p.updatedAt)}</span>}
                  <Button size="xs" variant="outline" icon={Braces} onClick={() => setEditing(p)}>
                    Config{configKeys ? ` (${configKeys})` : ''}
                  </Button>
                </span>
              </div>
            </div>
          );
        })}
      </div>
      <div className="mt-6">
        <Callout tone="blue" icon={ShieldCheck} title="How plugins are enforced">
          Disabled modules disappear from the tenant sidebar and their API routes answer <code className="font-mono text-xs">403 plugin_disabled</code>. Existing tenant data is never deleted.
        </Callout>
      </div>
      <ConfigDrawer plugin={editing} onClose={() => setEditing(null)} readOnly={!isSuper} />
    </div>
  );
}
