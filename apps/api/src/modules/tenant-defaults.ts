import { complianceSettingsSchema, recordingPolicySchema } from '@voxpilot/shared';

/** Safe defaults: outbound calling is blocked until the tenant completes compliance setup. */
export function defaultCompliance(country = 'US') {
  return complianceSettingsSchema.parse({
    allowedCountries: [],
    requireConsent: true,
    aiDisclosureEnabled: true,
    dncListReviewed: false,
    acknowledgedTerms: false,
    callingHoursStart: '09:00',
    callingHoursEnd: country === 'US' ? '20:00' : '19:00',
  });
}

export function defaultRecordingPolicy() {
  return recordingPolicySchema.parse({});
}
