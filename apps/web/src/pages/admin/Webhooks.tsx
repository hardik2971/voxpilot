import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Webhook } from 'lucide-react';
import { api, type Paged } from '../../lib/api';
import { fmtDateTime } from '../../lib/format';
import { Badge, DataTable, EmptyState, ErrorState, PageHeader, Pagination, Segmented, StatusBadge } from '../../components/ui';
import { Code, TableCard } from './admin-shared';

export default function AdminWebhooks() {
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['admin-webhooks', status, page], queryFn: () => api.get<Paged<any>>('/admin/webhook-deliveries', { status, page, pageSize: 25 }), refetchInterval: 15_000, placeholderData: keepPreviousData });
  return (
    <div>
      <PageHeader title="Webhook Monitor" description="Outbound, HMAC-signed tenant webhook deliveries. Failed deliveries retry with exponential backoff; tenants can replay from Integrations." />
      <TableCard
        toolbar={<Segmented value={status} onChange={(v) => { setStatus(v); setPage(1); }} options={[{ value: '', label: 'All' }, { value: 'failed', label: 'Failed' }, { value: 'retrying', label: 'Retrying' }, { value: 'succeeded', label: 'Succeeded' }, { value: 'pending', label: 'Pending' }]} />}
        footer={data && <Pagination page={data.page} pageCount={data.pageCount} total={data.total} pageSize={data.pageSize} onPage={setPage} />}
      >
        {error ? <ErrorState error={error} onRetry={refetch} /> : (
          <DataTable
            rows={data?.items}
            loading={isLoading}
            rowKey={(r: any) => r.id}
            empty={<EmptyState icon={Webhook} title="No deliveries" description="Deliveries appear when tenants subscribe endpoints to events." />}
            columns={[
              { key: 'time', header: 'Time', cell: (d) => <span className="text-ink-500">{fmtDateTime(d.lastAttemptAt ?? d.createdAt)}</span> },
              { key: 'tenant', header: 'Tenant', cell: (d) => <span className="font-medium text-ink-900">{d.tenantName}</span> },
              { key: 'event', header: 'Event', cell: (d) => <Code>{d.eventType}</Code> },
              { key: 'url', header: 'Endpoint', cell: (d) => <span className="line-clamp-1 max-w-[280px] font-mono text-xs text-ink-600" title={d.url}>{d.url}</span> },
              { key: 'status', header: 'Status', cell: (d) => <StatusBadge status={d.status} /> },
              { key: 'att', header: 'Attempts', align: 'right', cell: (d) => d.attemptCount },
              { key: 'resp', header: 'Response', cell: (d) => (d.responseStatus ? <Badge tone={d.responseStatus < 300 ? 'green' : 'red'}>HTTP {d.responseStatus}</Badge> : '—') },
              { key: 'err', header: 'Error', cell: (d) => (d.error ? <span className="line-clamp-1 max-w-[220px] text-xs text-red-600" title={d.error}>{d.error}</span> : '—') },
            ]}
          />
        )}
      </TableCard>
    </div>
  );
}
