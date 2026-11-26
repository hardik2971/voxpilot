import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Globe, RefreshCw, Settings2 } from 'lucide-react';
import { toast } from 'sonner';
import { CRAWL_DEFAULT_MAX_PAGES, CRAWL_HARD_MAX_PAGES, CRAWL_MAX_DEPTH, KNOWLEDGE_PAGE_STATUSES } from '@voxpilot/shared';
import { api, errorMessage } from '../../lib/api';
import { fmtBytes, fmtRelative, formatNumber } from '../../lib/format';
import { Badge, Button, Checkbox, Field, Input, Pagination, Progress, Segmented, Select, Switch, Textarea } from '../../components/ui';

/** Website (whole-site crawl) knowledge sources: add form, crawl progress and per-page status. */

export interface WebsiteFormValue {
  startUrl: string;
  name: string;
  useSitemap: boolean;
  includeSubdomains: boolean;
  include: string;
  exclude: string;
  maxPages: number;
  maxDepth: number;
  refreshIntervalHours: number;
  authorized: boolean;
}

export const defaultWebsiteForm = (): WebsiteFormValue => ({ startUrl: '', name: '', useSitemap: true, includeSubdomains: false, include: '', exclude: '', maxPages: CRAWL_DEFAULT_MAX_PAGES, maxDepth: 3, refreshIntervalHours: 0, authorized: false });

const lines = (s: string) =>
  s
    .split(/[\n,]/)
    .map((x) => x.trim())
    .filter(Boolean)
    .slice(0, 20);

export const websiteFormValid = (v: WebsiteFormValue) => /^https?:\/\/.+/.test(v.startUrl.trim()) && v.authorized && v.maxPages >= 1;

export const websitePayload = (v: WebsiteFormValue) => ({
  type: 'website',
  startUrl: v.startUrl.trim(),
  name: v.name.trim() || undefined,
  useSitemap: v.useSitemap,
  includeSubdomains: v.includeSubdomains,
  includePatterns: lines(v.include),
  excludePatterns: lines(v.exclude),
  maxPages: Math.min(CRAWL_HARD_MAX_PAGES, Math.max(1, Math.round(v.maxPages))),
  maxDepth: Math.min(CRAWL_MAX_DEPTH, Math.max(0, Math.round(v.maxDepth))),
  refreshIntervalHours: v.refreshIntervalHours,
  authorized: true,
});

const REFRESH_OPTIONS = [
  { value: '0', label: 'Manual only' },
  { value: '24', label: 'Daily' },
  { value: '168', label: 'Weekly' },
  { value: '720', label: 'Monthly' },
];

