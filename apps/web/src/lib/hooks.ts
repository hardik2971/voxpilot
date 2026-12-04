import { useQuery } from '@tanstack/react-query';
import { api } from './api';

export interface TenantInfo {
  id: string;
  name: string;
  slug: string;
  timezone: string;
  country: string;
  locale: string;
  industry: string | null;
  website: string | null;
  status: string;
  lowCreditThreshold: number;
  trialEndsAt: string | null;
  compliance: {
    allowedCountries: string[];
    callingHoursStart: string;
    callingHoursEnd: string;
    requireConsent: boolean;
    aiDisclosureEnabled: boolean;
    aiDisclosureMessage: string;
    recordingDisclosureMessage: string;
    dncListReviewed: boolean;
    acknowledgedTerms: boolean;
    acknowledgedAt?: string | null;
  };
  recordingPolicy: { enabled: boolean; requireConsent: boolean; retentionDays: number; transcriptRetentionDays: number };
  complianceGaps: string[];
  plan: { id: string; name: string; slug: string; limits: Record<string, number>; includedCredits: number; priceMonthly: number; currency: string } | null;
  usage: Record<string, { used: number; limit: number }>;
  credits: { available: number; reserved: number; lifetimeConsumed: number };
  role: string;
  permissions: string[];
  supportSession: boolean;
}

/** Current workspace (credits, plan, compliance gaps). Shared across layout and pages. */
export function useTenant() {
  return useQuery({ queryKey: ['tenant-current'], queryFn: () => api.get<TenantInfo>('/tenants/current'), staleTime: 15_000 });
}

export function usePublicConfig() {
  return useQuery({
    queryKey: ['public-config'],
    queryFn: () => api.get<{ platformName: string; supportEmail: string; signupEnabled: boolean; trialCredits: number; maintenance: { enabled: boolean; message: string }; demoMode: boolean; demoAccounts?: { role: 'owner' | 'super_admin'; email: string; password: string }[]; sandboxPayments: boolean }>('/public/config'),
    staleTime: 60_000,
  });
}
