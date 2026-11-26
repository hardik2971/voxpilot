import { config } from '../../config';
import { getSettings } from '../../services/settings';
import { resolveCredential } from '../credentials';
import { PlivoProvider } from './plivo';
import { SimulatorProvider } from './simulator';
import { TwilioProvider } from './twilio';
import type { TelephonyProvider } from './types';

export * from './types';

const simulator = new SimulatorProvider();

/** Pick the telephony adapter for a tenant (optionally forcing a provider). */
export async function getTelephony(tenantId: string | null, preferred?: string | null): Promise<TelephonyProvider> {
  if (preferred === 'simulator') return simulator;
  const settings = await getSettings();
  if (preferred !== 'plivo' || !settings.featureFlags.plivo) {
    const twilio = await resolveCredential('twilio', tenantId);
    if (twilio?.secrets.accountSid && twilio.secrets.authToken) return new TwilioProvider({ accountSid: twilio.secrets.accountSid, authToken: twilio.secrets.authToken });
  }
  if (settings.featureFlags.plivo) {
    const plivo = await resolveCredential('plivo', tenantId);
    if (plivo?.secrets.authId && plivo.secrets.authToken) return new PlivoProvider({ authId: plivo.secrets.authId, authToken: plivo.secrets.authToken });
  }
  if (config.callSimulator) return simulator;
  throw new Error('No telephony provider is configured. Add Twilio credentials in Super Admin → Providers.');
}

export async function getTelephonyByName(name: string, tenantId: string | null): Promise<TelephonyProvider | null> {
  if (name === 'simulator') return simulator;
  if (name === 'twilio') {
    const c = await resolveCredential('twilio', tenantId);
    return c ? new TwilioProvider({ accountSid: c.secrets.accountSid!, authToken: c.secrets.authToken! }) : null;
  }
  if (name === 'plivo') {
    const c = await resolveCredential('plivo', tenantId);
    return c ? new PlivoProvider({ authId: c.secrets.authId!, authToken: c.secrets.authToken! }) : null;
  }
  return null;
}
