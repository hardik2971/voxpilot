import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { BarChart3, Bot, Image as ImageIcon, LayoutDashboard, Palette, PhoneCall, RotateCcw, Save, Trash2, Upload } from 'lucide-react';
import { api, errorMessage } from '../../lib/api';
import { DEFAULT_BRANDING, paletteVars, type Branding } from '../../lib/branding';
import { cn } from '../../lib/format';
import { Button, Card, CardHeader, DefaultLogoMark, Field, Input } from '../../components/ui';

const HEX = /^#[0-9a-fA-F]{6}$/;

function ColorField({ label, value, onChange, disabled, hint }: { label: string; value: string; onChange: (v: string) => void; disabled?: boolean; hint?: string }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <Field label={label} hint={hint} error={text && !HEX.test(text) ? 'Use a 6-digit hex colour, e.g. #6D28D9' : null}>
      <div className="flex items-center gap-2">
        <input type="color" aria-label={`${label} picker`} disabled={disabled} value={HEX.test(value) ? value : '#000000'} onChange={(e) => onChange(e.target.value.toUpperCase())} className="h-10 w-12 shrink-0 cursor-pointer rounded-lg border border-ink-200 bg-white p-1 disabled:cursor-not-allowed" />
        <Input
          disabled={disabled}
          value={text}
          maxLength={7}
          className="font-mono uppercase"
          onChange={(e) => {
            const v = e.target.value.startsWith('#') ? e.target.value : `#${e.target.value}`;
            setText(v);
            if (HEX.test(v)) onChange(v.toUpperCase());
          }}
        />
      </div>
    </Field>
  );
}

function AssetField({ kind, url, disabled, onUploaded, onClear }: { kind: 'logo' | 'favicon'; url: string; disabled: boolean; onUploaded: (b: Branding) => void; onClear: () => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const upload = useMutation({
    mutationFn: (file: File) => {
      const fd = new FormData();
      fd.append('file', file);
      return api.upload<{ url: string; branding: Branding }>(`/admin/branding/${kind}`, fd);
    },
    onSuccess: (r) => {
      toast.success(kind === 'logo' ? 'Logo uploaded' : 'Favicon uploaded');
      onUploaded(r.branding);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const accept = kind === 'logo' ? 'image/png,image/svg+xml,image/webp' : 'image/png,image/svg+xml,image/webp,image/x-icon,.ico';
  return (
    <Field label={kind === 'logo' ? 'Logo mark' : 'Favicon'} hint={kind === 'logo' ? 'Square PNG, SVG or WebP · max 1 MB' : 'PNG, SVG, ICO or WebP · max 1 MB'}>
      <div className="flex items-center gap-3">
        <span className="inline-flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-ink-200 bg-ink-50">
          {url ? <img src={url} alt="" className="h-9 w-9 object-contain" /> : kind === 'logo' ? <DefaultLogoMark size={32} /> : <ImageIcon size={18} className="text-ink-400" />}
        </span>
        <input
          ref={ref}
          type="file"
          accept={accept}
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) {
              if (f.size > 1024 * 1024) toast.error('Images must be 1 MB or smaller');
              else upload.mutate(f);
            }
            e.target.value = '';
          }}
        />
        <Button size="sm" variant="outline" icon={Upload} disabled={disabled} loading={upload.isPending} onClick={() => ref.current?.click()}>
          Upload
        </Button>
        {url && (
          <Button size="sm" variant="ghost" icon={Trash2} disabled={disabled} onClick={onClear}>
            Use default
          </Button>
        )}
      </div>
    </Field>
  );
}

/** Mini replica of the app chrome, rendered with the draft palette (CSS variables scoped to this element). */
function Preview({ b }: { b: Branding }) {
  const ref = useRef<HTMLDivElement>(null);
  // Every variable is pinned on the preview element so it shows the draft, not the saved :root palette.
  const vars = paletteVars(b.primaryColor, b.accentColor);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    for (const [k, v] of Object.entries(vars)) el.style.setProperty(k, v);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [b.primaryColor, b.accentColor]);
  const swatches = Object.entries(vars).filter(([k]) => k.startsWith('--color-brand-'));
  const nav = [
    { icon: LayoutDashboard, label: 'Dashboard', active: true },
    { icon: Bot, label: 'AI Agents' },
    { icon: PhoneCall, label: 'Calls' },
    { icon: BarChart3, label: 'Analytics' },
  ];
  return (
    <div ref={ref} className="overflow-hidden rounded-2xl border border-ink-200 shadow-[var(--shadow-card)]">
      <div className="grid grid-cols-[minmax(0,140px)_minmax(0,1fr)] sm:grid-cols-[180px_minmax(0,1fr)]">
        <div className="bg-ink-950 p-3 text-ink-300">
          <div className="mb-4 flex min-w-0 items-center gap-2">
            {b.logoUrl ? <img src={b.logoUrl} alt="" className="h-6 w-6 shrink-0 object-contain" /> : <DefaultLogoMark size={24} />}
            <span className="truncate font-display text-sm font-bold text-white">{b.appName || 'App name'}</span>
          </div>
          <div className="space-y-1">
            {nav.map((n) => (
              <div key={n.label} className={cn('flex items-center gap-2 rounded-lg px-2 py-1.5 text-[11px] font-medium', n.active ? 'bg-gradient-to-r from-brand-600 to-brand-700 text-white' : 'text-ink-300')}>
                <n.icon size={12} className="shrink-0" />
                <span className="truncate">{n.label}</span>
              </div>
            ))}
          </div>
          <div className="mt-4 rounded-xl border border-white/10 bg-gradient-to-br from-brand-700/40 to-brand-900/40 p-2">
            <div className="text-[10px] text-brand-200">Credits</div>
            <div className="font-display text-base font-bold text-white">2,450</div>
          </div>
        </div>
        <div className="min-w-0 bg-ink-50 p-4">
          <div className="text-[10px] font-semibold uppercase tracking-[0.18em] text-brand-700">{b.tagline || 'Tagline'}</div>
          <div className="mt-1 font-display text-lg font-bold text-ink-950">Welcome to {b.appName || 'your platform'}</div>
          <div className="mt-3 flex flex-wrap gap-2">
            <span className="inline-flex h-8 items-center rounded-lg border border-brand-700/60 bg-gradient-to-b from-brand-600 to-brand-700 px-3 text-xs font-medium text-white">Primary action</span>
            <span className="inline-flex h-8 items-center rounded-lg border border-brand-100 bg-brand-50 px-3 text-xs font-medium text-brand-700">Secondary</span>
          </div>
          <div className="mt-3 flex gap-1">
            {swatches.map(([k, v]) => (
              <span key={k} title={`${k.replace('--color-', '')} ${v}`} className="h-5 flex-1 rounded" style={{ background: v }} />
            ))}
          </div>
          <div className="mt-2 h-1.5 w-2/3 rounded-full bg-gradient-to-r from-brand-500 to-accent-500" />
        </div>
      </div>
    </div>
  );
}

