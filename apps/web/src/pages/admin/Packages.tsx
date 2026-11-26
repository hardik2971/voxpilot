import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Coins, Pencil, Plus } from 'lucide-react';
import { api, errorMessage } from '../../lib/api';
import { formatMoney, formatNumber } from '../../lib/format';
import { Badge, Button, DataTable, EmptyState, ErrorState, Field, Input, Modal, PageHeader, Switch } from '../../components/ui';
import { dollarsToMinor, minorToDollars, ReadOnlyNote, TableCard, useIsSuper } from './admin-shared';

export default function AdminPackages() {
  const isSuper = useIsSuper();
  const qc = useQueryClient();
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['admin-packages'], queryFn: () => api.get('/admin/credit-packages') });
  const [editing, setEditing] = useState<any>(null);
  const [f, setF] = useState({ name: '', credits: 1000, bonusCredits: 0, price: '50.00', currency: 'USD', isActive: true });
  const open = (p?: any) => {
    setEditing(p ?? {});
    setF(p ? { name: p.name, credits: p.credits, bonusCredits: p.bonusCredits, price: minorToDollars(p.price), currency: p.currency, isActive: p.isActive } : { name: '', credits: 1000, bonusCredits: 0, price: '50.00', currency: 'USD', isActive: true });
  };
  const save = useMutation({
    mutationFn: () => {
      const body = { name: f.name, credits: Number(f.credits), bonusCredits: Number(f.bonusCredits), price: dollarsToMinor(f.price), currency: f.currency.toUpperCase(), isActive: f.isActive };
      return editing?.id ? api.patch(`/admin/credit-packages/${editing.id}`, body) : api.post('/admin/credit-packages', body);
    },
    onSuccess: () => {
      toast.success('Package saved');
      qc.invalidateQueries({ queryKey: ['admin-packages'] });
      setEditing(null);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const toggle = useMutation({
    mutationFn: (p: any) => api.patch(`/admin/credit-packages/${p.id}`, { isActive: !p.isActive }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin-packages'] }),
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <div>
      <PageHeader title="Credit Packages" description="One-time credit top-ups tenants can buy. Bonus credits expire after 90 days." actions={isSuper ? <Button icon={Plus} onClick={() => open()}>New package</Button> : <ReadOnlyNote />} />
      <TableCard>
        {error ? <ErrorState error={error} onRetry={refetch} /> : (
          <DataTable
            rows={data?.items}
            loading={isLoading}
            rowKey={(r: any) => r.id}
            empty={<EmptyState icon={Coins} title="No credit packages" />}
            columns={[
              { key: 'name', header: 'Package', cell: (p) => <span className="font-semibold text-ink-900">{p.name}</span> },
              { key: 'credits', header: 'Credits', align: 'right', cell: (p) => formatNumber(p.credits) },
              { key: 'bonus', header: 'Bonus', align: 'right', cell: (p) => (p.bonusCredits ? <Badge tone="green">+{formatNumber(p.bonusCredits)}</Badge> : '—') },
              { key: 'price', header: 'Price', align: 'right', cell: (p) => <span className="font-semibold">{formatMoney(p.price, p.currency)}</span> },
              { key: 'unit', header: 'Per credit', align: 'right', cell: (p) => <span className="text-ink-500">{formatMoney(p.price / (p.credits + p.bonusCredits), p.currency).replace(/(\.\d{2})$/, '$1')}</span> },
              { key: 'sold', header: 'Sold', align: 'right', cell: (p) => formatNumber(p.sold) },
              { key: 'status', header: 'Status', cell: (p) => <Badge tone={p.isActive ? 'green' : 'gray'} dot>{p.isActive ? 'Active' : 'Inactive'}</Badge> },
              ...(isSuper
                ? [{ key: 'act', header: '', align: 'right' as const, cell: (p: any) => (
                    <div className="flex justify-end gap-1.5">
                      <Button size="xs" variant="outline" onClick={() => toggle.mutate(p)}>{p.isActive ? 'Deactivate' : 'Activate'}</Button>
                      <Button size="xs" variant="outline" icon={Pencil} onClick={() => open(p)}>Edit</Button>
                    </div>
                  ) }]
                : []),
            ]}
          />
        )}
      </TableCard>
      <Modal open={!!editing} onClose={() => setEditing(null)} title={editing?.id ? 'Edit package' : 'New credit package'} icon={Coins}
        footer={<><Button variant="outline" onClick={() => setEditing(null)}>Cancel</Button><Button loading={save.isPending} disabled={!f.name || Number(f.credits) < 1} onClick={() => save.mutate()}>Save</Button></>}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" required className="sm:col-span-2"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Pro Pack" /></Field>
          <Field label="Credits" required><Input type="number" min={1} value={f.credits} onChange={(e) => setF({ ...f, credits: Number(e.target.value) })} /></Field>
          <Field label="Bonus credits"><Input type="number" min={0} value={f.bonusCredits} onChange={(e) => setF({ ...f, bonusCredits: Number(e.target.value) })} /></Field>
          <Field label="Price"><Input type="number" min={0} step="0.01" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} /></Field>
          <Field label="Currency"><Input maxLength={3} value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value })} /></Field>
          <div className="sm:col-span-2"><Switch checked={f.isActive} onChange={(v) => setF({ ...f, isActive: v })} label="Active" description="Visible to tenants in Billing" /></div>
        </div>
      </Modal>
    </div>
  );
}
