import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CloudUpload, Database, PlugZap } from 'lucide-react';
import { api, errorMessage } from '../../lib/api';
import { fmtBytes, fmtRelative } from '../../lib/format';
import { Badge, Button, Callout, Card, CardHeader, ErrorState, Skeleton, StatRow } from '../../components/ui';

/** Super Admin: which object-storage driver is active, connection test and local → bucket migration. */

interface AdminStorage {
  driver: 'local' | 's3';
  label: string;
  bucket: string | null;
  endpoint: string | null;
  region: string | null;
  prefix: string | null;
  forcePathStyle: boolean;
  downloadMode: 'proxy' | 'redirect';
  localDir: string | null;
  partiallyConfigured: boolean;
  tenantBuckets: { enabled: number; configured: number };
  recordingsByBackend: Record<string, number>;
  migration: null | { status: string; migrated: number; failed: number; skipped: number; scanned: number; bytes: number; finishedAt?: string; errors: string[] };
}

export function StorageAdminPanel({ readOnly }: { readOnly: boolean }) {
  const qc = useQueryClient();
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['admin-storage'],
    queryFn: () => api.get<AdminStorage>('/admin/storage'),
    refetchInterval: (q) => ((q.state.data as AdminStorage | undefined)?.migration?.status === 'running' ? 3000 : false),
  });
  const test = useMutation({
    mutationFn: () => api.post<{ ok: boolean; latencyMs: number; error?: string; driver: string }>('/admin/storage/test'),
    onSuccess: (r) => (r.ok ? toast.success(`Storage OK (${r.driver}, ${r.latencyMs} ms)`) : toast.error(`Storage test failed: ${r.error}`)),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const migrate = useMutation({
    mutationFn: () => api.post('/admin/storage/migrate'),
    onSuccess: () => {
      toast.success('Migration job queued');
      qc.invalidateQueries({ queryKey: ['admin-storage'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (error) return <ErrorState error={error} onRetry={refetch} />;
  if (isLoading || !data) return <Skeleton className="h-72" />;
  const m = data.migration;
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card>
        <CardHeader icon={Database} title="Object storage" description="Where recordings, knowledge files and other private objects are stored." actions={<Badge tone={data.driver === 's3' ? 'green' : 'gray'} dot>{data.driver === 's3' ? 'S3-compatible bucket' : 'Local disk'}</Badge>} />
        <div className="rounded-xl border border-ink-200 px-4 py-1">
          <StatRow label="Active driver" value={data.label} />
          {data.driver === 's3' ? (
            <>
              <StatRow label="Endpoint" value={<span className="break-all font-mono text-xs">{data.endpoint}</span>} />
              <StatRow label="Bucket" value={data.bucket} />
              <StatRow label="Region" value={data.region} />
              {data.prefix && <StatRow label="Prefix" value={data.prefix} />}
              <StatRow label="Downloads" value={data.downloadMode === 'redirect' ? 'Presigned redirect' : 'Proxied through the API'} />
            </>
          ) : (
            <StatRow label="Directory" value={<span className="font-mono text-xs">{data.localDir}</span>} />
          )}
          <StatRow label="Workspace buckets" value={`${data.tenantBuckets.enabled} active · ${data.tenantBuckets.configured} configured`} />
        </div>
        {data.partiallyConfigured && (
          <div className="mt-4">
            <Callout tone="amber" title="Incomplete configuration">Some OBJECT_STORAGE_* variables are set but bucket, access key and secret key are all required. Local disk is used until they are.</Callout>
          </div>
        )}
        {!readOnly && (
          <div className="mt-4 flex gap-2">
            <Button variant="outline" icon={PlugZap} loading={test.isPending} onClick={() => test.mutate()}>
              Test connection
            </Button>
          </div>
        )}
      </Card>
      <Card>
        <CardHeader icon={CloudUpload} title="Recordings by location" description="Move files written to local disk into the configured bucket(s)." />
        <div className="rounded-xl border border-ink-200 px-4 py-1">
          {Object.keys(data.recordingsByBackend).length ? (
            Object.entries(data.recordingsByBackend).map(([k, v]) => <StatRow key={k} label={k === 'local' ? 'Local disk' : k === 'platform' ? 'Platform bucket' : 'Workspace buckets'} value={v} />)
          ) : (
            <StatRow label="Recordings" value="0" />
          )}
        </div>
        {m && (
          <div className="mt-4">
            <Callout tone={m.status === 'failed' || m.failed ? 'amber' : m.status === 'running' ? 'blue' : 'green'} title={`Last migration: ${m.status}`}>
              Scanned {m.scanned}, moved {m.migrated} ({fmtBytes(m.bytes)}), kept local {m.skipped}{m.failed ? `, failed ${m.failed}` : ''}{m.finishedAt ? ` · ${fmtRelative(m.finishedAt)}` : ''}
              {m.errors.length > 0 && <div className="mt-1 font-mono text-xs">{m.errors.slice(0, 3).join(' · ')}</div>}
            </Callout>
          </div>
        )}
        {!readOnly && (
          <div className="mt-4">
            <Button icon={CloudUpload} loading={migrate.isPending} disabled={m?.status === 'running'} onClick={() => migrate.mutate()}>
              Migrate local files
            </Button>
          </div>
        )}
      </Card>
    </div>
  );
}
