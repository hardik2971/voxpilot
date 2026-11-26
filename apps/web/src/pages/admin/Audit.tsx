import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ScrollText } from 'lucide-react';
import { api, type Paged } from '../../lib/api';
import { fmtDateTime } from '../../lib/format';
import { DataTable, Drawer, EmptyState, ErrorState, PageHeader, Pagination, SearchInput, Select, StatRow } from '../../components/ui';
import { Code, JsonView, TableCard } from './admin-shared';

export default function AdminAudit() {
  const [action, setAction] = useState('');
  const [actor, setActor] = useState('');
  const [tenantId, setTenantId] = useState('');
  const [page, setPage] = useState(1);
  const [sel, setSel] = useState<any>(null);
  const tenants = useQuery({ queryKey: ['admin-tenants-all'], queryFn: () => api.get<Paged<any>>('/admin/tenants', { pageSize: 200 }) });
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['admin-audit', action, actor, tenantId, page], queryFn: () => api.get<Paged<any>>('/admin/audit-logs', { action, actor, tenantId, page, pageSize: 30 }), placeholderData: keepPreviousData });
  return (
    <div>
      <PageHeader title="Audit Logs" description="Append-only record of privileged actions, security events and access to sensitive call content." />
      <TableCard
        toolbar={
          <>
            <SearchInput value={action} onChange={(v) => { setAction(v); setPage(1); }} placeholder="Action contains… (e.g. recording)" className="w-full sm:w-64" />
            <SearchInput value={actor} onChange={(v) => { setActor(v); setPage(1); }} placeholder="Actor email…" className="w-full sm:w-56" />
            <Select aria-label="Tenant" className="!w-56" value={tenantId} onChange={(e) => { setTenantId(e.target.value); setPage(1); }}>
              <option value="">All tenants</option>
              {tenants.data?.items?.map((t: any) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </Select>
          </>
        }
        footer={data && <Pagination page={data.page} pageCount={data.pageCount} total={data.total} pageSize={data.pageSize} onPage={setPage} />}
      >
        {error ? <ErrorState error={error} onRetry={refetch} /> : (
          <DataTable
            rows={data?.items}
            loading={isLoading}
            rowKey={(r: any) => r.id}
            dense
            onRowClick={setSel}
            empty={<EmptyState icon={ScrollText} title="No audit entries match" />}
            columns={[
              { key: 't', header: 'Time', cell: (l) => <span className="whitespace-nowrap text-ink-500">{fmtDateTime(l.createdAt)}</span> },
              { key: 'actor', header: 'Actor', cell: (l) => <span className="text-ink-800">{l.actorEmail ?? <span className="text-ink-400">System</span>}</span> },
              { key: 'tenant', header: 'Tenant', cell: (l) => l.tenantName ?? <span className="text-ink-400">Platform</span> },
              { key: 'action', header: 'Action', cell: (l) => <Code>{l.action}</Code> },
              { key: 'target', header: 'Target', cell: (l) => (l.targetType ? <span className="text-xs text-ink-600">{l.targetType}{l.targetId ? ` · ${String(l.targetId).slice(0, 8)}` : ''}</span> : '—') },
              { key: 'ip', header: 'IP', cell: (l) => <span className="font-mono text-xs text-ink-500">{l.ip ?? '—'}</span> },
            ]}
          />
        )}
      </TableCard>
      <Drawer open={!!sel} onClose={() => setSel(null)} title={sel?.action} description={fmtDateTime(sel?.createdAt)}>
        {sel && (
          <div className="space-y-4">
            <div>
              <StatRow label="Actor" value={sel.actorEmail ?? 'System'} />
              <StatRow label="Tenant" value={sel.tenantName ?? 'Platform'} />
              <StatRow label="Target" value={`${sel.targetType ?? '—'} ${sel.targetId ?? ''}`} />
              <StatRow label="IP address" value={sel.ip ?? '—'} />
            </div>
            {sel.userAgent && <p className="break-all rounded-xl bg-ink-50 p-3 text-xs text-ink-600">{sel.userAgent}</p>}
            <div><div className="mb-1.5 text-sm font-medium text-ink-700">Metadata</div><JsonView value={sel.metadata} /></div>
          </div>
        )}
      </Drawer>
    </div>
  );
}
