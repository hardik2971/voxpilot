import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Mail, MailPlus, SlidersHorizontal, Trash2, UserMinus, UserPlus, UserRoundCheck } from 'lucide-react';
import { ROLE_DESCRIPTIONS, ROLE_LABELS, TENANT_ROLES } from '@voxpilot/shared';
import { api, errorMessage } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { cn, fmtDate, fmtRelative } from '../../lib/format';
import { Avatar, Badge, Button, Callout, Card, CardHeader, CopyButton, DataTable, EmptyState, ErrorState, Field, IconButton, Input, Modal, PageHeader, PermissionDenied, Select, StatusBadge, useConfirm, type Column } from '../../components/ui';
import { MemberPermissionsModal, roleBody, roleLabel, roleOptions, roleValue, RolesPanel, useRoles } from './team-roles';

interface Member {
  id: string;
  userId: string;
  name: string;
  email: string;
  /** Built-in role key or 'custom'. */
  role: string;
  customRoleId: string | null;
  customRoleName: string | null;
  permissionGrants: string[];
  permissionRevokes: string[];
  status: string;
  joinedAt: string;
  lastLoginAt: string | null;
}
interface Invitation {
  id: string;
  email: string;
  role: string;
  customRoleId: string | null;
  customRoleName: string | null;
  expiresAt: string;
  createdAt: string;
}

/** Seat usage from the API (the server enforces it; this only explains it). */
interface Seats {
  used: number;
  pending: number;
  /** −1 = unlimited. */
  limit: number;
  /** null = unlimited. */
  available: number | null;
  overLimit: boolean;
  planName: string | null;
}

const INVITABLE = TENANT_ROLES.filter((r) => r !== 'owner');

function seatLine(s: Seats) {
  if (s.limit < 0) return `${s.used} active · unlimited seats`;
  const pending = s.pending ? ` · ${s.pending} held by open invitation${s.pending === 1 ? '' : 's'}` : '';
  return `${s.used} of ${s.limit} seats used${pending}`;
}