export function BrandingPanel({ value, readOnly }: { value: Branding & Record<string, unknown>; readOnly: boolean }) {
  const qc = useQueryClient();
  const pick = (v: Record<string, unknown>): Branding => ({ appName: String(v.appName ?? ''), tagline: String(v.tagline ?? ''), primaryColor: String(v.primaryColor ?? DEFAULT_BRANDING.primaryColor), accentColor: String(v.accentColor ?? DEFAULT_BRANDING.accentColor), logoUrl: String(v.logoUrl ?? ''), faviconUrl: String(v.faviconUrl ?? ''), supportEmail: String(v.supportEmail ?? '') });
  const [b, setB] = useState<Branding>(pick(value));
  useEffect(() => setB(pick(value)), [value]);
  const dirty = JSON.stringify(b) !== JSON.stringify(pick(value));
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['admin-settings'] });
    qc.invalidateQueries({ queryKey: ['public-config'] });
  };
  const save = useMutation({
    mutationFn: (body: Partial<Branding>) => api.patch('/admin/settings/branding', body),
    onSuccess: () => {
      toast.success('Branding saved — applied across the platform');
      refresh();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const valid = HEX.test(b.primaryColor) && HEX.test(b.accentColor) && b.appName.trim().length > 0;
  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <Card>
        <CardHeader
          title="Branding"
          description="White-label the tenant app, admin console, public site, login and emails."
          icon={Palette}
          actions={
            !readOnly && (
              <div className="flex gap-2">
                <Button size="sm" variant="ghost" icon={RotateCcw} onClick={() => setB({ ...DEFAULT_BRANDING, supportEmail: b.supportEmail })}>
                  Defaults
                </Button>
                <Button size="sm" icon={Save} disabled={!dirty || !valid} loading={save.isPending} onClick={() => save.mutate(b)}>
                  Save
                </Button>
              </div>
            )
          }
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="App name" required>
            <Input disabled={readOnly} maxLength={60} value={b.appName} onChange={(e) => setB({ ...b, appName: e.target.value })} />
          </Field>
          <Field label="Tagline">
            <Input disabled={readOnly} maxLength={120} value={b.tagline} onChange={(e) => setB({ ...b, tagline: e.target.value })} />
          </Field>
          <ColorField label="Primary colour" hint="Generates the full 50–950 brand scale" disabled={readOnly} value={b.primaryColor} onChange={(v) => setB({ ...b, primaryColor: v })} />
          <ColorField label="Accent colour" disabled={readOnly} value={b.accentColor} onChange={(v) => setB({ ...b, accentColor: v })} />
          <Field label="Support email" className="sm:col-span-2">
            <Input type="email" disabled={readOnly} value={b.supportEmail} onChange={(e) => setB({ ...b, supportEmail: e.target.value })} placeholder="support@yourdomain.com" />
          </Field>
          <AssetField kind="logo" url={b.logoUrl} disabled={readOnly} onUploaded={(nb) => (setB((x) => ({ ...x, logoUrl: nb.logoUrl })), refresh())} onClear={() => save.mutate({ logoUrl: '' })} />
          <AssetField kind="favicon" url={b.faviconUrl} disabled={readOnly} onUploaded={(nb) => (setB((x) => ({ ...x, faviconUrl: nb.faviconUrl })), refresh())} onClear={() => save.mutate({ faviconUrl: '' })} />
        </div>
      </Card>
      <div>
        <div className="mb-2 flex items-center justify-between">
          <span className="text-sm font-semibold text-ink-800">Live preview</span>
          {dirty && <span className="text-xs text-amber-700">Unsaved changes</span>}
        </div>
        <Preview b={b} />
        <p className="mt-3 text-xs text-ink-500">Uploaded images are validated (type sniffing, SVG sanitising), stored privately and served with cache-busting URLs. Leaving the default colours keeps the original VoxPilot palette exactly.</p>
      </div>
    </div>
  );
}
