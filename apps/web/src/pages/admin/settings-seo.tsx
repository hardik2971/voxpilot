import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { FileCode2, Globe, Save, Search } from 'lucide-react';
import { api, errorMessage } from '../../lib/api';
import { cn } from '../../lib/format';
import { Callout, Card, CardHeader, Field, Input, Button, Switch, Tabs, Textarea } from '../../components/ui';
import { JsonView } from './admin-shared';

export interface SeoSettings {
  siteTitle: string;
  metaDescription: string;
  keywords: string;
  ogImageUrl: string;
  canonicalUrl: string;
  allowIndexing: boolean;
  robotsExtra: string;
  sitemapExtraPaths: string[];
}

function Counter({ n, max, warn }: { n: number; max: number; warn: number }) {
  return <span className={cn('text-[11px]', n > max ? 'text-red-600' : n > warn ? 'text-amber-600' : 'text-ink-400')}>{n}/{max}</span>;
}

export function SeoPanel({ value, readOnly }: { value: SeoSettings; readOnly: boolean }) {
  const qc = useQueryClient();
  const [s, setS] = useState(value);
  const [paths, setPaths] = useState(value.sitemapExtraPaths.join('\n'));
  const [previewTab, setPreviewTab] = useState('robots');
  useEffect(() => {
    setS(value);
    setPaths(value.sitemapExtraPaths.join('\n'));
  }, [value]);
  const draft: SeoSettings = { ...s, sitemapExtraPaths: paths.split(/\r?\n/).map((p) => p.trim()).filter(Boolean) };
  const dirty = JSON.stringify(draft) !== JSON.stringify(value);
  const preview = useQuery({ queryKey: ['admin-seo-preview'], queryFn: () => api.get<{ robots: string; sitemap: string; servedAtRoot: boolean }>('/admin/seo/preview') });
  const save = useMutation({
    mutationFn: () => api.patch('/admin/settings/seo', draft),
    onSuccess: () => {
      toast.success('SEO settings saved');
      qc.invalidateQueries({ queryKey: ['admin-settings'] });
      qc.invalidateQueries({ queryKey: ['admin-seo-preview'] });
      qc.invalidateQueries({ queryKey: ['public-config'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const badPath = draft.sitemapExtraPaths.find((p) => !/^\/[A-Za-z0-9\-._~/%]*$/.test(p));
  const host = (() => {
    try {
      return new URL(s.canonicalUrl || window.location.origin).host;
    } catch {
      return window.location.host;
    }
  })();
  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)]">
      <Card>
        <CardHeader
          title="Search & social"
          description="Meta tags injected into every public page, robots.txt rules and the XML sitemap."
          icon={Search}
          actions={
            !readOnly && (
              <Button size="sm" icon={Save} disabled={!dirty || !!badPath} loading={save.isPending} onClick={() => save.mutate()}>
                Save
              </Button>
            )
          }
        />
        <div className="grid gap-4">
          <Field label={<span className="flex items-center justify-between">Site title <Counter n={s.siteTitle.length} max={120} warn={60} /></span>}>
            <Input disabled={readOnly} maxLength={120} value={s.siteTitle} onChange={(e) => setS({ ...s, siteTitle: e.target.value })} />
          </Field>
          <Field label={<span className="flex items-center justify-between">Meta description <Counter n={s.metaDescription.length} max={300} warn={160} /></span>}>
            <Textarea rows={3} disabled={readOnly} maxLength={300} value={s.metaDescription} onChange={(e) => setS({ ...s, metaDescription: e.target.value })} />
          </Field>
          <Field label="Keywords" hint="Comma-separated">
            <Input disabled={readOnly} maxLength={500} value={s.keywords} onChange={(e) => setS({ ...s, keywords: e.target.value })} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Social share image" hint="Path (/social-card.png) or https:// URL · 1200×630">
              <Input disabled={readOnly} value={s.ogImageUrl} onChange={(e) => setS({ ...s, ogImageUrl: e.target.value })} />
            </Field>
            <Field label="Canonical site URL" hint="Defaults to APP_URL when empty">
              <Input disabled={readOnly} value={s.canonicalUrl} placeholder="https://www.example.com" onChange={(e) => setS({ ...s, canonicalUrl: e.target.value })} />
            </Field>
          </div>
          <Switch disabled={readOnly} checked={s.allowIndexing} onChange={(v) => setS({ ...s, allowIndexing: v })} label="Allow search engines to index the public site" description="Off = robots.txt disallows everything, pages get noindex and the sitemap is empty." />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Extra robots.txt rules" hint="One directive per line, e.g. Disallow: /beta">
              <Textarea rows={4} disabled={readOnly} className="font-mono text-xs" value={s.robotsExtra} onChange={(e) => setS({ ...s, robotsExtra: e.target.value })} />
            </Field>
            <Field label="Extra sitemap paths" hint="One path per line, e.g. /blog" error={badPath ? `Invalid path: ${badPath}` : null}>
              <Textarea rows={4} disabled={readOnly} className="font-mono text-xs" value={paths} onChange={(e) => setPaths(e.target.value)} />
            </Field>
          </div>
        </div>
      </Card>
      <div className="space-y-6">
        <Card>
          <CardHeader title="Search result preview" icon={Globe} />
          <div className="rounded-xl border border-ink-100 bg-white p-4">
            <div className="truncate text-xs text-ink-500">{host} › </div>
            <div className="mt-0.5 line-clamp-1 text-lg text-[#1a0dab]">{s.siteTitle || 'Untitled'}</div>
            <div className="mt-0.5 line-clamp-2 text-sm text-ink-600">{s.metaDescription || 'No description'}</div>
          </div>
          {!s.allowIndexing && (
            <div className="mt-3">
              <Callout tone="amber">Indexing is off — search engines are asked not to crawl or index any page.</Callout>
            </div>
          )}
        </Card>
        <Card>
          <CardHeader title="Crawler files" description="Saved settings, as served at /robots.txt and /sitemap.xml." icon={FileCode2} />
          <Tabs className="mb-3" variant="pills" value={previewTab} onChange={setPreviewTab} tabs={[{ id: 'robots', label: 'robots.txt' }, { id: 'sitemap', label: 'sitemap.xml' }]} />
          {preview.data ? (
            <pre className="vp-scroll max-h-[320px] overflow-auto rounded-xl bg-ink-950 p-4 font-mono text-[11.5px] leading-relaxed text-brand-100">{previewTab === 'robots' ? preview.data.robots : preview.data.sitemap}</pre>
          ) : (
            <JsonView value={{ loading: true }} />
          )}
          {preview.data && !preview.data.servedAtRoot && (
            <p className="mt-3 text-xs text-ink-500">
              These files are served from the site root when the API also serves the web app (SERVE_WEB=true, production). In local development the Vite dev server does not proxy them; open them on the API origin instead.
            </p>
          )}
        </Card>
      </div>
    </div>
  );
}