export default function TeamPage() {
  const { can, user, tenant } = useAuth();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const manage = can('members.manage');
  const [inviteOpen, setInviteOpen] = useState(false);
  const [adjusting, setAdjusting] = useState<Member | null>(null);
  const roles = useRoles(can('members.view'));
  const manageRoles = !!roles.data?.canManage;
  const q = useQuery({ queryKey: ['team'], queryFn: () => api.get<{ members: Member[]; invitations: Invitation[]; seats?: Seats }>('/tenants/current/members'), enabled: can('members.view') });
  const seats = q.data?.seats;
  const seatsFull = !!seats && seats.available !== null && seats.available <= 0;
  const fullReason = seats?.overLimit
    ? `Your team is over the ${seats.planName ?? 'plan'} seat limit`
    : `All ${seats?.limit} seats on the ${seats?.planName ?? 'current'} plan are taken${seats?.pending ? ' (including open invitations)' : ''}`;
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['team'] });
    qc.invalidateQueries({ queryKey: ['tenant-current'] });
    qc.invalidateQueries({ queryKey: ['roles'] });
  };
  const update = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Record<string, string | undefined> }) => api.patch(`/tenants/current/members/${id}`, body),
    onSuccess: () => {
      toast.success('Member updated');
      refresh();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`/tenants/current/members/${id}`),
    onSuccess: () => {
      toast.success('Member removed');
      refresh();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api.delete(`/tenants/current/invitations/${id}`),
    onSuccess: () => {
      toast.success('Invitation revoked');
      refresh();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (!can('members.view')) return <PermissionDenied what="the team" />;

  const columns: Column<Member>[] = [
    {
      key: 'member',
      header: 'Member',
      cell: (m) => (
        <div className="flex items-center gap-3">
          <Avatar name={m.name} size={36} />
          <div className="min-w-0">
            <div className="flex items-center gap-2 font-medium text-ink-900">
              {m.name}
              {m.userId === user?.id && <Badge tone="brand">You</Badge>}
            </div>
            <div className="truncate text-xs text-ink-500">{m.email}</div>
          </div>
        </div>
      ),
    },
    {
      key: 'role',
      header: 'Role',
      cell: (m) => {
        const self = m.userId === user?.id;
        const ownerLocked = m.role === 'owner' && tenant?.role !== 'owner';
        const overrides = (m.permissionGrants?.length ?? 0) + (m.permissionRevokes?.length ?? 0);
        const extra = overrides > 0 && (
          <Badge tone="amber" className="ml-1">
            +{m.permissionGrants.length} / −{m.permissionRevokes.length}
          </Badge>
        );
        if (!manage || self || ownerLocked || m.status !== 'active')
          return (
            <span className="inline-flex items-center">
              <Badge tone={m.role === 'owner' ? 'brand' : 'gray'}>{roleLabel(m.role, m.customRoleName)}</Badge>
              {extra}
            </span>
          );
        return (
          <span className="inline-flex items-center">
            <Select
              aria-label={`Role for ${m.name}`}
              className="!h-8 w-48 text-xs"
              value={roleValue(m.role, m.customRoleId)}
              onChange={(e) => update.mutate({ id: m.id, body: roleBody(e.target.value) })}
              options={roleOptions(roles.data, { includeOwner: tenant?.role === 'owner' })}
            />
            {extra}
          </span>
        );
      },
    },
    { key: 'status', header: 'Status', cell: (m) => <StatusBadge status={m.status === 'deactivated' ? 'disabled' : m.status} label={m.status === 'deactivated' ? 'Deactivated' : undefined} /> },
    { key: 'joined', header: 'Joined', cell: (m) => <span className="text-ink-600">{fmtDate(m.joinedAt)}</span> },
    { key: 'last', header: 'Last active', cell: (m) => <span className="text-ink-600">{m.lastLoginAt ? fmtRelative(m.lastLoginAt) : 'Never'}</span> },
    {
      key: 'actions',
      header: '',
      align: 'right',
      cell: (m) => {
        const adjust = manageRoles && m.role !== 'owner' && m.status === 'active' && (
          <IconButton icon={SlidersHorizontal} label={`Adjust permissions for ${m.name}`} size="sm" onClick={() => setAdjusting(m)} />
        );
        if (!manage || m.userId === user?.id || (m.role === 'owner' && tenant?.role !== 'owner')) return adjust || null;
        return m.status === 'active' ? (
          <span className="inline-flex items-center gap-1">
          {adjust}
          <IconButton
            icon={UserMinus}
            label={`Remove ${m.name}`}
            size="sm"
            onClick={async () => {
              if (await confirm({ title: `Remove ${m.name}?`, message: 'They lose access immediately. Their past activity, calls and audit history are kept.', confirmLabel: 'Remove member', tone: 'danger' })) remove.mutate(m.id);
            }}
          />
          </span>
        ) : (
          <IconButton
            icon={UserRoundCheck}
            label={seatsFull ? `${fullReason}. Free a seat to reactivate ${m.name}.` : `Reactivate ${m.name}`}
            size="sm"
            disabled={seatsFull}
            onClick={() => update.mutate({ id: m.id, body: { status: 'active' } })}
          />
        );
      },
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Team"
        description="Invite teammates and control what each role can see and do. Permissions are enforced server-side."
        actions={
          manage && (
            <Button icon={UserPlus} disabled={seatsFull} title={seatsFull ? fullReason : undefined} onClick={() => setInviteOpen(true)}>
              Invite teammate
            </Button>
          )
        }
      />

      {seats?.overLimit ? (
        <Callout tone="amber" title="Your team is over its seat limit">
          The {seats.planName ?? 'current'} plan allows {seats.limit} team member{seats.limit === 1 ? '' : 's'} and this workspace has {seats.used} active. Everyone keeps access, but you can’t invite or reactivate members until you
          remove {seats.used - seats.limit} or <Link to="/app/billing" className="font-semibold underline">upgrade your plan</Link>.
        </Callout>
      ) : (
        seatsFull &&
        manage && (
          <Callout tone="blue">
            {fullReason}. {seats?.pending ? 'Revoke an unused invitation or ' : ''}
            <Link to="/app/billing" className="font-semibold underline">
              upgrade your plan
            </Link>{' '}
            to invite more teammates.
          </Callout>
        )
      )}

      <Card padded={false}>
        <div className="p-5 pb-2">
          <CardHeader title="Members" description={q.data ? (seats ? seatLine(seats) : `${q.data.members.filter((m) => m.status === 'active').length} active members`) : undefined} className="!mb-0" />
        </div>
        {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : <DataTable columns={columns} rows={q.data?.members} loading={q.isLoading} rowKey={(m) => m.id} />}
      </Card>

      <Card>
        <CardHeader title="Pending invitations" description="Invitations expire after 7 days." icon={Mail} />
        {q.data?.invitations.length ? (
          <ul className="divide-y divide-ink-100">
            {q.data.invitations.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="flex items-center gap-3">
                  <span className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-ink-100 text-ink-500">
                    <MailPlus size={16} />
                  </span>
                  <div>
                    <div className="text-sm font-medium text-ink-900">{i.email}</div>
                    <div className="text-xs text-ink-500">
                      {roleLabel(i.role, i.customRoleName)} · invited {fmtRelative(i.createdAt)} · expires {fmtDate(i.expiresAt)}
                    </div>
                  </div>
                </div>
                {manage && (
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={Trash2}
                    className="text-red-600"
                    onClick={async () => {
                      if (await confirm({ title: 'Revoke invitation?', message: `${i.email} will no longer be able to join with this link.`, confirmLabel: 'Revoke', tone: 'danger' })) revoke.mutate(i.id);
                    }}
                  >
                    Revoke
                  </Button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState icon={Mail} title="No pending invitations" description="Invite a teammate to collaborate on agents, campaigns and leads." className="!py-6" />
        )}
      </Card>

      <RolesPanel />

      <InviteModal open={inviteOpen} onClose={() => setInviteOpen(false)} onDone={refresh} />
      {adjusting && <MemberPermissionsModal memberId={adjusting.id} memberName={adjusting.name} onClose={() => setAdjusting(null)} />}
    </div>
  );
}

function InviteModal({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<string>('campaign_manager');
  const roles = useRoles(open);
  const [link, setLink] = useState<string | null>(null);
  const invite = useMutation({
    mutationFn: () => api.post<{ inviteUrl: string }>('/tenants/current/invitations', { email, ...roleBody(role) }),
    onSuccess: (r) => {
      setLink(r.inviteUrl);
      toast.success(`Invitation sent to ${email}`);
      onDone();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const close = () => {
    setEmail('');
    setLink(null);
    setRole('campaign_manager');
    onClose();
  };
  return (
    <Modal
      open={open}
      onClose={close}
      title={link ? 'Invitation created' : 'Invite a teammate'}
      description={link ? undefined : 'They’ll get an email with a secure link to join this workspace.'}
      icon={UserPlus}
      footer={
        link ? (
          <Button onClick={close}>Done</Button>
        ) : (
          <>
            <Button variant="outline" onClick={close}>
              Cancel
            </Button>
            <Button loading={invite.isPending} disabled={!/^\S+@\S+\.\S+$/.test(email)} onClick={() => invite.mutate()} icon={MailPlus}>
              Send invitation
            </Button>
          </>
        )
      }
    >
      {link ? (
        <div className="space-y-4">
          <p className="text-sm text-ink-600">
            We emailed <b>{email}</b> an invitation. Emails are delivered when SMTP is configured; you can also share this link directly. It expires in 7 days.
          </p>
          <div className="flex items-center gap-2 rounded-xl border border-ink-200 bg-ink-50 p-2">
            <code className="min-w-0 flex-1 truncate px-2 text-xs text-ink-700">{link}</code>
            <CopyButton text={link} />
          </div>
        </div>
      ) : (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            invite.mutate();
          }}
        >
          <Field label="Email address" required htmlFor="invite-email">
            <Input id="invite-email" type="email" autoFocus placeholder="teammate@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          <div>
            <span className="mb-1.5 block text-[13px] font-medium text-ink-700">Role</span>
            <div className="grid gap-2 sm:grid-cols-2">
              {INVITABLE.map((r) => (
                <button
                  type="button"
                  key={r}
                  onClick={() => setRole(r)}
                  className={cn('rounded-xl border p-3 text-left transition', role === r ? 'border-brand-500 bg-brand-50 ring-2 ring-brand-500/20' : 'border-ink-200 hover:border-ink-300')}
                >
                  <div className="text-sm font-semibold text-ink-900">{ROLE_LABELS[r]}</div>
                  <div className="mt-0.5 text-xs text-ink-500">{ROLE_DESCRIPTIONS[r]}</div>
                </button>
              ))}
              {(roles.data?.custom ?? []).map((r) => (
                <button
                  type="button"
                  key={r.id}
                  onClick={() => setRole(`custom:${r.id}`)}
                  className={cn('rounded-xl border p-3 text-left transition', role === `custom:${r.id}` ? 'border-brand-500 bg-brand-50 ring-2 ring-brand-500/20' : 'border-ink-200 hover:border-ink-300')}
                >
                  <div className="flex items-center gap-1.5 text-sm font-semibold text-ink-900">
                    {r.name} <Badge tone="brand">Custom</Badge>
                  </div>
                  <div className="mt-0.5 line-clamp-2 text-xs text-ink-500">{r.description || `${r.permissions.length} permissions`}</div>
                </button>
              ))}
            </div>
          </div>
          <Callout tone="blue">Only owners can grant ownership. Seats count toward your plan’s team member limit.</Callout>
        </form>
      )}
    </Modal>
  );
}
