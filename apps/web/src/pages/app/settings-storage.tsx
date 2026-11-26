import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CheckCircle2, CircleAlert, CloudUpload, Database, PlugZap, Save, Trash2 } from 'lucide-react';
import { STORAGE_PROVIDERS, STORAGE_PROVIDER_LABELS, type StorageProvider } from '@voxpilot/shared';
import { api, errorMessage } from '../../lib/api';
import { fmtBytes, fmtRelative } from '../../lib/format';
import { Badge, Button, Callout, Card, CardHeader, ErrorState, Field, Input, Select, Skeleton, Switch, useConfirm } from '../../components/ui';

/** Workspace "bring your own bucket" settings for call recordings and other private files. */

interface StorageResponse {
  settings: null | {
    enabled: boolean;
    provider: StorageProvider;
    endpoint: string;
    region: string;
    bucket: string;
    prefix: string;
    forcePathStyle: boolean;
    hasCredentials: boolean;
    accessKeyHint: string | null;
    lastTestedAt: string | null;
    lastTestOk: boolean | null;
    lastTestError: string | null;
  };
  platform: { driver: string; label: string };
  recordings: { total: number; inWorkspaceBucket: number };
  migration: null | { status: string; migrated: number; failed: number; skipped: number; bytes: number; finishedAt?: string; startedAt: string; errors: string[] };
}

const empty = { enabled: false, provider: 's3' as StorageProvider, endpoint: '', region: 'us-east-1', bucket: '', prefix: '', forcePathStyle: false, accessKeyId: '', secretAccessKey: '' };

