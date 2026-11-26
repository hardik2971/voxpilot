import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Copy, Lock, Pencil, Plus, ShieldCheck, SlidersHorizontal, Trash2, Users } from 'lucide-react';
import { ROLE_LABELS, TENANT_ROLES, type PermissionInfo, type RoleSummary, type TenantRole } from '@voxpilot/shared';
import { api, errorMessage } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { cn } from '../../lib/format';
import { Badge, Button, Callout, Card, CardHeader, Checkbox, EmptyState, ErrorState, Field, IconButton, Input, Modal, Select, Skeleton, Textarea } from '../../components/ui';

/**
 * Custom roles & per-member permission overrides (Team page + Settings → Roles & permissions).
 * Everything is driven by the API catalog, so permissions added by other features show up automatically.
 */

export interface RolesResponse {
  system: RoleSummary[];
  custom: RoleSummary[];
  catalog: { group: string; permissions: PermissionInfo[] }[];
  ownerOnly: { key: string; label: string; description: string }[];
  canManage: boolean;
}

export function useRoles(enabled = true) {
  return useQuery({ queryKey: ['roles'], queryFn: () => api.get<RolesResponse>('/tenants/current/roles'), enabled });
}

/** Role picker value: built-in key, or `custom:<uuid>`. */
export const roleValue = (role: string, customRoleId?: string | null) => (role === 'custom' && customRoleId ? `custom:${customRoleId}` : role);
export const roleBody = (value: string): { role?: string; customRoleId?: string } => (value.startsWith('custom:') ? { customRoleId: value.slice(7) } : { role: value });

export function roleLabel(role: string, customRoleName?: string | null) {
  if (role === 'custom') return customRoleName || 'Custom role';
  return ROLE_LABELS[role as TenantRole] ?? role;
}

/** Options for member/invite role pickers: built-in roles then custom roles. */
export function roleOptions(roles: RolesResponse | undefined, opts: { includeOwner: boolean }) {
  const system = TENANT_ROLES.filter((r) => r !== 'owner' || opts.includeOwner).map((r) => ({ value: r, label: ROLE_LABELS[r] }));
  const custom = (roles?.custom ?? []).map((r) => ({ value: `custom:${r.id}`, label: `${r.name} (custom)` }));
  return [...system, ...custom];
}

function useInvalidateTeam() {
  const qc = useQueryClient();
  const { reload } = useAuth();
  return () => {
    qc.invalidateQueries({ queryKey: ['roles'] });
    qc.invalidateQueries({ queryKey: ['team'] });
    qc.invalidateQueries({ queryKey: ['my-permissions'] });
    // My own role may have changed: refresh the session so menus update right away.
    void reload().catch(() => undefined);
  };
}

// ---------------------------------------------------------------- role list

