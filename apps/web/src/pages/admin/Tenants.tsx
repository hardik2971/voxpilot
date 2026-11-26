import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Building2 } from 'lucide-react';
import { api, type Paged } from '../../lib/api';
import { fmtDate, formatNumber } from '../../lib/format';
import { Avatar, DataTable, EmptyState, ErrorState, PageHeader, Pagination, SearchInput, Select, StatusBadge } from '../../components/ui';
import { TableCard, TENANT_STATUS_OPTIONS, KycBadge } from './admin-shared';

export default function AdminTenants() {
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [planId, setPlanId] = useState('');
  const [page, setPage] = useState(1);
  const plans = useQuery({ queryKey: ['admin-plans'], queryFn: () => api.get('/admin/plans') });
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['admin-tenants', q, status, planId, page],
    queryFn: () => api.get<Paged<any>>('/admin/tenants', { q, status, planId, page, pageSize: 25 }),
    placeholderData: keepPreviousData,
  });
  return (
    <div>
      <PageHeader title="Tenants" description="Every customer workspace, its plan, status, credits and recent activity." />
      <TableCard
        toolbar={
          <>
            <SearchInput value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="Search name or slug…" className="w-full sm:w-72" />
            <Select aria-label="Status filter" className="!w-44" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
              <option value="">All statuses</option>
              {TENANT_STATUS_OPTIONS.map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}
            </Select>
            <Select aria-label="Plan filter" className="!w-44" value={planId} onChange={(e) => { setPlanId(e.target.value); setPage(1); }}>
              <option value="">All plans</option>
              {plans.data?.items?.map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
            <span className="ml-auto text-sm text-ink-500">{formatNumber(data?.total)} workspaces</span>
          </>
        }
        footer={data && <Pagination page={data.page} pageCount={data.pageCount} total={data.total} pageSize={data.pageSize} onPage={setPage} />}
      >
        {error ? (
          <ErrorState error={error} onRetry={refetch} />
        ) : (
          <DataTable
            rows={data?.items}
            loading={isLoading}
            rowKey={(r: any) => r.id}
            onRowClick={(r) => nav(`/admin/tenants/${r.id}`)}
            empty={<EmptyState icon={Building2} title="No tenants match" description="Try a different search or filter." />}
            columns={[
              { key: 'name', header: 'Workspace', cell: (r) => (
                <div className="flex items-center gap-3">
                  <Avatar name={r.name} size={34} />
                  <div className="min-w-0">
                    <div className="flex min-w-0 items-center gap-1.5"><span className="truncate font-semibold text-ink-900">{r.name}</span><KycBadge status={r.kycStatus} /></div>
                    <div className="truncate text-xs text-ink-500">{r.slug}{r.industry ? ` · ${r.industry}` : ''}</div>
                  </div>
                </div>
              ) },
              { key: 'owner', header: 'Owner', cell: (r) => r.owner ? <div><div className="text-ink-800">{r.owner.name}</div><div className="text-xs text-ink-500">{r.owner.email}</div></div> : <span className="text-ink-400">—</span> },
              { key: 'plan', header: 'Plan', cell: (r) => <span className="font-medium">{r.planName ?? '—'}</span> },
              { key: 'status', header: 'Status', cell: (r) => <StatusBadge status={r.status} /> },
              { key: 'credits', header: 'Credits', align: 'right', cell: (r) => <span className={r.credits.available < 100 ? 'font-semibold text-amber-700' : 'font-medium'}>{formatNumber(r.credits.available)}</span> },
              { key: 'members', header: 'Members', align: 'right', cell: (r) => formatNumber(r.members) },
              { key: 'calls', header: 'Calls 30d', align: 'right', cell: (r) => formatNumber(r.calls30d) },
              { key: 'created', header: 'Created', cell: (r) => <span className="text-ink-500">{fmtDate(r.createdAt)}</span> },
            ]}
          />
        )}
      </TableCard>
    </div>
  );
}
