import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Permission, TenantRole } from '@voxpilot/shared';
import { api, bindSessionHandlers, getSupportGrant, refreshSession, setAccessToken, setSupportGrant } from './api';

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  platformRole: 'super_admin' | 'support' | null;
  emailVerified: boolean;
}
export interface SessionTenant {
  id: string;
  name: string;
  slug: string;
  status: string;
  /** Built-in role key, or 'custom' for a workspace custom role. */
  role: TenantRole | 'custom';
  roleName?: string;
  customRoleId?: string | null;
  /** Effective permissions (role + member grants − revokes). */
  permissions: Permission[];
}
export interface Session {
  accessToken: string;
  expiresIn: number;
  user: SessionUser;
  tenant: SessionTenant | null;
  memberships: { tenantId: string; name: string; slug: string; status: string; role: string }[];
}

interface AuthCtx {
  session: Session | null;
  loading: boolean;
  user: SessionUser | null;
  tenant: SessionTenant | null;
  supportGrant: { id: string; tenantName: string; expiresAt: string } | null;
  can: (p: Permission) => boolean;
  isPlatformAdmin: boolean;
  login: (email: string, password: string) => Promise<Session>;
  register: (input: Record<string, unknown>) => Promise<Session>;
  logout: () => Promise<void>;
  switchTenant: (tenantId: string) => Promise<void>;
  applySession: (s: Session) => void;
  reload: () => Promise<void>;
  startSupport: (grant: { id: string; tenantName: string; expiresAt: string }) => Promise<void>;
  endSupport: () => Promise<void>;
}

const Ctx = createContext<AuthCtx | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [supportGrant, setSupport] = useState<AuthCtx['supportGrant']>(() => {
    try {
      const raw = sessionStorage.getItem('vp_support_meta');
      return raw && getSupportGrant() ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  });
  const qc = useQueryClient();
  const timer = useRef<number | null>(null);

  const schedule = useCallback((s: Session) => {
    if (timer.current) window.clearTimeout(timer.current);
    // Refresh one minute before the access token expires.
    timer.current = window.setTimeout(() => void refreshSession(s.tenant?.id).catch(() => undefined), Math.max(30, s.expiresIn - 60) * 1000);
  }, []);

  const applySession = useCallback(
    (s: Session) => {
      setAccessToken(s.accessToken);
      setSession(s);
      schedule(s);
    },
    [schedule],
  );

  useEffect(() => {
    bindSessionHandlers({
      refreshed: (s) => {
        setSession(s);
        schedule(s);
      },
      unauthorized: () => {
        setAccessToken(null);
        setSession(null);
      },
    });
    refreshSession()
      .then((s) => s && schedule(s))
      .catch(() => undefined)
      .finally(() => setLoading(false));
    return () => {
      if (timer.current) window.clearTimeout(timer.current);
    };
  }, [schedule]);

  const login = useCallback(
    async (email: string, password: string) => {
      const s = await api.post<Session>('/auth/login', { email, password });
      qc.clear();
      applySession(s);
      return s;
    },
    [applySession, qc],
  );

  const register = useCallback(
    async (input: Record<string, unknown>) => {
      const s = await api.post<Session>('/auth/register', input);
      qc.clear();
      applySession(s);
      return s;
    },
    [applySession, qc],
  );

  const logout = useCallback(async () => {
    await api.post('/auth/logout').catch(() => undefined);
    setAccessToken(null);
    setSupportGrant(null);
    setSupport(null);
    setSession(null);
    qc.clear();
  }, [qc]);

  const switchTenant = useCallback(
    async (tenantId: string) => {
      const s = await api.post<Session>('/auth/switch-tenant', { tenantId });
      qc.clear();
      applySession(s);
    },
    [applySession, qc],
  );

  const reload = useCallback(async () => {
    const s = await api.get<Session>('/auth/me');
    applySession(s);
  }, [applySession]);

  const startSupport = useCallback(
    async (grant: { id: string; tenantName: string; expiresAt: string }) => {
      setSupportGrant(grant.id);
      setSupport(grant);
      try {
        sessionStorage.setItem('vp_support_meta', JSON.stringify(grant));
      } catch {
        /* ignore */
      }
      qc.clear();
    },
    [qc],
  );

  const endSupport = useCallback(async () => {
    const id = getSupportGrant();
    setSupportGrant(null);
    setSupport(null);
    try {
      sessionStorage.removeItem('vp_support_meta');
    } catch {
      /* ignore */
    }
    if (id) await api.delete(`/admin/support-sessions/${id}`).catch(() => undefined);
    qc.clear();
  }, [qc]);

  // Live effective permissions: role/override changes made by an admin show up without re-login
  // (refetched on focus and every minute; the API enforces them immediately regardless).
  const live = useQuery({
    queryKey: ['my-permissions', session?.tenant?.id],
    queryFn: () => api.get<{ role: SessionTenant['role']; roleName: string; customRoleId: string | null; permissions: Permission[] }>('/tenants/current/my-permissions'),
    enabled: !!session?.tenant && !supportGrant,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
    staleTime: 15_000,
    retry: false,
  });

  const value = useMemo<AuthCtx>(() => {
    const baseTenant = supportGrant ? null : (session?.tenant ?? null);
    const fresh = live.data && baseTenant ? live.data : null;
    const tenant = baseTenant && fresh ? { ...baseTenant, role: fresh.role, roleName: fresh.roleName, customRoleId: fresh.customRoleId, permissions: fresh.permissions } : baseTenant;
    const perms = new Set<Permission>(supportGrant ? ([] as Permission[]) : (tenant?.permissions ?? []));
    return {
      session,
      loading,
      user: session?.user ?? null,
      tenant,
      supportGrant,
      can: (p) => (supportGrant ? p.endsWith('.view') || p === 'calls.transcripts' || p === 'dashboard.view' : perms.has(p)),
      isPlatformAdmin: !!session?.user.platformRole,
      login,
      register,
      logout,
      switchTenant,
      applySession,
      reload,
      startSupport,
      endSupport,
    };
  }, [session, live.data, loading, supportGrant, login, register, logout, switchTenant, applySession, reload, startSupport, endSupport]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const c = useContext(Ctx);
  if (!c) throw new Error('useAuth must be used inside AuthProvider');
  return c;
}
