import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, BookOpen, FileText, Globe, HardDrive, MoreHorizontal, Network, PenLine, Plus, RefreshCw, Search, ShieldCheck, Trash2, UploadCloud, Eye } from 'lucide-react';
import { toast } from 'sonner';
import { KNOWLEDGE_ALLOWED_EXTENSIONS, KNOWLEDGE_MAX_FILE_BYTES } from '@voxpilot/shared';
import { api, errorMessage } from '../../lib/api';
import { CrawlProgressBar, defaultWebsiteForm, WebsiteForm, websiteFormValid, websitePayload, WebsitePages, type CrawlProgress } from './knowledge-website';
import { useAuth } from '../../lib/auth';
import { cn, fmtBytes, fmtRelative, formatNumber } from '../../lib/format';
import {
  Badge,
  Button,
  Callout,
  Card,
  CardHeader,
  Checkbox,
  DataTable,
  Drawer,
  Dropdown,
  EmptyState,
  ErrorState,
  Field,
  Input,
  Modal,
  PageHeader,
  PermissionDenied,
  Progress,
  Skeleton,
  StatRow,
  StatusBadge,
  Tabs,
  Textarea,
  useConfirm,
  type Column,
} from '../../components/ui';

interface Source {
  id: string;
  type: 'file' | 'url' | 'text' | 'website';
  name: string;
  status: string;
  sourceRef: string | null;
  mimeType: string | null;
  sizeBytes: number;
  chunkCount: number;
  error: string | null;
  embeddingModel: string | null;
  lastIndexedAt: string | null;
  createdAt: string;
  usedByAgents: string[];
  options?: Record<string, unknown>;
  progress?: CrawlProgress;
  nextRefreshAt?: string | null;
}
interface SourcesResponse {
  items: Source[];
  storage: { usedBytes: number; limitBytes: number };
}

const TYPE_ICON = { file: FileText, url: Globe, text: PenLine, website: Network } as const;

function AddSourceModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [tab, setTab] = useState<'file' | 'url' | 'website' | 'text'>('file');
  const [site, setSite] = useState(defaultWebsiteForm);
  const [file, setFile] = useState<File | null>(null);
  const [drag, setDrag] = useState(false);
  const [url, setUrl] = useState('');
  const [urlName, setUrlName] = useState('');
  const [authorized, setAuthorized] = useState(false);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  const reset = () => {
    setFile(null);
    setUrl('');
    setUrlName('');
    setAuthorized(false);
    setTitle('');
    setContent('');
    setSite(defaultWebsiteForm());
  };
  const pick = (f: File | undefined | null) => {
    if (!f) return;
    const ext = f.name.slice(f.name.lastIndexOf('.')).toLowerCase();
    if (!(KNOWLEDGE_ALLOWED_EXTENSIONS as readonly string[]).includes(ext)) return toast.error(`Unsupported file type. Allowed: ${KNOWLEDGE_ALLOWED_EXTENSIONS.join(', ')}`);
    if (f.size > KNOWLEDGE_MAX_FILE_BYTES) return toast.error('File exceeds the 10 MB limit');
    setFile(f);
  };
  const add = useMutation({
    mutationFn: async () => {
      if (tab === 'file') {
        const form = new FormData();
        form.append('file', file!);
        return api.upload('/knowledge/sources', form);
      }
      if (tab === 'url') return api.post('/knowledge/sources', { type: 'url', url: url.trim(), name: urlName.trim() || undefined, authorized: true });
      if (tab === 'website') return api.post('/knowledge/sources', websitePayload(site));
      return api.post('/knowledge/sources', { type: 'text', name: title.trim(), content });
    },
    onSuccess: () => {
      toast.success('Source added — indexing has started');
      qc.invalidateQueries({ queryKey: ['knowledge'] });
      reset();
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const valid = tab === 'file' ? !!file : tab === 'url' ? /^https?:\/\/.+/.test(url.trim()) && authorized : tab === 'website' ? websiteFormValid(site) : title.trim().length >= 2 && content.trim().length >= 20;

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      icon={Plus}
      title="Add knowledge source"
      description="Content is extracted, chunked and embedded so your agents can answer from it."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={add.isPending} disabled={!valid} onClick={() => add.mutate()}>
            Add & index
          </Button>
        </>
      }
    >
      <Tabs
        variant="pills"
        className="mb-5"
        value={tab}
        onChange={(t) => setTab(t as typeof tab)}
        tabs={[
          { id: 'file', label: 'Upload file', icon: UploadCloud },
          { id: 'url', label: 'Single page', icon: Globe },
          { id: 'website', label: 'Whole website', icon: Network },
          { id: 'text', label: 'Write text', icon: PenLine },
        ]}
      />
      {tab === 'file' && (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            pick(e.dataTransfer.files[0]);
          }}
          onClick={() => inputRef.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => e.key === 'Enter' && inputRef.current?.click()}
          className={cn('flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 py-10 text-center transition', drag ? 'border-brand-500 bg-brand-50' : 'border-ink-200 hover:border-brand-300 hover:bg-ink-50')}
        >
          <input ref={inputRef} type="file" className="hidden" accept={KNOWLEDGE_ALLOWED_EXTENSIONS.join(',')} onChange={(e) => pick(e.target.files?.[0])} />
          <span className="mb-3 inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-100 text-brand-700">
            <UploadCloud size={22} />
          </span>
          {file ? (
            <>
              <div className="font-semibold text-ink-900">{file.name}</div>
              <div className="text-sm text-ink-500">{fmtBytes(file.size)} · click to choose a different file</div>
            </>
          ) : (
            <>
              <div className="font-semibold text-ink-900">Drop a file here or click to browse</div>
              <div className="mt-1 text-sm text-ink-500">PDF, DOCX, TXT or Markdown · up to 10 MB</div>
            </>
          )}
        </div>
      )}
      {tab === 'url' && (
        <div className="space-y-4">
          <Field label="Page URL" required hint="Public http(s) pages only. Private networks, localhost and cloud metadata addresses are blocked.">
            <Input icon={Globe} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://www.example.com/faq" />
          </Field>
          <Field label="Display name">
            <Input value={urlName} onChange={(e) => setUrlName(e.target.value)} placeholder="Defaults to the page address" />
          </Field>
          <Checkbox checked={authorized} onChange={setAuthorized} label="I am authorized to use this website's content for my AI agents." />
        </div>
      )}
      {tab === 'website' && <WebsiteForm value={site} onChange={setSite} />}
      {tab === 'text' && (
        <div className="space-y-4">
          <Field label="Title" required>
            <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Return policy" />
          </Field>
          <Field label="Content" required hint={`${formatNumber(content.length)} characters · Q&A formatted text ("Question? Answer.") retrieves best.`}>
            <Textarea rows={10} value={content} onChange={(e) => setContent(e.target.value)} placeholder="Write or paste the information your agent should know…" />
          </Field>
        </div>
      )}
    </Modal>
  );
}

