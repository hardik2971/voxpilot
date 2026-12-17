import { lazy, Suspense, type ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useAuth } from './lib/auth';
import { AppLayout } from './components/layout/AppLayout';
import { AdminLayout } from './components/layout/AdminLayout';
import { PublicLayout } from './components/layout/PublicLayout';
import { LogoMark, Spinner } from './components/ui';

const P = {
  Landing: lazy(() => import('./pages/public/Landing')),
  Pricing: lazy(() => import('./pages/public/Pricing')),
  Legal: lazy(() => import('./pages/public/Legal')),
  Contact: lazy(() => import('./pages/public/Contact')),
  SandboxCheckout: lazy(() => import('./pages/public/SandboxCheckout')),
  NotFound: lazy(() => import('./pages/public/NotFound')),
  Login: lazy(() => import('./pages/auth/Login')),
  Register: lazy(() => import('./pages/auth/Register')),
  ForgotPassword: lazy(() => import('./pages/auth/ForgotPassword')),
  ResetPassword: lazy(() => import('./pages/auth/ResetPassword')),
  VerifyEmail: lazy(() => import('./pages/auth/VerifyEmail')),
  AcceptInvite: lazy(() => import('./pages/auth/AcceptInvite')),
};
const A = {
  Dashboard: lazy(() => import('./pages/app/Dashboard')),
  AgentsList: lazy(() => import('./pages/app/agents/AgentsList')),
  AgentEditor: lazy(() => import('./pages/app/agents/AgentEditor')),
  Flows: lazy(() => import('./pages/app/flows/FlowsPage')),
  FlowEditor: lazy(() => import('./pages/app/flows/FlowEditor')),
  Voices: lazy(() => import('./pages/app/Voices')),
  Knowledge: lazy(() => import('./pages/app/Knowledge')),
  ContactsList: lazy(() => import('./pages/app/contacts/ContactsList')),
  ContactImport: lazy(() => import('./pages/app/contacts/ContactImport')),
  ContactDetail: lazy(() => import('./pages/app/contacts/ContactDetail')),
  CampaignsList: lazy(() => import('./pages/app/campaigns/CampaignsList')),
  CampaignWizard: lazy(() => import('./pages/app/campaigns/CampaignWizard')),
  CampaignDetail: lazy(() => import('./pages/app/campaigns/CampaignDetail')),
  CallsList: lazy(() => import('./pages/app/calls/CallsList')),
  CallDetail: lazy(() => import('./pages/app/calls/CallDetail')),
  Leads: lazy(() => import('./pages/app/Leads')),
  Analytics: lazy(() => import('./pages/app/Analytics')),
  Numbers: lazy(() => import('./pages/app/Numbers')),
  Integrations: lazy(() => import('./pages/app/Integrations')),
  Billing: lazy(() => import('./pages/app/Billing')),
  Team: lazy(() => import('./pages/app/Team')),
  Settings: lazy(() => import('./pages/app/Settings')),
  Forms: lazy(() => import('./pages/app/Forms')),
  Widgets: lazy(() => import('./pages/app/Widgets')),
  NewWidget: lazy(() => import('./pages/app/Widgets').then((m) => ({ default: m.NewWidget }))),
  Messaging: lazy(() => import('./pages/app/Messaging')),
  Verification: lazy(() => import('./pages/app/Verification')),
};
const S = {
  Overview: lazy(() => import('./pages/admin/Overview')),
  Tenants: lazy(() => import('./pages/admin/Tenants')),
  TenantDetail: lazy(() => import('./pages/admin/TenantDetail')),
  Users: lazy(() => import('./pages/admin/Users')),
  Plans: lazy(() => import('./pages/admin/Plans')),
  Packages: lazy(() => import('./pages/admin/Packages')),
  Providers: lazy(() => import('./pages/admin/Providers')),
  Numbers: lazy(() => import('./pages/admin/Numbers')),
  Queue: lazy(() => import('./pages/admin/Queue')),
  Webhooks: lazy(() => import('./pages/admin/Webhooks')),
  Usage: lazy(() => import('./pages/admin/Usage')),
  Announcements: lazy(() => import('./pages/admin/Announcements')),
  Audit: lazy(() => import('./pages/admin/Audit')),
  Settings: lazy(() => import('./pages/admin/Settings')),
  Kyc: lazy(() => import('./pages/admin/Kyc')),
  Plugins: lazy(() => import('./pages/admin/Plugins')),
  Translations: lazy(() => import('./pages/admin/Translations')),
  SipTrunks: lazy(() => import('./pages/admin/SipTrunks')),
};

export function FullScreenLoader() {
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4">
      <LogoMark size={44} className="animate-pulse" />
      <Spinner />
    </div>
  );
}

