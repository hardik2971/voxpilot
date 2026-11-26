import crypto from 'node:crypto';
import type { WhatsAppOutbound, WhatsAppProvider, WhatsAppSendResult } from './types';

/**
 * Sandbox: nothing leaves VoxPilot. Messages are recorded with provider "simulator" and their
 * status is progressed sent → delivered → read by background jobs so workflows and the UI can be tried end-to-end.
 */
export class SandboxWhatsAppProvider implements WhatsAppProvider {
  readonly name = 'simulator' as const;

  async send(_msg: WhatsAppOutbound): Promise<WhatsAppSendResult> {
    return { providerMessageId: `sandbox_${crypto.randomUUID()}` };
  }

  async healthCheck() {
    return { ok: true, message: 'Sandbox mode — messages are simulated and never delivered to real phones.' };
  }
}

/** Delays used by the sandbox status progression (ms). Kept short so demos feel live. */
export const SANDBOX_DELAYS = { delivered: 2_000, read: 8_000, templateReview: 5_000 };
