import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Trash2, TriangleAlert } from 'lucide-react';
import { api, errorMessage } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { fmtDate } from '../../lib/format';
import { Button, Callout, Card, CardHeader, Field, Input, Skeleton } from '../../components/ui';

interface WorkspaceRef {
  tenantId: string;
  name: string;
}
interface DeletionPlan {
  allowed: boolean;
  blocked: (WorkspaceRef & { otherMembers: number })[];
  close: WorkspaceRef[];
  leave: (WorkspaceRef & { role: string })[];
  retentionDays: number;
}

const names = (list: WorkspaceRef[]) => list.map((w) => `“${w.name}”`).join(', ');

/** Settings → Account: permanently delete your own account (Google Play requires this in the app). */
export function DeleteAccountCard() {
  const { logout } = useAuth();
  const nav = useNavigate();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [confirmText, setConfirmText] = useState('');
  const plan = useQuery({ queryKey: ['account-deletion'], queryFn: () => api.get<DeletionPlan>('/auth/account/deletion'), enabled: open });
  const remove = useMutation({
    mutationFn: () => api.post<{ purgeAfter: string | null }>('/auth/account/delete', { password, confirm: confirmText }),
    onSuccess: async (r) => {
      await logout();
      toast.success(r.purgeAfter ? `Your account was deleted. Your workspace will be erased on ${fmtDate(r.purgeAfter)}.` : 'Your account was deleted.');
      nav('/', { replace: true });
    },
    onError: (e) => {
      toast.error(errorMessage(e));
      void plan.refetch();
    },
  });
  const p = plan.data;
  const canSubmit = !!p?.allowed && !p.blocked.length && password.length > 0 && confirmText === 'DELETE';

  return (
    <Card className="border-red-200 lg:col-span-2">
      <CardHeader
        title="Delete account"
        description="Permanently delete your VoxPilot account and sign-in details."
        icon={Trash2}
        actions={
          !open ? (
            <Button variant="outline" size="sm" icon={Trash2} onClick={() => setOpen(true)}>
              Delete my account…
            </Button>
          ) : null
        }
      />
      {open && (
        <div className="space-y-4">
          {plan.isLoading || !p ? (
            <Skeleton className="h-24" />
          ) : !p.allowed ? (
            <Callout tone="amber" icon={TriangleAlert} title="Platform administrator">
              Super Admin accounts are managed on the server and cannot be deleted here.
            </Callout>
          ) : (
            <>
              {p.blocked.length > 0 && (
                <Callout tone="red" icon={TriangleAlert} title="Choose another owner first">
                  You are the only owner of {names(p.blocked)}. Open <b>Team</b>, change another member’s role to <b>Owner</b> (or remove the other members), then come back.
                </Callout>
              )}
              <ul className="list-disc space-y-1 pl-5 text-sm text-ink-700">
                <li>Your sign-in, sessions and personal settings are deleted straight away. This cannot be undone.</li>
                {p.close.length > 0 && (
                  <li>
                    You are the only member of {names(p.close)}: {p.close.length > 1 ? 'they are' : 'it is'} closed now (calls, campaigns and the widget stop, the subscription is cancelled) and erased with all {p.close.length > 1 ? 'their' : 'its'} contacts, calls, recordings and files after{' '}
                    <b>{p.retentionDays} days</b>. Export anything you need first.
                  </li>
                )}
                {p.leave.length > 0 && <li>You leave {names(p.leave)}. The other members keep the workspace and the records you created.</li>}
              </ul>
              {!p.blocked.length && (
                <form
                  className="grid gap-4 sm:grid-cols-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (canSubmit) remove.mutate();
                  }}
                >
                  <Field label="Your password" htmlFor="del-pw">
                    <Input id="del-pw" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
                  </Field>
                  <Field label="Type DELETE to confirm" htmlFor="del-confirm">
                    <Input id="del-confirm" autoComplete="off" value={confirmText} onChange={(e) => setConfirmText(e.target.value)} placeholder="DELETE" />
                  </Field>
                  <div className="flex justify-end gap-2 sm:col-span-2">
                    <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
                      Cancel
                    </Button>
                    <Button type="submit" variant="danger" icon={Trash2} disabled={!canSubmit} loading={remove.isPending}>
                      Delete my account
                    </Button>
                  </div>
                </form>
              )}
            </>
          )}
        </div>
      )}
    </Card>
  );
}
