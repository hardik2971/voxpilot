export const TENANT_STATUSES = ['trial', 'active', 'past_due', 'suspended', 'closed'] as const;
export type TenantStatus = (typeof TENANT_STATUSES)[number];

/** `paused`: published but switched off (Flow Builder "Inactive") — it takes no calls, chats or campaigns. */
export const AGENT_STATUSES = ['draft', 'published', 'paused', 'archived'] as const;
export type AgentStatus = (typeof AGENT_STATUSES)[number];

export const CALL_DIRECTIONS = ['inbound', 'outbound', 'both'] as const;
export type AgentDirection = (typeof CALL_DIRECTIONS)[number];

export const CAMPAIGN_STATUSES = [
  'draft',
  'scheduled',
  'queued',
  'running',
  'paused',
  'completed',
  'cancelled',
  'failed',
] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];

export const CAMPAIGN_TYPES = ['outbound', 'inbound', 'callback'] as const;
export type CampaignType = (typeof CAMPAIGN_TYPES)[number];

export const CAMPAIGN_GOALS = [
  'lead_qualification',
  'appointment_setting',
  'sales',
  'survey',
  'support',
  'reminder',
] as const;
export type CampaignGoal = (typeof CAMPAIGN_GOALS)[number];

export const CAMPAIGN_GOAL_LABELS: Record<CampaignGoal, string> = {
  lead_qualification: 'Lead Qualification',
  appointment_setting: 'Appointment Setting',
  sales: 'Sales Outreach',
  survey: 'Survey & Feedback',
  support: 'Customer Support',
  reminder: 'Reminders & Confirmations',
};

export const CAMPAIGN_CONTACT_STATUSES = [
  'pending',
  'queued',
  'in_progress',
  'retry_scheduled',
  'completed',
  'failed',
  'skipped',
  'cancelled',
] as const;
export type CampaignContactStatus = (typeof CAMPAIGN_CONTACT_STATUSES)[number];

export const CALL_STATUSES = [
  'queued',
  'initiated',
  'ringing',
  'in_progress',
  'completed',
  'busy',
  'no_answer',
  'failed',
  'canceled',
] as const;
export type CallStatus = (typeof CALL_STATUSES)[number];

export const TERMINAL_CALL_STATUSES: CallStatus[] = ['completed', 'busy', 'no_answer', 'failed', 'canceled'];

/** Outcomes that a campaign retry policy may opt into. */
export const RETRYABLE_OUTCOMES = ['no_answer', 'busy', 'failed', 'voicemail'] as const;
export type RetryableOutcome = (typeof RETRYABLE_OUTCOMES)[number];

export const CALL_DISPOSITIONS = [
  'qualified',
  'appointment_booked',
  'callback_requested',
  'interested',
  'not_interested',
  'voicemail',
  'wrong_number',
  'do_not_call',
  'escalated',
  'no_answer',
  'busy',
  'failed',
  'completed',
] as const;
export type CallDisposition = (typeof CALL_DISPOSITIONS)[number];

export const DISPOSITION_LABELS: Record<CallDisposition, string> = {
  qualified: 'Qualified',
  appointment_booked: 'Appointment booked',
  callback_requested: 'Callback requested',
  interested: 'Interested',
  not_interested: 'Not interested',
  voicemail: 'Voicemail',
  wrong_number: 'Wrong number',
  do_not_call: 'Do not call',
  escalated: 'Escalated to human',
  no_answer: 'No answer',
  busy: 'Busy',
  failed: 'Failed',
  completed: 'Completed',
};

export const CONSENT_STATUSES = ['granted', 'unknown', 'denied', 'revoked'] as const;
export type ConsentStatus = (typeof CONSENT_STATUSES)[number];

export const LEAD_STAGES = ['new', 'contacted', 'qualified', 'appointment', 'converted', 'lost'] as const;
export type LeadStage = (typeof LEAD_STAGES)[number];
export const LEAD_STAGE_LABELS: Record<LeadStage, string> = {
  new: 'New',
  contacted: 'Contacted',
  qualified: 'Qualified',
  appointment: 'Appointment',
  converted: 'Converted',
  lost: 'Lost',
};

export const LEAD_TEMPERATURES = ['hot', 'warm', 'cold'] as const;
export type LeadTemperature = (typeof LEAD_TEMPERATURES)[number];

export const SENTIMENTS = ['positive', 'neutral', 'negative'] as const;
export type Sentiment = (typeof SENTIMENTS)[number];

export const KNOWLEDGE_SOURCE_TYPES = ['file', 'url', 'text', 'website'] as const;
export type KnowledgeSourceType = (typeof KNOWLEDGE_SOURCE_TYPES)[number];
export const KNOWLEDGE_STATUSES = ['pending', 'processing', 'ready', 'failed'] as const;
export type KnowledgeStatus = (typeof KNOWLEDGE_STATUSES)[number];

export const KNOWLEDGE_MAX_FILE_BYTES = 10 * 1024 * 1024;
export const KNOWLEDGE_ALLOWED_EXTENSIONS = ['.pdf', '.docx', '.txt', '.md', '.markdown'] as const;

