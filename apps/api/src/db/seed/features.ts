import type * as s from '../schema';

/** Context handed to each feature's demo seeder (Brightline Solar workspace). */
export interface FeatureSeedCtx {
  tenantId: string;
  timezone: string;
  owner: typeof s.users.$inferSelect;
  team: (typeof s.users.$inferSelect)[];
  /** Ava (outbound prompt agent) and Leo (inbound receptionist). */
  ava: typeof s.agents.$inferSelect;
  leo: typeof s.agents.$inferSelect;
  contacts: (typeof s.contacts.$inferSelect)[];
  mainLine: typeof s.phoneNumbers.$inferSelect;
  /** Date `days` ago at a business hour (deterministic helper from the main seeder). */
  ago: (days: number, hour?: number, minute?: number) => Date;
}

import { seedFlowDemo } from './feature-flow';
import { seedFlowBuilderDemo } from './feature-flow-builder';
import { seedFormsGoogleDemo } from './feature-forms-google';
import { seedMessagingDemo } from './feature-messaging';
import { seedWidgetDemo } from './feature-widget';
import { seedTelephonyDemo } from './feature-telephony';
import { seedPlatformDemo } from './feature-platform';
import { seedKycDemo } from './feature-kyc';
import { seedRolesDemo } from './feature-roles';
import { seedSchedulingDemo } from './feature-scheduling';

/** Order matters: forms exist before flows reference them; flows before widgets. */
export async function seedFeatureDemos(ctx: FeatureSeedCtx) {
  const forms = await seedFormsGoogleDemo(ctx);
  await seedFlowDemo(ctx, forms);
  await seedFlowBuilderDemo(ctx);
  await seedWidgetDemo(ctx);
  await seedMessagingDemo(ctx);
  await seedTelephonyDemo(ctx);
  await seedKycDemo(ctx);
  await seedRolesDemo(ctx);
  await seedSchedulingDemo(ctx);
}

/** Platform-wide (not tenant) demo data: plugins, translations, SEO/branding defaults, KYC queue samples. */
export async function seedPlatformFeatures() {
  await seedPlatformDemo();
}
