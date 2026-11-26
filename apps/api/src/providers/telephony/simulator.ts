import crypto from 'node:crypto';
import { enqueue } from '../../queue/queue';
import type { AvailableNumber, CreateCallInput, TelephonyProvider } from './types';

/**
 * Call simulator. Used when no telephony credentials are configured (local development,
 * demos, automated tests). It drives the exact same call state machine, credit settlement,
 * transcript/insight pipeline, workflows and webhooks as real provider callbacks — only the
 * PSTN leg is simulated. Simulated calls are clearly labelled in the UI.
 */
export class SimulatorProvider implements TelephonyProvider {
  readonly name = 'simulator' as const;
  readonly isSimulated = true;
  readonly supportsMediaStreams = false;
  readonly supportsSip = false;

  async createCall(input: CreateCallInput) {
    const providerCallId = `SIM${crypto.randomBytes(12).toString('hex')}`;
    await enqueue('simulator.run', { callId: input.callId, providerCallId }, { dedupeKey: `sim:${input.callId}`, delayMs: 500, maxAttempts: 2 });
    return { providerCallId };
  }
  async hangup() {}
  async searchNumbers(country: string, opts: { areaCode?: string; contains?: string }): Promise<AvailableNumber[]> {
    // Simulated inventory only uses fictional/reserved ranges (NANP 555-01XX, Ofcom drama ranges, etc.).
    const cc = country.toUpperCase();
    const area = /^\d{3}$/.test(opts.areaCode ?? '') ? opts.areaCode! : cc === 'CA' ? '416' : '415';
    const make = (i: number) => {
      const xx = String((Math.floor(Math.random() * 90) + i * 7) % 100).padStart(2, '0');
      if (cc === 'GB') return `+447700900${String(100 + ((i * 37 + Math.floor(Math.random() * 800)) % 900)).padStart(3, '0')}`;
      if (cc === 'AU') return `+6155501${String(1000 + i * 111).slice(-4)}`;
      if (cc === 'IN') return `+911400000${String(100 + i * 11).slice(-3)}`;
      return `+1${area}55501${xx}`;
    };
    return Array.from({ length: 8 }, (_, i) => {
      const num = make(i);
      return {
        numberE164: num,
        friendlyName: num,
        locality: cc === 'US' ? 'San Francisco' : undefined,
        region: cc,
        country: cc,
        capabilities: { voice: true, sms: true },
        monthlyCostMinor: 115,
      };
    }).filter((n) => !opts.contains || n.numberE164.includes(opts.contains));
  }
  async purchaseNumber(numberE164: string) {
    return { providerRef: `SIMPN${numberE164.replace(/\D/g, '')}` };
  }
  async releaseNumber() {}
  verifyWebhook() {
    // The simulator never calls HTTP webhooks; reject any external request claiming to be it.
    return false;
  }
  async healthCheck() {
    return { ok: true, message: 'Call simulator active (no real calls are placed)' };
  }
}
