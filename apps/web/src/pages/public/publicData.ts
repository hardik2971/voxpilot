import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';

export interface PublicPlan {
  id: string;
  name: string;
  slug: string;
  description: string;
  priceMonthly: number;
  priceYearly: number;
  currency: string;
  includedCredits: number;
  trialDays: number;
  limits: Record<string, number>;
  features: string[];
  isFeatured: boolean;
}
export interface PublicPackage {
  id: string;
  name: string;
  credits: number;
  bonusCredits: number;
  price: number;
  currency: string;
}

export function usePublicPlans() {
  return useQuery({ queryKey: ['public-plans'], queryFn: () => api.get<{ plans: PublicPlan[]; packages: PublicPackage[] }>('/public/plans'), staleTime: 60_000 });
}

export const limitLabel = (n: number | undefined) => (n === undefined ? '—' : n < 0 ? 'Unlimited' : n.toLocaleString());