export function RolesPanel() {
  const { can } = useAuth();
  const q = useRoles(can('members.view'));
  const [editing, setEditing] = useState<{ mode: 'create' | 'edit' | 'view'; role?: RoleSummary } | null>(null);
  const [deleting, setDeleting] = useState<RoleSummary | null>(null);
  const invalidate = useInvalidateTeam();
  const duplicate = useMutation({
    mutationFn: (r: RoleSummary) => api.post<RoleSummary>(`/tenants/current/roles/${r.id}/duplicate`, {}),
    onSuccess: (r) => {
      toast.success(`Created “${r.name}”`);
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const manage = !!q.data?.canManage;

  const row = (r: RoleSummary) => (
    <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-ink-900">{r.name}</span>
          {r.system ? (
            <Badge tone="gray" icon={Lock}>
              System
            </Badge>
          ) : (
            <Badge tone="brand">Custom</Badge>
          )}
          {r.basedOn && <span className="text-xs text-ink-400">from {ROLE_LABELS[r.basedOn as TenantRole] ?? r.basedOn}</span>}
        </div>
        <div className="mt-0.5 line-clamp-2 text-xs text-ink-500">{r.description || '—'}</div>
      </div>
      <div className="flex items-center gap-3">
        <span className="inline-flex items-center gap-1 text-xs text-ink-500" title="Active members">
          <Users size={13} /> {r.memberCount}
        </span>
        <span className="text-xs text-ink-500">{r.permissions.length} permissions</span>
        {r.system ? (
          <Button size="sm" variant="ghost" onClick={() => setEditing({ mode: 'view', role: r })}>
            View
          </Button>
        ) : manage ? (
          <>
            <IconButton icon={Pencil} label={`Edit ${r.name}`} size="sm" onClick={() => setEditing({ mode: 'edit', role: r })} />
            <IconButton icon={Copy} label={`Duplicate ${r.name}`} size="sm" onClick={() => duplicate.mutate(r)} />
            <IconButton icon={Trash2} label={`Delete ${r.name}`} size="sm" className="text-red-600" onClick={() => setDeleting(r)} />
          </>
        ) : (
          <Button size="sm" variant="ghost" onClick={() => setEditing({ mode: 'view', role: r })}>
            View
          </Button>
        )}
      </div>
    </li>
  );

  return (
    <Card>
      <CardHeader
        title="Roles & permissions"
        description="Built-in roles are read-only. Create custom roles from any template, and fine-tune individual members with “Adjust permissions”."
        icon={ShieldCheck}
        actions={
          manage && (
            <Button size="sm" icon={Plus} onClick={() => setEditing({ mode: 'create' })}>
              New role
            </Button>
          )
        }
      />
      {q.error ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data ? (
        <Skeleton className="h-60" />
      ) : (
        <div className="grid gap-6 lg:grid-cols-2">
          <div>
            <h4 className="text-[11px] font-semibold uppercase tracking-wider text-ink-500">Custom roles</h4>
            {q.data.custom.length ? (
              <ul className="divide-y divide-ink-100">{q.data.custom.map(row)}</ul>
            ) : (
              <EmptyState icon={ShieldCheck} title="No custom roles yet" description={manage ? 'Start from a built-in role and tailor its permissions.' : 'Workspace owners can create custom roles.'} className="!py-6" />
            )}
          </div>
          <div>
            <h4 className="text-[11px] font-semibold uppercase tracking-wider text-ink-500">System roles</h4>
            <ul className="divide-y divide-ink-100">{q.data.system.map(row)}</ul>
          </div>
        </div>
      )}
      {editing && q.data && <RoleEditor data={q.data} mode={editing.mode} role={editing.role} onClose={() => setEditing(null)} onSaved={invalidate} />}
      {deleting && q.data && <DeleteRoleModal data={q.data} role={deleting} onClose={() => setDeleting(null)} onDone={invalidate} />}
    </Card>
  );
}

// ---------------------------------------------------------------- permission grid

function PermissionGrid({
  catalog,
  state,
  onToggle,
  disabled,
  actorCan,
}: {
  catalog: RolesResponse['catalog'];
  state: (key: string) => { checked: boolean; tag?: { label: string; tone: 'green' | 'red' | 'gray' } };
  onToggle?: (key: string, v: boolean) => void;
  disabled?: boolean;
  actorCan: (key: string) => boolean;
}) {
  return (
    <div className="space-y-4">
      {catalog.map((g) => (
        <fieldset key={g.group} className="rounded-xl border border-ink-200 p-3">
          <legend className="px-1 text-xs font-semibold uppercase tracking-wider text-ink-500">{g.group}</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {g.permissions.map((p) => {
              const s = state(p.key);
              const locked = disabled || !p.delegable || (!s.checked && !actorCan(p.key));
              return (
                <div key={p.key} className={cn('rounded-lg px-2 py-1.5', s.checked && 'bg-brand-50/50')} title={!actorCan(p.key) ? 'You can only grant permissions you hold yourself' : undefined}>
                  <div className="flex items-center gap-2">
                    <Checkbox checked={s.checked} disabled={locked} onChange={(v) => onToggle?.(p.key, v)} label={<span className="font-medium text-ink-800">{p.label}</span>} />
                    {s.tag && (
                      <Badge tone={s.tag.tone} className="!text-[10px]">
                        {s.tag.label}
                      </Badge>
                    )}
                  </div>
                  <p className="ml-6 text-[11px] leading-snug text-ink-500">{p.description}</p>
                </div>
              );
            })}
          </div>
        </fieldset>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- role editor

function RoleEditor({ data, mode, role, onClose, onSaved }: { data: RolesResponse; mode: 'create' | 'edit' | 'view'; role?: RoleSummary; onClose: () => void; onSaved: () => void }) {
  const { can, tenant } = useAuth();
  const [name, setName] = useState(role?.name ?? '');
  const [description, setDescription] = useState(role?.description ?? '');
  const [basedOn, setBasedOn] = useState<string>('');
  const [perms, setPerms] = useState<Set<string>>(new Set(role?.permissions ?? []));
  const readOnly = mode === 'view';
  const isOwner = tenant?.role === 'owner';
  const actorCan = (k: string) => isOwner || can(k as never);

  useEffect(() => {
    if (mode !== 'create' || !basedOn) return;
    const tpl = data.system.find((r) => r.key === basedOn) ?? data.custom.find((r) => r.id === basedOn);
    if (tpl) setPerms(new Set(tpl.permissions.filter((p) => actorCan(p))));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [basedOn]);

  const save = useMutation({
    mutationFn: () => {
      const body = { name, description, permissions: [...perms], ...(mode === 'create' && basedOn && (TENANT_ROLES as readonly string[]).includes(basedOn) ? { basedOn } : {}) };
      return mode === 'create' ? api.post<RoleSummary>('/tenants/current/roles', body) : api.patch<RoleSummary>(`/tenants/current/roles/${role!.id}`, body);
    },
    onSuccess: (r) => {
      toast.success(mode === 'create' ? `Role “${r.name}” created` : 'Role updated — changes apply immediately');
      onSaved();
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const total = data.catalog.reduce((n, g) => n + g.permissions.length, 0);
  return (
    <Modal
      open
      onClose={onClose}
      size="xl"
      icon={ShieldCheck}
      title={mode === 'create' ? 'New custom role' : readOnly ? role!.name : `Edit “${role!.name}”`}
      description={readOnly ? (role?.system ? 'Built-in roles are read-only. Duplicate them by creating a custom role from this template.' : role?.description) : 'Pick exactly what members with this role can see and do.'}
      footer={
        readOnly ? (
          <Button onClick={onClose}>Close</Button>
        ) : (
          <>
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button loading={save.isPending} disabled={name.trim().length < 2} onClick={() => save.mutate()}>
              {mode === 'create' ? 'Create role' : 'Save changes'}
            </Button>
          </>
        )
      }
    >
      <div className="space-y-4">
        {!readOnly && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Role name" required htmlFor="role-name">
              <Input id="role-name" value={name} maxLength={60} placeholder="e.g. Appointment Setter" onChange={(e) => setName(e.target.value)} />
            </Field>
            {mode === 'create' && (
              <Field label="Start from" htmlFor="role-template" hint="Copies the template’s permissions; you can adjust them below.">
                <Select
                  id="role-template"
                  value={basedOn}
                  onChange={(e) => setBasedOn(e.target.value)}
                  options={[{ value: '', label: 'Blank role' }, ...data.system.map((r) => ({ value: r.key, label: r.name })), ...data.custom.map((r) => ({ value: r.id, label: `${r.name} (custom)` }))]}
                />
              </Field>
            )}
            <Field label="Description" htmlFor="role-desc" className="sm:col-span-2">
              <Textarea id="role-desc" rows={2} maxLength={300} value={description} onChange={(e) => setDescription(e.target.value)} />
            </Field>
          </div>
        )}
        <div className="flex items-center justify-between text-xs text-ink-500">
          <span>
            {perms.size} of {total} permissions
          </span>
          {!readOnly && (
            <span className="flex gap-2">
              <button type="button" className="text-brand-700 hover:underline" onClick={() => setPerms(new Set(data.catalog.flatMap((g) => g.permissions.filter((p) => p.delegable && actorCan(p.key)).map((p) => p.key))))}>
                Select all I can grant
              </button>
              <button type="button" className="text-brand-700 hover:underline" onClick={() => setPerms(new Set())}>
                Clear
              </button>
            </span>
          )}
        </div>
        <PermissionGrid
          catalog={data.catalog}
          disabled={readOnly}
          actorCan={actorCan}
          state={(k) => ({ checked: perms.has(k) })}
          onToggle={(k, v) =>
            setPerms((prev) => {
              const next = new Set(prev);
              if (v) next.add(k);
              else next.delete(k);
              return next;
            })
          }
        />
        <Callout tone="blue" title="Owner-only powers">
          {data.ownerOnly.map((p) => p.label).join(', ')} always stay with workspace owners and can’t be added to custom roles.
        </Callout>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- delete with reassignment

function DeleteRoleModal({ data, role, onClose, onDone }: { data: RolesResponse; role: RoleSummary; onClose: () => void; onDone: () => void }) {
  const [target, setTarget] = useState('readonly');
  const options = useMemo(() => roleOptions(data, { includeOwner: false }).filter((o) => o.value !== `custom:${role.id}`), [data, role.id]);
  const del = useMutation({
    mutationFn: () => {
      const ref = target.startsWith('custom:') ? target.slice(7) : target;
      return api.delete<{ reassignedMembers: number }>(`/tenants/current/roles/${role.id}${role.memberCount ? `?reassignTo=${encodeURIComponent(ref)}` : ''}`);
    },
    onSuccess: (r) => {
      toast.success(r.reassignedMembers ? `Role deleted; ${r.reassignedMembers} member(s) reassigned` : 'Role deleted');
      onDone();
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Modal
      open
      onClose={onClose}
      icon={Trash2}
      title={`Delete “${role.name}”?`}
      description={role.memberCount ? `${role.memberCount} member(s) have this role. Choose the role they move to.` : 'Nobody has this role. Pending invitations for it will move to the role below.'}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" loading={del.isPending} onClick={() => del.mutate()}>
            Delete role
          </Button>
        </>
      }
    >
      <Field label="Reassign members and pending invitations to" htmlFor="reassign">
        <Select id="reassign" value={target} onChange={(e) => setTarget(e.target.value)} options={options} />
      </Field>
    </Modal>
  );
}

// ---------------------------------------------------------------- per-member overrides

interface MemberPermissions {
  memberId: string;
  role: string;
  roleName: string;
  inherited: string[];
  grants: string[];
  revokes: string[];
  effective: string[];
}

export function MemberPermissionsModal({ memberId, memberName, onClose }: { memberId: string; memberName: string; onClose: () => void }) {
  const { can, tenant } = useAuth();
  const roles = useRoles();
  const q = useQuery({ queryKey: ['member-permissions', memberId], queryFn: () => api.get<MemberPermissions>(`/tenants/current/members/${memberId}/permissions`) });
  const [grants, setGrants] = useState<Set<string> | null>(null);
  const [revokes, setRevokes] = useState<Set<string> | null>(null);
  const invalidate = useInvalidateTeam();
  const qc = useQueryClient();
  useEffect(() => {
    if (q.data && !grants) {
      setGrants(new Set(q.data.grants));
      setRevokes(new Set(q.data.revokes));
    }
  }, [q.data, grants]);
  const manage = !!roles.data?.canManage && q.data?.role !== 'owner';
  const isOwner = tenant?.role === 'owner';
  const actorCan = (k: string) => isOwner || can(k as never);
  const save = useMutation({
    mutationFn: () => api.patch<MemberPermissions>(`/tenants/current/members/${memberId}/permissions`, { grants: [...(grants ?? [])], revokes: [...(revokes ?? [])] }),
    onSuccess: () => {
      toast.success('Permissions updated — effective immediately');
      qc.invalidateQueries({ queryKey: ['member-permissions', memberId] });
      invalidate();
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const inherited = new Set(q.data?.inherited ?? []);
  const state = (k: string) => {
    const inh = inherited.has(k);
    if (inh && revokes?.has(k)) return { checked: false, tag: { label: 'Revoked', tone: 'red' as const } };
    if (inh) return { checked: true, tag: { label: 'From role', tone: 'gray' as const } };
    if (grants?.has(k)) return { checked: true, tag: { label: 'Granted', tone: 'green' as const } };
    return { checked: false };
  };
  const toggle = (k: string, v: boolean) => {
    const g = new Set(grants);
    const r = new Set(revokes);
    if (inherited.has(k)) {
      if (v) r.delete(k);
      else r.add(k);
    } else if (v) g.add(k);
    else g.delete(k);
    setGrants(g);
    setRevokes(r);
  };
  return (
    <Modal
      open
      onClose={onClose}
      size="xl"
      icon={SlidersHorizontal}
      title={`Adjust permissions — ${memberName}`}
      description={q.data ? `Role: ${q.data.roleName}. Effective permissions = role + granted − revoked.` : undefined}
      footer={
        manage ? (
          <>
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setGrants(new Set());
                setRevokes(new Set());
              }}
            >
              Reset to role
            </Button>
            <Button loading={save.isPending} onClick={() => save.mutate()}>
              Save overrides
            </Button>
          </>
        ) : (
          <Button onClick={onClose}>Close</Button>
        )
      }
    >
      {q.error ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data || !roles.data || !grants ? (
        <Skeleton className="h-72" />
      ) : (
        <div className="space-y-4">
          {q.data.role === 'owner' && <Callout tone="blue">Owners always have every permission. Overrides don’t apply to owners.</Callout>}
          <div className="flex flex-wrap gap-2 text-xs">
            <Badge tone="gray">{q.data.inherited.length} from role</Badge>
            <Badge tone="green">{grants.size} granted</Badge>
            <Badge tone="red">{revokes?.size ?? 0} revoked</Badge>
          </div>
          <PermissionGrid catalog={roles.data.catalog} disabled={!manage} actorCan={actorCan} state={state} onToggle={toggle} />
        </div>
      )}
    </Modal>
  );
}
