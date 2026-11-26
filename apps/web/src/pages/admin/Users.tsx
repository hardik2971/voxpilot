import { useState } from 'react';
import { Link } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ShieldCheck, UserCog, Users } from 'lucide-react';
import { api, errorMessage, type Paged } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { fmtDate, fmtRelative, formatNumber, titleCase } from '../../lib/format';
import { Avatar, Badge, Button, DataTable, EmptyState, ErrorState, Field, Modal, PageHeader, Pagination, SearchInput, Select, StatusBadge, Textarea } from '../../components/ui';
import { ReadOnlyNote, TableCard, useIsSuper } from './admin-shared';

export default function AdminUsers() {
  const isSuper = useIsSuper();
  const { user: me } = useAuth();
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [edit, setEdit] = useState<any>(null);
  const [form, setForm] = useState<{ status: string; platformRole: string; reason: string }>({ status: 'active', platformRole: '', reason: '' });
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['admin-users', q, page], queryFn: () => api.get<Paged<any>>('/admin/users', { q, page, pageSize: 25 }), placeholderData: keepPreviousData });
  const save = useMutation({
    mutationFn: () => api.patch(`/admin/users/${edit.id}`, { status: form.status, platformRole: form.platformRole || null, reason: form.reason }),
    onSuccess: () => {
      toast.success('User updated');
      qc.invalidateQueries({ queryKey: ['admin-users'] });
      setEdit(null);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <div>
      <PageHeader title="Users" description="Look up any account, its workspace memberships and platform role." actions={!isSuper && <ReadOnlyNote />} />
      <TableCard
        toolbar={<><SearchInput value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="Search name or email…" className="w-full sm:w-80" /><span className="ml-auto text-sm text-ink-500">{formatNumber(data?.total)} users</span></>}
        footer={data && <Pagination page={data.page} pageCount={data.pageCount} total={data.total} pageSize={data.pageSize} onPage={setPage} />}
      >
        {error ? <ErrorState error={error} onRetry={refetch} /> : (
          <DataTable
            rows={data?.items}
            loading={isLoading}
            rowKey={(r: any) => r.id}
            empty={<EmptyState icon={Users} title="No users found" />}
            columns={[
              { key: 'u', header: 'User', cell: (u) => <div className="flex items-center gap-3"><Avatar name={u.name} size={32} /><div className="min-w-0"><div className="truncate font-semibold text-ink-900">{u.name}</div><div className="truncate text-xs text-ink-500">{u.email}</div></div></div> },
              { key: 'role', header: 'Platform role', cell: (u) => u.platformRole ? <Badge tone="amber" icon={ShieldCheck}>{u.platformRole === 'super_admin' ? 'Super Admin' : 'Support'}</Badge> : <span className="text-ink-400">—</span> },
              { key: 'status', header: 'Status', cell: (u) => <StatusBadge status={u.status} /> },
              { key: 'verified', header: 'Email', cell: (u) => u.emailVerifiedAt ? <Badge tone="green">Verified</Badge> : <Badge tone="amber">Unverified</Badge> },
              { key: 'ms', header: 'Workspaces', cell: (u) => (
                <div className="flex max-w-[280px] flex-wrap gap-1">
                  {u.memberships.length ? u.memberships.map((m: any) => (
                    <Link key={m.tenantId} to={`/admin/tenants/${m.tenantId}`} className="rounded-md bg-ink-100 px-1.5 py-0.5 text-xs text-ink-700 hover:bg-brand-50 hover:text-brand-700">{m.tenantName} · {titleCase(m.role)}</Link>
                  )) : <span className="text-xs text-ink-400">None</span>}
                </div>
              ) },
              { key: 'login', header: 'Last login', cell: (u) => <span className="text-ink-500">{fmtRelative(u.lastLoginAt)}</span> },
              { key: 'created', header: 'Joined', cell: (u) => <span className="text-ink-500">{fmtDate(u.createdAt)}</span> },
              ...(isSuper ? [{ key: 'act', header: '', align: 'right' as const, cell: (u: any) => u.id === me?.id ? <span className="text-xs text-ink-400">You</span> : <Button size="xs" variant="outline" icon={UserCog} onClick={() => { setEdit(u); setForm({ status: u.status, platformRole: u.platformRole ?? '', reason: '' }); }}>Manage</Button> }] : []),
            ]}
          />
        )}
      </TableCard>
      <Modal open={!!edit} onClose={() => setEdit(null)} title={`Manage ${edit?.name ?? ''}`} description={edit?.email} icon={UserCog}
        footer={<><Button variant="outline" onClick={() => setEdit(null)}>Cancel</Button><Button loading={save.isPending} disabled={form.reason.length < 3} onClick={() => save.mutate()}>Save</Button></>}>
        <div className="space-y-4">
          <Field label="Account status" hint="Disabled users cannot sign in; their history is preserved.">
            <Select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
              <option value="active">Active</option>
              <option value="disabled">Disabled</option>
            </Select>
          </Field>
          <Field label="Platform role">
            <Select value={form.platformRole} onChange={(e) => setForm({ ...form, platformRole: e.target.value })}>
              <option value="">None (tenant user)</option>
              <option value="support">Platform Support (read-only console)</option>
              <option value="super_admin">Super Admin (full control)</option>
            </Select>
          </Field>
          <Field label="Reason" required>
            <Textarea rows={3} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} placeholder="Why is this change being made?" />
          </Field>
        </div>
      </Modal>
    </div>
  );
}