export const CREDIT_LEDGER_TYPES = [
  'grant',
  'purchase',
  'reserve',
  'consume',
  'release',
  'refund',
  'expire',
  'adjustment',
] as const;
export type CreditLedgerType = (typeof CREDIT_LEDGER_TYPES)[number];

export const TELEPHONY_PROVIDERS = ['twilio', 'plivo', 'simulator'] as const;
export type TelephonyProviderName = (typeof TELEPHONY_PROVIDERS)[number];

export const PROVIDER_KINDS = {
  twilio: 'telephony',
  plivo: 'telephony',
  elevenlabs: 'voice',
  openai: 'llm',
  stripe: 'payments',
  paypal: 'payments',
  razorpay: 'payments',
  google: 'integration',
  whatsapp_meta: 'messaging',
} as const;
export type ProviderName = keyof typeof PROVIDER_KINDS;

export const PAYMENT_PROVIDERS = ['stripe', 'paypal', 'razorpay', 'sandbox'] as const;
export type PaymentProviderName = (typeof PAYMENT_PROVIDERS)[number];

/** Agent languages. ElevenLabs Multilingual v2 covers 29 languages; v3 / Flash v2.5 add more. */
export const LANGUAGES: { code: string; label: string }[] = [
  { code: 'en-US', label: 'English (US)' },
  { code: 'en-GB', label: 'English (UK)' },
  { code: 'en-IN', label: 'English (India)' },
  { code: 'en-AU', label: 'English (Australia)' },
  { code: 'es-ES', label: 'Spanish (Spain)' },
  { code: 'es-MX', label: 'Spanish (Mexico)' },
  { code: 'fr-FR', label: 'French' },
  { code: 'fr-CA', label: 'French (Canada)' },
  { code: 'de-DE', label: 'German' },
  { code: 'it-IT', label: 'Italian' },
  { code: 'pt-BR', label: 'Portuguese (Brazil)' },
  { code: 'pt-PT', label: 'Portuguese (Portugal)' },
  { code: 'nl-NL', label: 'Dutch' },
  { code: 'pl-PL', label: 'Polish' },
  { code: 'sv-SE', label: 'Swedish' },
  { code: 'da-DK', label: 'Danish' },
  { code: 'fi-FI', label: 'Finnish' },
  { code: 'cs-CZ', label: 'Czech' },
  { code: 'sk-SK', label: 'Slovak' },
  { code: 'ro-RO', label: 'Romanian' },
  { code: 'bg-BG', label: 'Bulgarian' },
  { code: 'hr-HR', label: 'Croatian' },
  { code: 'el-GR', label: 'Greek' },
  { code: 'hu-HU', label: 'Hungarian' },
  { code: 'tr-TR', label: 'Turkish' },
  { code: 'ru-RU', label: 'Russian' },
  { code: 'uk-UA', label: 'Ukrainian' },
  { code: 'ar-SA', label: 'Arabic' },
  { code: 'hi-IN', label: 'Hindi' },
  { code: 'ta-IN', label: 'Tamil' },
  { code: 'id-ID', label: 'Indonesian' },
  { code: 'ms-MY', label: 'Malay' },
  { code: 'fil-PH', label: 'Filipino' },
  { code: 'vi-VN', label: 'Vietnamese' },
  { code: 'zh-CN', label: 'Chinese (Mandarin)' },
  { code: 'ja-JP', label: 'Japanese' },
  { code: 'ko-KR', label: 'Korean' },
];

export const AGENT_TYPES = ['prompt', 'flow', 'incoming'] as const;
export type AgentType = (typeof AGENT_TYPES)[number];
export const AGENT_TYPE_LABELS: Record<AgentType, { label: string; description: string }> = {
  prompt: { label: 'Conversational', description: 'Free-form AI conversation driven by a prompt, knowledge base and tools.' },
  flow: { label: 'Flow', description: 'Deterministic conversation built on a visual flow: messages, questions, conditions, API calls, transfers.' },
  incoming: { label: 'Incoming', description: 'Inbound receptionist: answers your numbers, routes callers to departments and captures forms.' },
};

/** How audio is processed during a call. */
export const VOICE_ENGINES = ['pipeline', 'openai_realtime', 'elevenlabs_convai'] as const;
export type VoiceEngine = (typeof VOICE_ENGINES)[number];
export const VOICE_ENGINE_LABELS: Record<VoiceEngine, { label: string; description: string; requires: string[] }> = {
  pipeline: { label: 'Standard pipeline', description: 'Speech-to-text → LLM → ElevenLabs text-to-speech, turn by turn. Works with Twilio, Plivo and SIP.', requires: [] },
  openai_realtime: { label: 'OpenAI Realtime (speech-to-speech)', description: 'Lowest latency, natural interruptions. Streams call audio to OpenAI gpt-realtime-2 / gpt-realtime over Twilio/Plivo media streams.', requires: ['openai'] },
  elevenlabs_convai: { label: 'ElevenLabs Conversational AI', description: 'ElevenLabs agent platform handles turn-taking and voice end-to-end over a media stream.', requires: ['elevenlabs'] },
};