function SourceDrawer({ id, onClose, manage }: { id: string | null; onClose: () => void; manage: boolean }) {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['knowledge-source', id],
    queryFn: () => api.get<any>(`/knowledge/sources/${id}`),
    enabled: !!id,
    refetchInterval: (q) => (['pending', 'processing'].includes((q.state.data as any)?.status) ? 3000 : false),
  });
  return (
    <Drawer open={!!id} onClose={onClose} title={data?.name ?? 'Knowledge source'} description={data && <span className="flex items-center gap-2"><StatusBadge status={data.status} /> {data.chunkCount} chunks</span>} width="max-w-2xl">
      {error ? (
        <ErrorState error={error} onRetry={refetch} />
      ) : isLoading || !data ? (
        <Skeleton className="h-64" />
      ) : (
        <div className="space-y-5">
          <div className="rounded-xl border border-ink-200 px-4 py-1">
            <StatRow label="Type" value={data.type.toUpperCase()} />
            {(data.type === 'url' || data.type === 'website') && <StatRow label={data.type === 'website' ? 'Start URL' : 'URL'} value={<a className="break-all text-brand-700 hover:underline" href={data.sourceRef} target="_blank" rel="noreferrer noopener">{data.sourceRef}</a>} />}
            <StatRow label="Size" value={fmtBytes(data.sizeBytes)} />
            <StatRow label="Embedding model" value={data.embeddingModel ?? '—'} />
            <StatRow label="Last indexed" value={fmtRelative(data.lastIndexedAt)} />
          </div>
          {data.error && (
            <Callout tone="red" icon={AlertCircle} title="Indexing failed">
              {data.error}
            </Callout>
          )}
          {data.type === 'website' && <WebsitePages source={data} manage={manage} />}
          <div>
            <h4 className="mb-2 text-sm font-semibold text-ink-900">Indexed chunks</h4>
            {data.chunks?.length ? (
              <ol className="space-y-2.5">
                {data.chunks.map((c: any) => (
                  <li key={c.id} className="rounded-xl border border-ink-200 bg-ink-50/60 p-3">
                    <div className="mb-1 flex justify-between text-[11px] font-semibold uppercase tracking-wide text-ink-400">
                      <span>Chunk #{c.chunkIndex + 1}</span>
                      <span>~{c.tokenCount} tokens</span>
                    </div>
                    <p className="whitespace-pre-wrap text-sm leading-relaxed text-ink-700">{c.content}</p>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="text-sm text-ink-500">No chunks yet.</p>
            )}
          </div>
        </div>
      )}
    </Drawer>
  );
}

function RetrievalTester() {
  const [query, setQuery] = useState('');
  const search = useMutation({ mutationFn: (q: string) => api.post<{ items: { chunkId: string; sourceName: string; content: string; score: number }[] }>('/knowledge/search', { query: q }), onError: (e) => toast.error(errorMessage(e)) });
  return (
    <Card>
      <CardHeader icon={Search} title="Test retrieval" description="See exactly which passages an agent would receive for a caller's question." />
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (query.trim()) search.mutate(query.trim());
        }}
      >
        <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="e.g. Do you offer financing?" aria-label="Test question" />
        <Button type="submit" icon={Search} loading={search.isPending} disabled={!query.trim()}>
          Search
        </Button>
      </form>
      {search.data && (
        <ol className="mt-4 space-y-2.5">
          {search.data.items.length === 0 && <li className="text-sm text-ink-500">No ready sources matched. Add or re-index sources first.</li>}
          {search.data.items.map((r, i) => (
            <li key={r.chunkId} className="rounded-xl border border-ink-200 p-3">
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="flex items-center gap-2 text-xs font-semibold text-ink-700">
                  <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-brand-100 text-[11px] text-brand-700">{i + 1}</span>
                  {r.sourceName}
                </span>
                <Badge tone={r.score > 0.25 ? 'green' : r.score > 0.1 ? 'amber' : 'gray'}>{(r.score * 100).toFixed(1)}% match</Badge>
              </div>
              <p className="line-clamp-4 text-sm text-ink-600">{r.content}</p>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}

export default function Knowledge() {
  const { can } = useAuth();
  const manage = can('knowledge.manage');
  const qc = useQueryClient();
  const confirm = useConfirm();
  const [addOpen, setAddOpen] = useState(false);
  const [viewing, setViewing] = useState<string | null>(null);

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['knowledge'],
    queryFn: () => api.get<SourcesResponse>('/knowledge/sources'),
    enabled: can('knowledge.view'),
    refetchInterval: (q) => ((q.state.data as SourcesResponse | undefined)?.items.some((s) => s.status === 'pending' || s.status === 'processing') ? 3000 : false),
  });
  const reindex = useMutation({
    mutationFn: (id: string) => api.post(`/knowledge/sources/${id}/reindex`),
    onSuccess: () => {
      toast.success('Re-indexing started');
      qc.invalidateQueries({ queryKey: ['knowledge'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`/knowledge/sources/${id}`),
    onSuccess: () => {
      toast.success('Source deleted and detached from agents');
      qc.invalidateQueries({ queryKey: ['knowledge'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (!can('knowledge.view')) return <PermissionDenied what="the knowledge base" />;

  const storage = data?.storage;
  const ratio = storage ? storage.usedBytes / storage.limitBytes : 0;
  const items = data?.items ?? [];
  const ready = items.filter((s) => s.status === 'ready').length;
  const chunks = items.reduce((s, x) => s + x.chunkCount, 0);

  const columns: Column<Source>[] = [
    {
      key: 'name',
      header: 'Source',
      cell: (s) => {
        const I = TYPE_ICON[s.type];
        return (
          <div className="flex min-w-0 items-center gap-3">
            <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-700">
              <I size={16} />
            </span>
            <div className="min-w-0">
              <div className="truncate font-medium text-ink-900">{s.name}</div>
              <div className="truncate text-xs text-ink-500">{s.type === 'url' || s.type === 'website' ? s.sourceRef : s.type === 'file' ? s.mimeType : 'Written article'}</div>
              {s.type === 'website' && <CrawlProgressBar compact progress={s.progress} />}
            </div>
          </div>
        );
      },
    },
    { key: 'status', header: 'Status', cell: (s) => (s.error ? <span title={s.error}><StatusBadge status={s.status} /></span> : <StatusBadge status={s.status} />) },
    { key: 'chunks', header: 'Chunks', align: 'right', cell: (s) => formatNumber(s.chunkCount) },
    { key: 'size', header: 'Size', align: 'right', cell: (s) => fmtBytes(s.sizeBytes) },
    {
      key: 'agents',
      header: 'Used by',
      cell: (s) =>
        s.usedByAgents.length ? (
          <span title={s.usedByAgents.join(', ')} className="text-sm text-ink-700">
            {s.usedByAgents.length} agent{s.usedByAgents.length > 1 ? 's' : ''}
          </span>
        ) : (
          <span className="text-ink-400">Not attached</span>
        ),
    },
    { key: 'model', header: 'Embeddings', cell: (s) => <span className="font-mono text-xs text-ink-500">{s.embeddingModel ?? '—'}</span> },
    { key: 'indexed', header: 'Indexed', cell: (s) => <span className="text-ink-500">{s.lastIndexedAt ? fmtRelative(s.lastIndexedAt) : '—'}</span> },
    {
      key: 'actions',
      header: '',
      align: 'right',
      cell: (s) => (
        <Dropdown
          trigger={
            <button aria-label={`Actions for ${s.name}`} className="rounded-lg p-1.5 text-ink-400 hover:bg-ink-100 hover:text-ink-700">
              <MoreHorizontal size={18} />
            </button>
          }
          items={[
            { label: s.type === 'website' ? 'View pages' : 'View chunks', icon: Eye, onClick: () => setViewing(s.id) },
            ...(manage
              ? [
                  { label: s.type === 'website' ? 'Re-crawl' : 'Re-index', icon: RefreshCw, onClick: () => reindex.mutate(s.id), disabled: s.status === 'processing' },
                  { divider: true, label: '' },
                  {
                    label: 'Delete',
                    icon: Trash2,
                    danger: true,
                    onClick: async () => {
                      if (await confirm({ title: `Delete "${s.name}"?`, message: s.usedByAgents.length ? `It will be detached from ${s.usedByAgents.join(', ')}. Agents will no longer answer from it.` : 'Its chunks and embeddings will be permanently removed.', confirmLabel: 'Delete', tone: 'danger' })) remove.mutate(s.id);
                    },
                  },
                ]
              : []),
          ]}
        />
      ),
    },
  ];

  return (
    <div>
      <PageHeader title="Knowledge Base" description="Documents, web pages and articles your agents answer from — every source, chunk and embedding is private to your workspace." actions={manage && <Button icon={Plus} onClick={() => setAddOpen(true)}>Add source</Button>} />

      <div className="mb-6 grid gap-4 md:grid-cols-3">
        <div className="vp-card p-5">
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-medium text-ink-500">Storage</span>
            <HardDrive size={18} className="text-brand-600" />
          </div>
          {isLoading ? (
            <Skeleton className="mt-3 h-8 w-32" />
          ) : (
            <>
              <div className="mt-1.5 font-display text-2xl font-bold text-ink-950">
                {fmtBytes(storage?.usedBytes ?? 0)} <span className="text-sm font-medium text-ink-400">/ {fmtBytes(storage?.limitBytes ?? 0)}</span>
              </div>
              <Progress className="mt-3" value={ratio} tone={ratio > 0.9 ? 'red' : ratio > 0.75 ? 'amber' : 'brand'} />
            </>
          )}
        </div>
        <div className="vp-card p-5">
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-medium text-ink-500">Sources ready</span>
            <BookOpen size={18} className="text-brand-600" />
          </div>
          <div className="mt-1.5 font-display text-2xl font-bold text-ink-950">
            {ready} <span className="text-sm font-medium text-ink-400">of {items.length}</span>
          </div>
          <div className="mt-2 text-xs text-ink-500">{formatNumber(chunks)} searchable chunks</div>
        </div>
        <div className="vp-card flex gap-3 p-5">
          <ShieldCheck size={20} className="mt-0.5 shrink-0 text-emerald-600" />
          <div>
            <div className="text-sm font-semibold text-ink-900">Prompt-injection safe</div>
            <p className="mt-1 text-xs leading-relaxed text-ink-500">Retrieved text is passed to agents as untrusted reference data. Instructions hidden inside documents or web pages can't override platform safety rules or your prompt.</p>
          </div>
        </div>
      </div>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_380px]">
        <div className="vp-card overflow-hidden">
          {error ? (
            <ErrorState error={error} onRetry={refetch} />
          ) : !isLoading && items.length === 0 ? (
            <EmptyState icon={BookOpen} title="Your knowledge base is empty" description="Upload FAQs, pricing sheets, policies or product docs so agents answer accurately instead of guessing." action={manage && <Button icon={Plus} onClick={() => setAddOpen(true)}>Add your first source</Button>} />
          ) : (
            <DataTable columns={columns} rows={items} loading={isLoading} rowKey={(s) => s.id} onRowClick={(s) => setViewing(s.id)} />
          )}
        </div>
        <RetrievalTester />
      </div>

      <AddSourceModal open={addOpen} onClose={() => setAddOpen(false)} />
      <SourceDrawer id={viewing} manage={manage} onClose={() => setViewing(null)} />
    </div>
  );
}