function RequireAuth({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  const loc = useLocation();
  if (loading) return <FullScreenLoader />;
  if (!user) return <Navigate to={`/login?next=${encodeURIComponent(loc.pathname + loc.search)}`} replace />;
  return <>{children}</>;
}

function RequireTenant({ children }: { children: ReactNode }) {
  const { tenant, supportGrant, isPlatformAdmin } = useAuth();
  if (!tenant && !supportGrant) return <Navigate to={isPlatformAdmin ? '/admin' : '/register?workspace=1'} replace />;
  return <>{children}</>;
}

function RequireAdmin({ children }: { children: ReactNode }) {
  const { isPlatformAdmin } = useAuth();
  if (!isPlatformAdmin) return <Navigate to="/app" replace />;
  return <>{children}</>;
}

function GuestOnly({ children }: { children: ReactNode }) {
  const { user, loading, tenant } = useAuth();
  const loc = useLocation();
  if (loading) return <FullScreenLoader />;
  if (user) {
    const next = new URLSearchParams(loc.search).get('next');
    return <Navigate to={next && next.startsWith('/') ? next : tenant ? '/app' : '/admin'} replace />;
  }
  return <>{children}</>;
}

export default function App() {
  return (
    <Suspense fallback={<FullScreenLoader />}>
      <Routes>
        <Route element={<PublicLayout />}>
          <Route path="/" element={<P.Landing />} />
          <Route path="/pricing" element={<P.Pricing />} />
          <Route path="/terms" element={<P.Legal kind="terms" />} />
          <Route path="/privacy" element={<P.Legal kind="privacy" />} />
          <Route path="/acceptable-use" element={<P.Legal kind="aup" />} />
          <Route path="/delete-account" element={<P.Legal kind="deletion" />} />
          <Route path="/contact" element={<P.Contact />} />
        </Route>
        <Route path="/login" element={<GuestOnly><P.Login /></GuestOnly>} />
        <Route path="/register" element={<P.Register />} />
        <Route path="/forgot-password" element={<P.ForgotPassword />} />
        <Route path="/reset-password" element={<P.ResetPassword />} />
        <Route path="/verify-email" element={<P.VerifyEmail />} />
        <Route path="/invite/:token" element={<P.AcceptInvite />} />
        <Route path="/checkout/sandbox/:paymentId" element={<RequireAuth><P.SandboxCheckout /></RequireAuth>} />

        <Route path="/app" element={<RequireAuth><RequireTenant><AppLayout /></RequireTenant></RequireAuth>}>
          <Route index element={<A.Dashboard />} />
          <Route path="agents" element={<A.AgentsList />} />
          <Route path="agents/new" element={<A.AgentEditor />} />
          <Route path="agents/:id" element={<A.AgentEditor />} />
          <Route path="flows" element={<A.Flows />} />
          <Route path="flows/:id" element={<A.FlowEditor />} />
          <Route path="voices" element={<A.Voices />} />
          <Route path="knowledge" element={<A.Knowledge />} />
          <Route path="contacts" element={<A.ContactsList />} />
          <Route path="contacts/import" element={<A.ContactImport />} />
          <Route path="contacts/:id" element={<A.ContactDetail />} />
          <Route path="campaigns" element={<A.CampaignsList />} />
          <Route path="campaigns/new" element={<A.CampaignWizard />} />
          <Route path="campaigns/:id" element={<A.CampaignDetail />} />
          <Route path="calls" element={<A.CallsList />} />
          <Route path="calls/:id" element={<A.CallDetail />} />
          <Route path="leads" element={<A.Leads />} />
          <Route path="analytics" element={<A.Analytics />} />
          <Route path="numbers" element={<A.Numbers />} />
          <Route path="integrations" element={<A.Integrations />} />
          <Route path="billing" element={<A.Billing />} />
          <Route path="team" element={<A.Team />} />
          <Route path="settings" element={<A.Settings />} />
          <Route path="forms" element={<A.Forms />} />
          <Route path="widgets" element={<A.Widgets />} />
          <Route path="widgets/new" element={<A.NewWidget />} />
          <Route path="messaging" element={<A.Messaging />} />
          <Route path="verification" element={<A.Verification />} />
          <Route path="*" element={<P.NotFound />} />
        </Route>

        <Route path="/admin" element={<RequireAuth><RequireAdmin><AdminLayout /></RequireAdmin></RequireAuth>}>
          <Route index element={<S.Overview />} />
          <Route path="tenants" element={<S.Tenants />} />
          <Route path="tenants/:id" element={<S.TenantDetail />} />
          <Route path="users" element={<S.Users />} />
          <Route path="plans" element={<S.Plans />} />
          <Route path="packages" element={<S.Packages />} />
          <Route path="providers" element={<S.Providers />} />
          <Route path="numbers" element={<S.Numbers />} />
          <Route path="queue" element={<S.Queue />} />
          <Route path="webhooks" element={<S.Webhooks />} />
          <Route path="usage" element={<S.Usage />} />
          <Route path="announcements" element={<S.Announcements />} />
          <Route path="audit" element={<S.Audit />} />
          <Route path="settings" element={<S.Settings />} />
          <Route path="kyc" element={<S.Kyc />} />
          <Route path="plugins" element={<S.Plugins />} />
          <Route path="translations" element={<S.Translations />} />
          <Route path="sip-trunks" element={<S.SipTrunks />} />
          <Route path="*" element={<P.NotFound />} />
        </Route>
        <Route path="*" element={<P.NotFound />} />
      </Routes>
    </Suspense>
  );
}