export function WebsiteForm({ value, onChange }: { value: WebsiteFormValue; onChange: (v: WebsiteFormValue) => void }) {
  const set = <K extends keyof WebsiteFormValue>(k: K, v: WebsiteFormValue[K]) => onChange({ ...value, [k]: v });
  return (
    <div className="space-y-4">
      <Field label="Start URL" required hint="We crawl pages on this site only. Private networks, localhost and cloud metadata addresses are blocked; robots.txt is always respected.">
        <Input icon={Globe} value={value.startUrl} onChange={(e) => set('startUrl', e.target.value)} placeholder="https://www.example.com/" />
      </Field>
      <Field label="Display name">
        <Input value={value.name} onChange={(e) => set('name', e.target.value)} placeholder="Defaults to the site address" />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Max pages" hint={`Up to ${CRAWL_HARD_MAX_PAGES} (your plan may allow fewer).`}>
          <Input type="number" min={1} max={CRAWL_HARD_MAX_PAGES} value={value.maxPages} onChange={(e) => set('maxPages', Number(e.target.value))} />
        </Field>
        <Field label="Max link depth" hint="0 = only the start page.">
          <Input type="number" min={0} max={CRAWL_MAX_DEPTH} value={value.maxDepth} onChange={(e) => set('maxDepth', Number(e.target.value))} />
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Only include paths" hint="One per line, e.g. /docs/* (empty = whole site)">
          <Textarea rows={3} value={value.include} onChange={(e) => set('include', e.target.value)} placeholder="/help/*" />
        </Field>
        <Field label="Exclude paths" hint="One per line, e.g. /blog/*">
          <Textarea rows={3} value={value.exclude} onChange={(e) => set('exclude', e.target.value)} placeholder="/careers/*" />
        </Field>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Switch checked={value.useSitemap} onChange={(v) => set('useSitemap', v)} label="Use sitemap.xml" description="Also discover pages listed in the sitemap." />
        <Switch checked={value.includeSubdomains} onChange={(v) => set('includeSubdomains', v)} label="Include subdomains" description="e.g. help.example.com" />
      </div>
      <Field label="Automatic re-crawl" hint="Only pages whose content changed are re-embedded.">
        <Select value={String(value.refreshIntervalHours)} onChange={(e) => set('refreshIntervalHours', Number(e.target.value))} options={REFRESH_OPTIONS} />
      </Field>
      <Checkbox checked={value.authorized} onChange={(v) => set('authorized', v)} label="I am authorized to use this website's content for my AI agents." />
    </div>
  );
}

export interface CrawlProgress {
  phase?: string;
  discovered?: number;
  fetched?: number;
  indexed?: number;
  unchanged?: number;
  skipped?: number;
  failed?: number;
  removed?: number;
  maxPages?: number;
  capped?: boolean;
  finishedAt?: string;
}

const PHASE_LABEL: Record<string, string> = { queued: 'Queued', starting: 'Starting', discovering: 'Reading sitemap', crawling: 'Crawling', done: 'Finished', failed: 'Failed' };

export function CrawlProgressBar({ progress, compact }: { progress: CrawlProgress | null | undefined; compact?: boolean }) {
  if (!progress?.phase) return null;
  const running = ['queued', 'starting', 'discovering', 'crawling'].includes(progress.phase);
  const total = Math.max(1, Math.min(progress.maxPages ?? 1, Math.max(progress.discovered ?? 0, progress.fetched ?? 0)));
  const ratio = progress.phase === 'done' ? 1 : (progress.fetched ?? 0) / total;
  if (compact)
    return running ? (
      <div className="mt-1 flex items-center gap-2 text-[11px] text-ink-500">
        <Progress size="sm" className="w-24" value={ratio} />
        {PHASE_LABEL[progress.phase]} · {progress.fetched ?? 0}/{total}
      </div>
    ) : null;
  return (
    <div className="rounded-xl border border-ink-200 p-4">
      <div className="mb-2 flex items-center justify-between text-sm">
        <span className="font-semibold text-ink-900">{PHASE_LABEL[progress.phase] ?? progress.phase}</span>
        <span className="text-ink-500">
          {formatNumber(progress.fetched ?? 0)} fetched · {formatNumber(progress.discovered ?? 0)} discovered · cap {formatNumber(progress.maxPages ?? 0)}
        </span>
      </div>
      <Progress value={ratio} tone={progress.phase === 'failed' ? 'red' : running ? 'brand' : 'green'} />
      <div className="mt-3 flex flex-wrap gap-2 text-xs">
        <Badge tone="green">{progress.indexed ?? 0} indexed</Badge>
        <Badge tone="gray">{progress.unchanged ?? 0} unchanged</Badge>
        <Badge tone="amber">{progress.skipped ?? 0} skipped</Badge>
        <Badge tone="red">{progress.failed ?? 0} failed</Badge>
        {!!progress.removed && <Badge tone="gray">{progress.removed} removed</Badge>}
        {progress.capped && <Badge tone="amber">Page cap reached</Badge>}
      </div>
    </div>
  );
}

interface PageRow {
  id: string;
  url: string;
  canonicalUrl: string;
  title: string | null;
  depth: number;
  status: string;
  httpStatus: number | null;
  chunkCount: number;
  sizeBytes: number;
  error: string | null;
  lastFetchedAt: string | null;
}

const PAGE_TONE: Record<string, 'green' | 'gray' | 'amber' | 'red' | 'blue'> = { indexed: 'green', unchanged: 'blue', skipped: 'amber', failed: 'red', removed: 'gray', pending: 'gray' };

export function WebsitePages({ source, manage }: { source: { id: string; status: string; options?: any; progress?: CrawlProgress; nextRefreshAt?: string | null }; manage: boolean }) {
  const qc = useQueryClient();
  const [status, setStatus] = useState<string>('all');
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState(false);
  const running = source.status === 'processing' || source.status === 'pending';
  const { data } = useQuery({
    queryKey: ['knowledge-pages', source.id, status, page],
    queryFn: () => api.get<{ items: PageRow[]; total: number; page: number; pageCount: number; pageSize: number; counts: Record<string, number> }>(`/knowledge/sources/${source.id}/pages`, { status: status === 'all' ? undefined : status, page, pageSize: 25 }),
    refetchInterval: running ? 3000 : false,
  });
  const opts = source.options ?? {};
  const [form, setForm] = useState({ maxPages: opts.maxPages ?? CRAWL_DEFAULT_MAX_PAGES, maxDepth: opts.maxDepth ?? 3, include: (opts.includePatterns ?? []).join('\n'), exclude: (opts.excludePatterns ?? []).join('\n'), refreshIntervalHours: opts.refreshIntervalHours ?? 0 });
  const save = useMutation({
    mutationFn: () => api.patch(`/knowledge/sources/${source.id}/crawl-settings`, { maxPages: Number(form.maxPages), maxDepth: Number(form.maxDepth), includePatterns: lines(form.include), excludePatterns: lines(form.exclude), refreshIntervalHours: Number(form.refreshIntervalHours) }),
    onSuccess: () => {
      toast.success('Crawl settings saved — they apply on the next crawl');
      setEditing(false);
      qc.invalidateQueries({ queryKey: ['knowledge'] });
      qc.invalidateQueries({ queryKey: ['knowledge-source', source.id] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const recrawl = useMutation({
    mutationFn: () => api.post(`/knowledge/sources/${source.id}/reindex`),
    onSuccess: () => {
      toast.success('Re-crawl started — only changed pages are re-embedded');
      qc.invalidateQueries({ queryKey: ['knowledge'] });
      qc.invalidateQueries({ queryKey: ['knowledge-source', source.id] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const counts = data?.counts ?? {};
  return (
    <div className="space-y-4">
      <CrawlProgressBar progress={source.progress} />
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-500">
        <span>
          {opts.refreshIntervalHours ? `Re-crawls every ${opts.refreshIntervalHours === 24 ? 'day' : opts.refreshIntervalHours === 168 ? 'week' : opts.refreshIntervalHours === 720 ? 'month' : `${opts.refreshIntervalHours} h`}` : 'Manual re-crawl'}
          {source.nextRefreshAt ? ` · next ${fmtRelative(source.nextRefreshAt)}` : ''}
        </span>
        {manage && (
          <div className="flex gap-2">
            <Button size="sm" variant="outline" icon={Settings2} onClick={() => setEditing((x) => !x)}>
              Crawl settings
            </Button>
            <Button size="sm" icon={RefreshCw} loading={recrawl.isPending} disabled={running} onClick={() => recrawl.mutate()}>
              Re-crawl
            </Button>
          </div>
        )}
      </div>
      {editing && (
        <div className="space-y-3 rounded-xl border border-ink-200 bg-ink-50/60 p-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Max pages">
              <Input type="number" min={1} max={CRAWL_HARD_MAX_PAGES} value={form.maxPages} onChange={(e) => setForm({ ...form, maxPages: Number(e.target.value) })} />
            </Field>
            <Field label="Max depth">
              <Input type="number" min={0} max={CRAWL_MAX_DEPTH} value={form.maxDepth} onChange={(e) => setForm({ ...form, maxDepth: Number(e.target.value) })} />
            </Field>
            <Field label="Re-crawl">
              <Select value={String(form.refreshIntervalHours)} onChange={(e) => setForm({ ...form, refreshIntervalHours: Number(e.target.value) })} options={REFRESH_OPTIONS} />
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Only include paths">
              <Textarea rows={2} value={form.include} onChange={(e) => setForm({ ...form, include: e.target.value })} />
            </Field>
            <Field label="Exclude paths">
              <Textarea rows={2} value={form.exclude} onChange={(e) => setForm({ ...form, exclude: e.target.value })} />
            </Field>
          </div>
          <div className="flex justify-end">
            <Button size="sm" loading={save.isPending} onClick={() => save.mutate()}>
              Save settings
            </Button>
          </div>
        </div>
      )}
      <div>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-sm font-semibold text-ink-900">Pages</h4>
          <Segmented
            size="sm"
            value={status}
            onChange={(v) => {
              setStatus(v);
              setPage(1);
            }}
            options={[{ value: 'all', label: 'All' }, ...KNOWLEDGE_PAGE_STATUSES.filter((s) => s !== 'pending' && counts[s]).map((s) => ({ value: s, label: `${s[0]!.toUpperCase()}${s.slice(1)} (${counts[s]})` }))]}
          />
        </div>
        {!data?.items.length ? (
          <p className="text-sm text-ink-500">{running ? 'Crawling… pages appear here as they are fetched.' : 'No pages yet.'}</p>
        ) : (
          <ul className="divide-y divide-ink-100 rounded-xl border border-ink-200">
            {data.items.map((p) => (
              <li key={p.id} className="flex items-start justify-between gap-3 px-3 py-2.5">
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium text-ink-900">{p.title || p.canonicalUrl}</div>
                  <a href={p.url} target="_blank" rel="noreferrer noopener" className="block truncate text-xs text-brand-700 hover:underline">
                    {p.canonicalUrl}
                  </a>
                  {p.error && <div className="mt-0.5 truncate text-xs text-ink-500" title={p.error}>{p.error}</div>}
                </div>
                <div className="shrink-0 text-right">
                  <Badge tone={PAGE_TONE[p.status] ?? 'gray'}>{p.status}</Badge>
                  <div className="mt-1 text-[11px] text-ink-400">
                    {p.chunkCount ? `${p.chunkCount} chunks · ${fmtBytes(p.sizeBytes)}` : p.httpStatus ? `HTTP ${p.httpStatus}` : ''}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
        {data && <div className="mt-2"><Pagination page={data.page} pageCount={data.pageCount} total={data.total} pageSize={data.pageSize} onPage={setPage} /></div>}
      </div>
    </div>
  );
}