export function StoragePanel({ editable }: { editable: boolean }) {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['tenant-storage'],
    queryFn: () => api.get<StorageResponse>('/tenants/current/storage'),
    refetchInterval: (q) => ((q.state.data as StorageResponse | undefined)?.migration?.status === 'running' ? 3000 : false),
  });
  const [form, setForm] = useState(empty);
  const [test, setTest] = useState<{ ok: boolean; error?: string; latencyMs: number } | null>(null);
  useEffect(() => {
    if (data?.settings) setForm({ ...empty, ...data.settings, accessKeyId: '', secretAccessKey: '' });
  }, [data?.settings]);
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => setForm((f) => ({ ...f, [k]: v }));
  const body = () => ({ ...form, accessKeyId: form.accessKeyId.trim() || undefined, secretAccessKey: form.secretAccessKey.trim() || undefined });

  const save = useMutation({
    mutationFn: () => api.put('/tenants/current/storage', body()),
    onSuccess: () => {
      toast.success(form.enabled ? 'Saved — new recordings go to your bucket' : 'Storage settings saved');
      qc.invalidateQueries({ queryKey: ['tenant-storage'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const runTest = useMutation({
    mutationFn: () => api.post<{ ok: boolean; error?: string; latencyMs: number }>('/tenants/current/storage/test', body()),
    onSuccess: (r) => {
      setTest(r);
      r.ok ? toast.success(`Connection OK (${r.latencyMs} ms)`) : toast.error(`Connection failed: ${r.error}`);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const migrate = useMutation({
    mutationFn: () => api.post('/tenants/current/storage/migrate'),
    onSuccess: () => {
      toast.success('Migration started — existing files are moving to your bucket');
      qc.invalidateQueries({ queryKey: ['tenant-storage'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: () => api.delete('/tenants/current/storage'),
    onSuccess: () => {
      toast.success('Workspace bucket removed');
      setForm(empty);
      qc.invalidateQueries({ queryKey: ['tenant-storage'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (error) return <ErrorState error={error} onRetry={refetch} />;
  if (isLoading || !data) return <Skeleton className="h-96" />;
  const s = data.settings;
  const hint = STORAGE_PROVIDER_LABELS[form.provider];
  const m = data.migration;

  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_340px]">
      <Card>
        <CardHeader
          icon={Database}
          title="Recording storage"
          description="By default VoxPilot stores recordings privately for you. Connect your own S3-compatible bucket (AWS S3, Cloudflare R2, Backblaze B2, MinIO, DigitalOcean Spaces) to keep recordings in your account."
          actions={s?.enabled ? <Badge tone="green" dot>Your bucket</Badge> : <Badge tone="gray">VoxPilot storage</Badge>}
        />
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Provider">
              <Select
                value={form.provider}
                disabled={!editable}
                onChange={(e) => {
                  const p = e.target.value as StorageProvider;
                  setForm((f) => ({ ...f, provider: p, forcePathStyle: STORAGE_PROVIDER_LABELS[p].pathStyle, region: p === 'r2' ? 'auto' : f.region }));
                }}
                options={STORAGE_PROVIDERS.map((p) => ({ value: p, label: STORAGE_PROVIDER_LABELS[p].label }))}
              />
            </Field>
            <Field label="Bucket" required>
              <Input value={form.bucket} disabled={!editable} onChange={(e) => set('bucket', e.target.value)} placeholder="my-company-recordings" />
            </Field>
          </div>
          <Field label="Endpoint" hint={hint.endpointHint}>
            <Input value={form.endpoint} disabled={!editable} onChange={(e) => set('endpoint', e.target.value)} placeholder={form.provider === 's3' ? '' : hint.endpointHint} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Region">
              <Input value={form.region} disabled={!editable} onChange={(e) => set('region', e.target.value)} placeholder="us-east-1" />
            </Field>
            <Field label="Key prefix" hint="Optional folder inside the bucket">
              <Input value={form.prefix} disabled={!editable} onChange={(e) => set('prefix', e.target.value)} placeholder="voxpilot/" />
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Access key ID" hint={s?.hasCredentials ? `Stored (${s.accessKeyHint ?? 'hidden'}) — leave empty to keep` : undefined}>
              <Input value={form.accessKeyId} disabled={!editable} autoComplete="off" onChange={(e) => set('accessKeyId', e.target.value)} />
            </Field>
            <Field label="Secret access key" hint="Encrypted at rest; never shown again">
              <Input type="password" value={form.secretAccessKey} disabled={!editable} autoComplete="new-password" onChange={(e) => set('secretAccessKey', e.target.value)} />
            </Field>
          </div>
          <Switch checked={form.forcePathStyle} disabled={!editable} onChange={(v) => set('forcePathStyle', v)} label="Path-style URLs" description="Required for MinIO and most self-hosted endpoints." />
          <Switch checked={form.enabled} disabled={!editable} onChange={(v) => set('enabled', v)} label="Store new recordings in this bucket" description="Saving runs a connection test first; nothing changes if it fails." />
          {test && (
            <Callout tone={test.ok ? 'green' : 'red'} icon={test.ok ? CheckCircle2 : CircleAlert} title={test.ok ? 'Connection works' : 'Connection failed'}>
              {test.ok ? `Wrote, read and deleted a test object in ${test.latencyMs} ms.` : test.error}
            </Callout>
          )}
          {editable && (
            <div className="flex flex-wrap justify-between gap-2 pt-2">
              <div className="flex gap-2">
                <Button variant="outline" icon={PlugZap} loading={runTest.isPending} disabled={!form.bucket} onClick={() => runTest.mutate()}>
                  Test connection
                </Button>
                {s && (
                  <Button
                    variant="ghost"
                    icon={Trash2}
                    onClick={async () => {
                      if (await confirm({ title: 'Remove workspace bucket?', message: 'New recordings will use VoxPilot storage again. Files already in your bucket stay there but are no longer reachable from VoxPilot.', confirmLabel: 'Remove', tone: 'danger' })) remove.mutate();
                    }}
                  >
                    Remove
                  </Button>
                )}
              </div>
              <Button icon={Save} loading={save.isPending} disabled={!form.bucket} onClick={() => save.mutate()}>
                Save
              </Button>
            </div>
          )}
        </div>
      </Card>
      <Card>
        <CardHeader icon={CloudUpload} title="Status" />
        <div className="space-y-3 text-sm">
          <div className="flex justify-between">
            <span className="text-ink-500">Recordings</span>
            <span className="font-medium text-ink-900">{data.recordings.total}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-ink-500">In your bucket</span>
            <span className="font-medium text-ink-900">{data.recordings.inWorkspaceBucket}</span>
          </div>
          {s?.lastTestedAt && (
            <div className="flex justify-between">
              <span className="text-ink-500">Last test</span>
              <span className={s.lastTestOk ? 'text-emerald-700' : 'text-red-700'}>{s.lastTestOk ? 'OK' : 'Failed'} · {fmtRelative(s.lastTestedAt)}</span>
            </div>
          )}
          {m && (
            <Callout tone={m.status === 'failed' || m.failed ? 'amber' : m.status === 'running' ? 'blue' : 'green'} title={`Migration ${m.status}`}>
              {m.migrated} file(s) moved ({fmtBytes(m.bytes)}){m.failed ? `, ${m.failed} failed` : ''}
              {m.finishedAt ? ` · ${fmtRelative(m.finishedAt)}` : ''}
            </Callout>
          )}
          {editable && s?.enabled && (
            <Button block variant="outline" icon={CloudUpload} loading={migrate.isPending} disabled={m?.status === 'running'} onClick={() => migrate.mutate()}>
              Move existing files to my bucket
            </Button>
          )}
          <p className="text-xs leading-relaxed text-ink-500">Playback links are short-lived and signed; VoxPilot streams files from your bucket after checking the user's permission. Retention and legal-hold rules still apply.</p>
        </div>
      </Card>
    </div>
  );
}
