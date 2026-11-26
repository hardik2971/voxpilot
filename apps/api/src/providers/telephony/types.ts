import type { Request } from 'express';

export interface SipDialTarget {
  /** Full SIP URI, e.g. `sip:+14155550123@pbx.example.com:5061;transport=tls`. */
  uri: string;
  username?: string | null;
  password?: string | null;
}

export interface CreateCallInput {
  callId: string;
  to: string;
  from: string;
  answerUrl: string;
  statusCallbackUrl: string;
  recordingCallbackUrl: string;
  recordingEnabled: boolean;
  ringTimeoutSec: number;
  maxDurationSec: number;
  /** When set the call is placed over a SIP trunk instead of the PSTN `to` number. */
  sip?: SipDialTarget | null;
}

export interface AvailableNumber {
  numberE164: string;
  friendlyName: string;
  locality?: string;
  region?: string;
  country: string;
  capabilities: { voice: boolean; sms: boolean };
  monthlyCostMinor: number;
}

export interface PurchaseNumberOptions {
  voiceUrl: string;
  statusUrl: string;
  /** Approved regulatory bundle (Twilio) required in some countries. */
  bundleSid?: string | null;
}

export interface TelephonyProvider {
  readonly name: 'twilio' | 'plivo' | 'simulator';
  readonly isSimulated: boolean;
  /** Whether the provider can stream call audio over a bidirectional WebSocket (needed by realtime engines). */
  readonly supportsMediaStreams: boolean;
  /** Whether the provider can originate calls to SIP URIs (SIP trunk routing). */
  readonly supportsSip: boolean;
  createCall(input: CreateCallInput): Promise<{ providerCallId: string }>;
  hangup(providerCallId: string): Promise<void>;
  /** Redirect a live call to a human (E.164 number or `sip:` URI). Returns false when unsupported. */
  transfer?(providerCallId: string, target: string, opts: { callId: string; sip?: SipDialTarget | null }): Promise<boolean>;
  /** Point a live call at a new answer URL (used to fall back from a realtime engine to the pipeline). */
  redirect?(providerCallId: string, url: string): Promise<void>;
  searchNumbers(country: string, opts: { areaCode?: string; contains?: string }): Promise<AvailableNumber[]>;
  purchaseNumber(numberE164: string, opts: PurchaseNumberOptions): Promise<{ providerRef: string }>;
  releaseNumber(providerRef: string): Promise<void>;
  /** Validate the provider signature on an inbound webhook. */
  verifyWebhook(req: Request): boolean;
  healthCheck(): Promise<{ ok: boolean; message: string }>;
  downloadRecording?(recordingUrl: string): Promise<Buffer>;
}

/** Normalized provider call status → internal call status. */
export type NormalizedCallStatus = 'initiated' | 'ringing' | 'in_progress' | 'completed' | 'busy' | 'no_answer' | 'failed' | 'canceled';