export const VOICE_MODELS: { id: string; label: string }[] = [
  { id: 'eleven_flash_v2_5', label: 'Flash v2.5 — lowest latency' },
  { id: 'eleven_turbo_v2_5', label: 'Turbo v2.5 — fast, multilingual' },
  { id: 'eleven_multilingual_v2', label: 'Multilingual v2 — 29 languages, highest stability' },
  { id: 'eleven_v3', label: 'Eleven v3 — most expressive (70+ languages)' },
];

export interface RealtimeModelInfo {
  id: string;
  label: string;
  /** Accepts `session.reasoning.effort` (reasoning-capable Realtime models). */
  reasoning?: boolean;
  recommended?: boolean;
  /** USD per 1M tokens (OpenAI model page). */
  pricing?: { audioIn: number; audioInCached: number; audioOut: number; textIn: number; textInCached: number; textOut: number };
}

/** Default for new agents. */
export const DEFAULT_REALTIME_MODEL = 'gpt-realtime-2';
export const REALTIME_MODELS: RealtimeModelInfo[] = [
  {
    id: 'gpt-realtime-2',
    label: 'gpt-realtime-2 — reasoning speech-to-speech (recommended)',
    reasoning: true,
    recommended: true,
    // https://developers.openai.com/api/docs/models/gpt-realtime-2
    pricing: { audioIn: 32, audioInCached: 0.4, audioOut: 64, textIn: 4, textInCached: 0.4, textOut: 24 },
  },
  { id: 'gpt-realtime', label: 'gpt-realtime — production speech-to-speech' },
  { id: 'gpt-realtime-mini', label: 'gpt-realtime-mini — economical' },
];
/** `session.reasoning.effort` values (default "low" per the Realtime API reference). */
export const REALTIME_REASONING_EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh'] as const;
export type RealtimeReasoningEffort = (typeof REALTIME_REASONING_EFFORTS)[number];
export function realtimeModelSupportsReasoning(model: string): boolean {
  return REALTIME_MODELS.some((m) => m.id === model && m.reasoning) || /^gpt-realtime-2($|-)/.test(model);
}

/** Background (ambient) sound mixed under the agent's voice on calls. */
export const AMBIENT_SOUNDS = ['off', 'office', 'call_center', 'cafe', 'soft_static'] as const;
export type AmbientSound = (typeof AMBIENT_SOUNDS)[number];
export const AMBIENT_SOUND_LABELS: Record<AmbientSound, { label: string; description: string }> = {
  off: { label: 'Off', description: 'No background sound.' },
  office: { label: 'Office', description: 'Quiet office: air handling, distant chatter and keyboards.' },
  call_center: { label: 'Call center', description: 'Busy contact center murmur.' },
  cafe: { label: 'Café', description: 'Coffee-shop chatter with the odd cup clink.' },
  soft_static: { label: 'Soft static', description: 'Gentle line hiss, like a classic phone line.' },
};
export const DEFAULT_AMBIENT_VOLUME = 15;
export const REALTIME_VOICES = ['alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse', 'marin', 'cedar'] as const;

export const LLM_MODELS: { id: string; label: string; costPerMinuteMinor: number }[] = [
  { id: 'gpt-4o-mini', label: 'GPT-4o mini — fast & economical', costPerMinuteMinor: 1 },
  { id: 'gpt-4o', label: 'GPT-4o — highest quality', costPerMinuteMinor: 6 },
  { id: 'gpt-4.1-mini', label: 'GPT-4.1 mini — balanced', costPerMinuteMinor: 2 },
];

export const AGENT_TOOLS: { id: string; label: string; description: string }[] = [
  { id: 'book_appointment', label: 'Book appointment', description: 'Check availability, book conflict-free appointments, and reschedule or cancel the caller’s bookings (see Booking rules).' },
  { id: 'crm_lookup', label: 'CRM lookup', description: 'Look up the contact record and recent history during the call.' },
  { id: 'transfer_to_human', label: 'Transfer to human', description: 'Hand the caller to a human when they ask or the agent is unsure.' },
  { id: 'send_webhook', label: 'Webhook action', description: 'Send structured call data to a tenant webhook endpoint.' },
  { id: 'schedule_callback', label: 'Schedule callback', description: 'Create a callback task when the caller asks to be called later.' },
];

export const TIMEZONES = [
  'UTC',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Toronto',
  'America/Mexico_City',
  'America/Sao_Paulo',
  'Europe/London',
  'Europe/Berlin',
  'Europe/Paris',
  'Europe/Madrid',
  'Africa/Lagos',
  'Africa/Johannesburg',
  'Asia/Dubai',
  'Asia/Kolkata',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Australia/Sydney',
];

export const WEEKDAYS = [
  { value: 1, short: 'Mon' },
  { value: 2, short: 'Tue' },
  { value: 3, short: 'Wed' },
  { value: 4, short: 'Thu' },
  { value: 5, short: 'Fri' },
  { value: 6, short: 'Sat' },
  { value: 0, short: 'Sun' },
];
