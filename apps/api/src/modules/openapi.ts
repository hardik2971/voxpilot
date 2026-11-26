import fs from 'node:fs';
import path from 'node:path';
import express, { type Express } from 'express';
import { z } from 'zod';
import {
  addCampaignContactsSchema,
  API_KEY_LIMITS,
  API_SCOPE_INFO,
  API_SCOPES,
  contactInputSchema,
  createAgentSchema,
  createCampaignSchema,
  publishAgentSchema,
  sendMessageSchema,
  updateAgentSchema,
  updateCampaignSchema,
  agentExportDocSchema,
  bulkContactRowSchema,
  bulkContactOptionsSchema,
  contactImportJobSchema,
  CONTACT_BATCH_MAX,
  CONTACT_IMPORT_JOB_MAX_ROWS,
  webhookEndpointSchema,
  WEBHOOK_EVENTS,
  WEBHOOK_EVENT_DESCRIPTIONS,
  type ApiScope,
} from '@voxpilot/shared';
import { API_DIR, config, ROOT_DIR } from '../config';
import { triggerCallSchema } from './calls';

// ---------------------------------------------------------------- helpers

type Schema = Record<string, unknown>;
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const json = (schema: Schema) => ({ content: { 'application/json': { schema } } });

/** Request schemas are generated from the same Zod schemas the API validates with. */
function fromZod(schema: z.ZodType): Schema {
  try {
    const out = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any', target: 'draft-2020-12' }) as Schema;
    delete out.$schema;
    return out;
  } catch {
    return { type: 'object' };
  }
}

const rateHeaders = {
  RateLimit: { description: 'IETF draft-7 combined header, e.g. `limit=100, remaining=97, reset=42`.', schema: { type: 'string' } },
  'RateLimit-Policy': { description: 'Window policy, e.g. `100;w=60`.', schema: { type: 'string' } },
};
const errorResponse = (description: string) => ({ description, ...json(ref('Error')) });
const STD_ERRORS = {
  400: errorResponse('Validation failed (`bad_request`)'),
  401: errorResponse('Missing, invalid, expired or revoked API key (`unauthorized`)'),
  403: errorResponse('Missing scope (`forbidden`), IP not in the key allowlist (`ip_not_allowed`) or endpoint not available to API keys (`api_key_not_allowed`)'),
  429: {
    description: 'Per-key rate limit exceeded (`rate_limited`). Retry after the number of seconds in `Retry-After`.',
    headers: { ...rateHeaders, 'Retry-After': { schema: { type: 'integer' } } },
    ...json(ref('Error')),
  },
};
const ok = (description: string, schema: Schema = { type: 'object' }, status = 200) => ({ [status]: { description, headers: rateHeaders, ...json(schema) } });
const idParam = (name = 'id', description?: string) => ({ name, in: 'path', required: true, description, schema: { type: 'string', format: 'uuid' } });
const q = (name: string, schema: Schema, description?: string) => ({ name, in: 'query', required: false, description, schema });
const pageParams = [q('page', { type: 'integer', minimum: 1, default: 1 }), q('pageSize', { type: 'integer', minimum: 1, maximum: 200, default: 25 })];
const idempotencyHeader = {
  name: 'Idempotency-Key',
  in: 'header',
  required: false,
  description: 'Recommended. 8–100 chars `[A-Za-z0-9_.:-]`. Retrying with the same key returns the original call (HTTP 200, header `Idempotent-Replayed: true`) instead of dialling twice.',
  schema: { type: 'string', pattern: '^[\\w.:-]{8,100}$' },
};

function op(scope: ApiScope | ApiScope[], o: { summary: string; tags: string[]; description?: string; parameters?: unknown[]; requestBody?: unknown; responses: Record<string | number, unknown>; operationId: string }) {
  const scopes = Array.isArray(scope) ? scope : [scope];
  return {
    ...o,
    description: `${o.description ? o.description + '\n\n' : ''}**Required scope:** ${scopes.map((s) => `\`${s}\``).join(' or ')}`,
    security: [{ apiKey: scopes }],
    'x-required-scopes': scopes,
    responses: { ...o.responses, ...STD_ERRORS },
  };
}

// ---------------------------------------------------------------- component schemas

const Page = (item: Schema) => ({
  type: 'object',
  required: ['items', 'total', 'page', 'pageSize', 'pageCount'],
  properties: { items: { type: 'array', items: item }, total: { type: 'integer' }, page: { type: 'integer' }, pageSize: { type: 'integer' }, pageCount: { type: 'integer' } },
});
const nullable = (type: string, extra: Schema = {}) => ({ type: [type, 'null'], ...extra });
const ts = { type: 'string', format: 'date-time' };
const uuid = { type: 'string', format: 'uuid' };

const schemas: Record<string, Schema> = {
  Error: {
    type: 'object',
    required: ['error'],
    properties: {
      error: {
        type: 'object',
        required: ['code', 'message'],
        properties: {
          code: { type: 'string', examples: ['bad_request', 'unauthorized', 'forbidden', 'ip_not_allowed', 'not_found', 'call_blocked', 'insufficient_credits', 'rate_limited'] },
          message: { type: 'string' },
          details: { description: 'Optional structured details (e.g. validation issues).' },
        },
      },
    },
  },
  Contact: {
    type: 'object',
    properties: {
      id: uuid,
      firstName: { type: 'string' },
      lastName: { type: 'string' },
      phoneE164: { type: 'string', examples: ['+14155550123'] },
      externalId: nullable('string', { description: 'Your own id for this contact (set via `/contacts/batch`; unique per workspace).' }),
      email: nullable('string'),
      company: nullable('string'),
      tags: { type: 'array', items: { type: 'string' } },
      country: nullable('string'),
      timezone: nullable('string'),
      consentStatus: { type: 'string', enum: ['granted', 'unknown', 'denied', 'revoked'] },
      leadStage: { type: 'string' },
      leadScore: nullable('integer'),
      leadTemperature: nullable('string', { enum: ['hot', 'warm', 'cold', null] }),
      createdAt: ts,
    },
  },
  ContactInput: fromZod(contactInputSchema),
  Call: {
    type: 'object',
    properties: {
      id: uuid,
      direction: { type: 'string', enum: ['inbound', 'outbound'] },
      channel: { type: 'string', enum: ['phone', 'widget', 'sip'] },
      engine: { type: 'string', enum: ['pipeline', 'openai_realtime', 'elevenlabs_convai'] },
      status: { type: 'string', enum: ['queued', 'initiated', 'ringing', 'in_progress', 'completed', 'busy', 'no_answer', 'failed', 'canceled'] },
      disposition: nullable('string'),
      provider: { type: 'string', examples: ['twilio', 'plivo', 'simulator'] },
      isTest: { type: 'boolean' },
      toNumber: nullable('string'),
      fromNumber: nullable('string'),
      durationSec: { type: 'integer' },
      creditsCharged: { type: 'integer' },
      campaignId: nullable('string'),
      campaignName: nullable('string'),
      agentId: nullable('string'),
      agentName: nullable('string'),
      contactId: nullable('string'),
      firstName: nullable('string'),
      lastName: nullable('string'),
      company: nullable('string'),
      summary: nullable('string', { description: 'AI-generated summary' }),
      sentiment: nullable('string'),
      leadScore: nullable('integer'),
      leadTemperature: nullable('string'),
      qualified: nullable('boolean'),
      hasRecording: { type: 'boolean' },
      startedAt: nullable('string', { format: 'date-time' }),
      endedAt: nullable('string', { format: 'date-time' }),
      createdAt: ts,
    },
  },
  TriggerCallInput: fromZod(triggerCallSchema),
  TriggeredCall: {
    allOf: [
      ref('Call'),
      {
        type: 'object',
        properties: {
          simulated: { type: 'boolean', description: 'True when no telephony provider is configured and the call simulator handled the call.' },
          providerCallId: nullable('string'),
          failureCode: nullable('string'),
          failureReason: nullable('string'),
          idempotentReplay: { type: 'boolean' },
          variables: { type: 'object' },
          metadata: { type: 'object' },
        },
      },
    ],
  },
  HangupResult: { type: 'object', properties: { id: uuid, status: { type: 'string' }, alreadyEnded: { type: 'boolean' } } },
  Campaign: {
    type: 'object',
    properties: { id: uuid, name: { type: 'string' }, description: { type: 'string' }, status: { type: 'string', enum: ['draft', 'scheduled', 'running', 'paused', 'completed', 'cancelled'] }, goal: { type: 'string' }, agentId: uuid, maxConcurrent: { type: 'integer' }, stats: { type: 'object' }, createdAt: ts },
  },
  CampaignInput: fromZod(createCampaignSchema),
  CampaignUpdate: fromZod(updateCampaignSchema),
  CampaignRecipients: fromZod(addCampaignContactsSchema),
  Agent: {
    type: 'object',
    properties: { id: uuid, name: { type: 'string' }, description: { type: 'string' }, language: { type: 'string' }, direction: { type: 'string' }, agentType: { type: 'string', enum: ['prompt', 'flow', 'incoming'] }, status: { type: 'string' }, publishedVersion: nullable('integer'), hasUnpublishedChanges: { type: 'boolean' }, config: { type: 'object' }, createdAt: ts },
  },
  AgentInput: fromZod(createAgentSchema),
  AgentUpdate: fromZod(updateAgentSchema),
  AgentPublish: fromZod(publishAgentSchema),
  CreditBalance: { type: 'object', properties: { balance: { type: 'integer' }, reserved: { type: 'integer' }, available: { type: 'integer' } } },
  LedgerEntry: { type: 'object', properties: { id: uuid, type: { type: 'string', examples: ['grant', 'purchase', 'reserve', 'release', 'consume', 'refund', 'expire', 'adjust'] }, amount: { type: 'integer' }, balanceAfter: { type: 'integer' }, description: { type: 'string' }, callId: nullable('string'), createdAt: ts } },
  WebhookFilters: {
    type: 'object',
    description: 'Optional narrowing. Empty/omitted lists match everything; when set, only events whose data references one of the ids are delivered.',
    properties: { formIds: { type: 'array', items: { type: 'string' }, maxItems: 100 }, nodeIds: { type: 'array', items: { type: 'string' }, maxItems: 100 }, agentIds: { type: 'array', items: { type: 'string' }, maxItems: 100 } },
    additionalProperties: false,
  },
  WebhookEndpoint: {
    type: 'object',
    properties: { id: uuid, url: { type: 'string', format: 'uri' }, description: { type: 'string' }, enabledEvents: { type: 'array', items: { type: 'string', enum: [...WEBHOOK_EVENTS] } }, filters: ref('WebhookFilters'), isActive: { type: 'boolean' }, failureCount: { type: 'integer' }, lastDeliveryAt: nullable('string', { format: 'date-time' }), createdAt: ts },
  },
  WebhookEndpointInput: { allOf: [fromZod(webhookEndpointSchema), { type: 'object', properties: { filters: ref('WebhookFilters') } }] },
  WebhookDelivery: {
    type: 'object',
    properties: { id: uuid, endpointId: uuid, url: { type: 'string' }, eventId: uuid, eventType: { type: 'string' }, status: { type: 'string', enum: ['pending', 'retrying', 'succeeded', 'failed'] }, attemptCount: { type: 'integer' }, responseStatus: nullable('integer'), error: nullable('string'), createdAt: ts },
  },
  WebhookEnvelope: {
    type: 'object',
    description: 'Body POSTed to your endpoint. Verify `VoxPilot-Signature` before trusting it.',
    properties: { id: uuid, type: { type: 'string', enum: [...WEBHOOK_EVENTS] }, version: { type: 'string' }, createdAt: ts, tenantId: uuid, data: { type: 'object' } },
  },
  Form: { type: 'object', properties: { id: uuid, name: { type: 'string' }, status: { type: 'string' }, fields: { type: 'array', items: { type: 'object' } }, submissionCount: { type: 'integer' }, createdAt: ts } },
  FormSubmission: { type: 'object', properties: { id: uuid, formId: uuid, contactId: nullable('string'), callId: nullable('string'), source: { type: 'string' }, data: { type: 'object' }, createdAt: ts } },
  MessageInput: fromZod(sendMessageSchema),
  // ---- Developer API: agent export/import, bulk contacts
  AgentExport: { ...fromZod(agentExportDocSchema), description: 'Portable, versioned agent document (`format: voxpilot.agent`, `version: 2`). Workspace ids are stripped; knowledge sources, forms and SIP trunks are listed by name in `references` and re-linked by name on import. Secret API-call header values are never exported.' },
  AgentImportResult: {
    type: 'object',
    properties: {
      dryRun: { type: 'boolean' },
      valid: { type: 'boolean', description: 'Dry run only: false when the import would be rejected (see `problems`).' },
      problems: { type: 'array', items: { type: 'string' } },
      mode: { type: 'string', enum: ['create', 'update'] },
      action: { type: 'string', enum: ['create', 'update'] },
      changes: { type: 'array', description: 'Dry run only: fields that would change (`from`/`to` for scalar values).', items: { type: 'object', properties: { field: { type: 'string' }, from: {}, to: {} } } },
      references: {
        type: 'object',
        properties: {
          resolved: { type: 'array', items: { type: 'object', properties: { kind: { type: 'string', enum: ['knowledgeSource', 'form', 'sipTrunk'] }, name: { type: 'string' }, id: uuid, at: { type: 'string' } } } },
          unresolved: { type: 'array', items: { type: 'object', properties: { kind: { type: 'string' }, name: { type: 'string' }, at: { type: 'string' } } } },
        },
      },
      flowValidation: nullable('object'),
    },
  },
  BulkContactRow: fromZod(bulkContactRowSchema),
  BulkContactBatch: {
    allOf: [fromZod(bulkContactOptionsSchema), { type: 'object', required: ['contacts'], properties: { contacts: { type: 'array', minItems: 1, maxItems: CONTACT_BATCH_MAX, items: ref('BulkContactRow') } } }],
  },
  BulkContactRowResult: {
    type: 'object',
    properties: {
      index: { type: 'integer', description: 'Zero-based position of the row in the request.' },
      status: { type: 'string', enum: ['created', 'updated', 'unchanged', 'skipped', 'error'] },
      id: uuid,
      matchedBy: { type: 'string', enum: ['externalId', 'phone', 'email'] },
      phone: { type: 'string', description: 'Normalized E.164 number' },
      suppressed: { type: 'boolean', description: 'The number is on the do-not-call list (kept, never dialled).' },
      errors: { type: 'array', items: { type: 'object', properties: { field: { type: 'string' }, code: { type: 'string', examples: ['invalid', 'invalid_phone', 'required', 'duplicate_in_batch', 'conflict', 'plan_limit'] }, message: { type: 'string' } } } },
    },
  },
  BulkContactTotals: { type: 'object', properties: Object.fromEntries(['received', 'created', 'updated', 'unchanged', 'skipped', 'failed', 'suppressed', 'doNotCallAdded'].map((k) => [k, { type: 'integer' }])) },
  BulkContactResult: { type: 'object', properties: { dryRun: { type: 'boolean' }, totals: ref('BulkContactTotals'), results: { type: 'array', items: ref('BulkContactRowResult') } } },
  ContactImportJobInput: { ...fromZod(contactImportJobSchema), description: `Send \`format: "json"\` with \`contacts\` (BulkContactRow objects) or \`format: "csv"\` with \`csv\` text. Up to ${CONTACT_IMPORT_JOB_MAX_ROWS.toLocaleString('en-US')} rows per job.` },
  ContactImportJob: {
    type: 'object',
    properties: {
      id: uuid,
      status: { type: 'string', enum: ['queued', 'processing', 'completed', 'failed'] },
      fileName: { type: 'string' },
      totalRows: { type: 'integer' },
      processedRows: { type: 'integer' },
      progressPercent: { type: 'integer' },
      totals: ref('BulkContactTotals'),
      errorCount: { type: 'integer' },
      errors: { type: 'array', description: 'Status endpoint only: first 1,000 row errors (1-based `row`).', items: { type: 'object', properties: { row: { type: 'integer' }, reason: { type: 'string' } } } },
      error: nullable('string'),
      statusUrl: { type: 'string' },
      createdAt: ts,
      startedAt: nullable('string', { format: 'date-time' }),
      completedAt: nullable('string', { format: 'date-time' }),
    },
  },
  Message: {
    type: 'object',
    properties: { id: uuid, direction: { type: 'string', enum: ['inbound', 'outbound'] }, channel: { type: 'string', enum: ['whatsapp'] }, contactId: nullable('string'), to: { type: 'string' }, body: nullable('string'), templateId: nullable('string'), status: { type: 'string' }, provider: { type: 'string' }, simulated: { type: 'boolean' }, error: nullable('string'), createdAt: ts },
  },
};

// ---------------------------------------------------------------- document

const DESCRIPTION = `Programmatic access to VoxPilot calls, campaigns, agents, contacts, analytics, credits, webhooks, forms and WhatsApp messages.

## Authentication
Create a workspace API key in **Integrations → API keys** and send it as a bearer token:
\`Authorization: Bearer vp_live_…\`. Keys are scoped — each operation lists the scope it needs. Keys can be restricted to an **IP allowlist** (exact IPv4/IPv6 addresses or CIDR ranges); requests from other addresses get \`403 ip_not_allowed\`. Dashboard-only areas (team members, billing checkout, API-key management, workflows, provider connections, admin) never accept API keys (\`403 api_key_not_allowed\`).

## Rate limits
Each key allows **${API_KEY_LIMITS.rateLimitDefault} requests per minute** by default (configurable per key, ${API_KEY_LIMITS.rateLimitMin}–${API_KEY_LIMITS.rateLimitMax}). Every response carries IETF draft-7 \`RateLimit\` and \`RateLimit-Policy\` headers; over the limit you get \`429 rate_limited\` with \`Retry-After\`.

## Idempotency
\`POST /calls\` honours the \`Idempotency-Key\` header: retries with the same key never place a second call. Webhook delivery replays accept it as well. \`POST /agents/import\`, \`POST /contacts/batch\` and \`POST /contacts/import-jobs\` store their response for 24 hours per key: a retry with the same key and body replays it (\`Idempotent-Replayed: true\`); the same key with a different body returns \`422 idempotency_key_reused\`.

## Bulk operations
A bulk request counts **once** against the per-key rate limit. \`POST /contacts/batch\` upserts up to ${CONTACT_BATCH_MAX.toLocaleString('en-US')} contacts synchronously with per-row results; \`POST /contacts/import-jobs\` queues up to ${CONTACT_IMPORT_JOB_MAX_ROWS.toLocaleString('en-US')} rows (JSON or CSV) as a background job — poll \`GET /contacts/import-jobs/{id}\`.

## Compliance
Calls placed through the API pass the same gates as campaigns: workspace compliance settings (terms, DNC review, AI disclosure, allowed countries), contact consent, do-not-call list and local calling hours. A blocked call returns \`422 call_blocked\` with the reason; insufficient credits return \`402 insufficient_credits\`.

## Webhooks
Outbound events are POSTed as JSON (\`WebhookEnvelope\`) with headers \`VoxPilot-Event-Id\`, \`VoxPilot-Event-Type\`, \`VoxPilot-Delivery-Id\` and \`VoxPilot-Signature: t=<unix>,v1=<hex>\`, where \`v1 = HMAC-SHA256(endpoint secret, "<t>.<raw body>")\`. Compare in constant time and reject timestamps older than 5 minutes. Failed deliveries are retried with exponential backoff.

Events: ${WEBHOOK_EVENTS.map((e) => `\`${e}\``).join(', ')}.`;

const scopeTable = Object.fromEntries(API_SCOPES.map((s) => [s, `${API_SCOPE_INFO[s].resource} (${API_SCOPE_INFO[s].access}): ${API_SCOPE_INFO[s].description}`]));

/** OpenAPI 3.1 document for the public, API-key-authenticated surface. */
export function openApiDocument() {
  const apiBase = `${config.API_URL.replace(/\/$/, '')}/api/v1`;
  return {
    openapi: '3.1.0',
    info: { title: 'VoxPilot Public API', version: '1.1.0', description: DESCRIPTION, contact: { name: 'VoxPilot support' } },
    servers: [
      { url: '/api/v1', description: 'This server' },
      ...(apiBase.startsWith('http') && apiBase !== '/api/v1' ? [{ url: apiBase, description: 'Configured API URL' }] : []),
    ],
    security: [{ apiKey: [] }],
    tags: [
      { name: 'Calls', description: 'Trigger, hang up and inspect calls' },
      { name: 'Campaigns' },
      { name: 'Agents' },
      { name: 'Contacts' },
      { name: 'Analytics' },
      { name: 'Credits' },
      { name: 'Webhooks' },
      { name: 'Forms' },
      { name: 'Messages', description: 'WhatsApp messaging' },
    ],
    components: {
      securitySchemes: {
        apiKey: { type: 'http', scheme: 'bearer', bearerFormat: 'vp_live_…', description: `Workspace API key. Scopes:\n\n${API_SCOPES.map((s) => `- \`${s}\` — ${scopeTable[s]}`).join('\n')}` },
      },
      schemas,
    },
    webhooks: Object.fromEntries(
      WEBHOOK_EVENTS.map((e) => [
        e,
        {
          post: {
            summary: e,
            description: `${WEBHOOK_EVENT_DESCRIPTIONS[e]}\n\nSigned with \`VoxPilot-Signature\` (see the API description).`,
            parameters: [
              { name: 'VoxPilot-Signature', in: 'header', required: true, schema: { type: 'string', examples: ['t=1732435200,v1=5f2b…'] } },
              { name: 'VoxPilot-Event-Id', in: 'header', required: true, schema: uuid },
              { name: 'VoxPilot-Event-Type', in: 'header', required: true, schema: { type: 'string' } },
              { name: 'VoxPilot-Delivery-Id', in: 'header', required: true, schema: uuid },
            ],
            requestBody: json(ref('WebhookEnvelope')),
            responses: { 200: { description: 'Return any 2xx within 10 seconds to acknowledge.' } },
          },
        },
      ]),
    ),
    paths: {
      // ---- Calls
      '/calls': {
        get: op('calls:read', {
          operationId: 'listCalls',
          summary: 'List calls',
          tags: ['Calls'],
          parameters: [
            ...pageParams,
            q('status', { type: 'string' }, 'Comma-separated statuses'),
            q('channel', { type: 'string', examples: ['phone', 'widget,sip'] }, 'Comma-separated channels: phone, widget, sip'),
            q('keyword', { type: 'string', maxLength: 200 }, 'Matches transcript text, live conversation and AI summary'),
            q('q', { type: 'string' }, 'Search contact name, number, summary or transcript'),
            q('direction', { type: 'string', enum: ['inbound', 'outbound'] }),
            q('disposition', { type: 'string' }),
            q('campaignId', uuid),
            q('agentId', uuid),
            q('contactId', uuid),
            q('engine', { type: 'string' }),
            q('sentiment', { type: 'string' }),
            q('temperature', { type: 'string', enum: ['hot', 'warm', 'cold'] }),
            q('hasRecording', { type: 'boolean' }),
            q('hasTranscript', { type: 'boolean' }),
            q('from', ts),
            q('to', ts),
          ],
          responses: ok('Calls page', Page(ref('Call'))),
        }),
        post: op('calls:write', {
          operationId: 'triggerCall',
          summary: 'Trigger a single outbound call',
          tags: ['Calls'],
          description: 'Places one outbound call with a published agent to `phone` (E.164 or national format) or an existing `contactId`. A phone number that is not yet a contact creates one (tagged `api`); `variables.first_name`, `last_name` and `contact_company` populate it, and `consent` records consent evidence for it. Credits are reserved before dialling and settled when the call ends.',
          parameters: [idempotencyHeader],
          requestBody: { required: true, ...json(ref('TriggerCallInput')) },
          responses: {
            ...ok('Call queued with the telephony provider', ref('TriggeredCall'), 201),
            ...ok('Idempotent replay — the call created by the first request with this Idempotency-Key', ref('TriggeredCall')),
            402: errorResponse('Not enough credits (`insufficient_credits`)'),
            404: errorResponse('Agent or contact not found'),
            422: errorResponse('Blocked by a compliance gate (`call_blocked`): consent, do-not-call, calling hours, allowed countries, disclosures or an unpublished agent'),
            503: errorResponse('No telephony provider configured (`telephony_unavailable`)'),
          },
        }),
      },
      '/calls/active': { get: op('calls:read', { operationId: 'listActiveCalls', summary: 'Live (non-terminal) calls', tags: ['Calls'], responses: ok('Active calls', { type: 'object', properties: { items: { type: 'array', items: ref('Call') } } }) }) },
      '/calls/{id}': { get: op('calls:read', { operationId: 'getCall', summary: 'Get call detail with insights and status events', tags: ['Calls'], parameters: [idParam()], responses: { ...ok('Call', ref('Call')), 404: errorResponse('Not found') } }) },
      '/calls/{id}/transcript': { get: op('calls:read', { operationId: 'getTranscript', summary: 'Transcript with speaker labels and knowledge sources', tags: ['Calls'], parameters: [idParam()], responses: ok('Transcript') }) },
      '/calls/{id}/hangup': {
        post: op('calls:write', {
          operationId: 'hangupCall',
          summary: 'Hang up a live call',
          tags: ['Calls'],
          description: 'Idempotent: hanging up a call that already ended returns `alreadyEnded: true` with its final status. Real calls are ended at the provider and finalized by its status callback; simulated calls end immediately.',
          parameters: [idParam()],
          responses: { ...ok('Hang-up requested', ref('HangupResult')), 404: errorResponse('Not found'), 502: errorResponse('Provider error') },
        }),
      },
      // ---- Campaigns
      '/campaigns': {
        get: op('campaigns:read', { operationId: 'listCampaigns', summary: 'List campaigns', tags: ['Campaigns'], parameters: [...pageParams, q('q', { type: 'string' }), q('status', { type: 'string' })], responses: ok('Campaigns page', Page(ref('Campaign'))) }),
        post: op('campaigns:write', { operationId: 'createCampaign', summary: 'Create campaign', tags: ['Campaigns'], requestBody: { required: true, ...json(ref('CampaignInput')) }, responses: ok('Created', ref('Campaign'), 201) }),
      },
      '/campaigns/{id}': {
        get: op('campaigns:read', { operationId: 'getCampaign', summary: 'Get campaign with stats', tags: ['Campaigns'], parameters: [idParam()], responses: ok('Campaign', ref('Campaign')) }),
        patch: op('campaigns:write', { operationId: 'updateCampaign', summary: 'Update a draft/paused campaign', tags: ['Campaigns'], parameters: [idParam()], requestBody: json(ref('CampaignUpdate')), responses: ok('Updated', ref('Campaign')) }),
        delete: op('campaigns:write', { operationId: 'deleteCampaign', summary: 'Delete a campaign that never ran', tags: ['Campaigns'], parameters: [idParam()], responses: ok('Deleted') }),
      },
      '/campaigns/{id}/contacts': {
        get: op('campaigns:read', { operationId: 'listCampaignRecipients', summary: 'List recipients and their status', tags: ['Campaigns'], parameters: [idParam(), ...pageParams], responses: ok('Recipients page', Page({ type: 'object' })) }),
        post: op('campaigns:write', { operationId: 'addCampaignRecipients', summary: 'Add recipients', tags: ['Campaigns'], parameters: [idParam()], requestBody: json(ref('CampaignRecipients')), responses: ok('Added') }),
      },
      '/campaigns/{id}/validate': { post: op('campaigns:read', { operationId: 'validateCampaign', summary: 'Validate compliance, eligibility & credits', tags: ['Campaigns'], parameters: [idParam()], responses: ok('Validation report') }) },
      '/campaigns/{id}/start': { post: op('campaigns:write', { operationId: 'startCampaign', summary: 'Launch (or schedule) a campaign', tags: ['Campaigns'], parameters: [idParam()], requestBody: json({ type: 'object', properties: { startAt: { type: 'string', format: 'date-time' } } }), responses: { ...ok('Started'), 422: errorResponse('Validation failed') } }) },
      '/campaigns/{id}/pause': { post: op('campaigns:write', { operationId: 'pauseCampaign', summary: 'Pause campaign (stops new calls)', tags: ['Campaigns'], parameters: [idParam()], responses: ok('Paused') }) },
      '/campaigns/{id}/resume': { post: op('campaigns:write', { operationId: 'resumeCampaign', summary: 'Resume campaign', tags: ['Campaigns'], parameters: [idParam()], responses: ok('Resumed') }) },
      '/campaigns/{id}/cancel': { post: op('campaigns:write', { operationId: 'cancelCampaign', summary: 'Cancel campaign', tags: ['Campaigns'], parameters: [idParam()], responses: ok('Cancelled') }) },
      '/campaigns/{id}/duplicate': { post: op('campaigns:write', { operationId: 'duplicateCampaign', summary: 'Duplicate campaign', tags: ['Campaigns'], parameters: [idParam()], responses: ok('Duplicated', ref('Campaign'), 201) }) },
      '/campaigns/{id}/analytics': { get: op('campaigns:read', { operationId: 'campaignAnalytics', summary: 'Campaign analytics', tags: ['Campaigns'], parameters: [idParam()], responses: ok('Analytics') }) },
      '/campaigns/{id}/live': { get: op('campaigns:read', { operationId: 'campaignLive', summary: 'Live campaign monitor', tags: ['Campaigns'], parameters: [idParam()], responses: ok('Live status') }) },
      // ---- Agents
      '/agents': {
        get: op('agents:read', { operationId: 'listAgents', summary: 'List agents', tags: ['Agents'], responses: ok('Agents', { type: 'object', properties: { items: { type: 'array', items: ref('Agent') } } }) }),
        post: op('agents:write', { operationId: 'createAgent', summary: 'Create agent', tags: ['Agents'], requestBody: { required: true, ...json(ref('AgentInput')) }, responses: ok('Created', ref('Agent'), 201) }),
      },
      '/agents/{id}': {
        get: op('agents:read', { operationId: 'getAgent', summary: 'Get agent', tags: ['Agents'], parameters: [idParam()], responses: ok('Agent', ref('Agent')) }),
        patch: op('agents:write', { operationId: 'updateAgent', summary: 'Update agent draft', tags: ['Agents'], parameters: [idParam()], requestBody: json(ref('AgentUpdate')), responses: ok('Updated', ref('Agent')) }),
        delete: op('agents:write', { operationId: 'deleteAgent', summary: 'Delete (archive) agent', tags: ['Agents'], parameters: [idParam()], responses: ok('Deleted') }),
      },
      '/agents/{id}/versions': { get: op('agents:read', { operationId: 'listAgentVersions', summary: 'Published versions', tags: ['Agents'], parameters: [idParam()], responses: ok('Versions') }) },
      '/agents/{id}/publish': { post: op('agents:write', { operationId: 'publishAgent', summary: 'Publish the current draft as a new version', tags: ['Agents'], parameters: [idParam()], requestBody: json(ref('AgentPublish')), responses: ok('Published', ref('Agent')) }) },
      '/agents/{id}/duplicate': { post: op('agents:write', { operationId: 'duplicateAgent', summary: 'Duplicate agent', tags: ['Agents'], parameters: [idParam()], responses: ok('Duplicated', ref('Agent'), 201) }) },
      '/agents/{id}/export': {
        get: op('agents:read', {
          operationId: 'exportAgent',
          summary: 'Export agent as a portable JSON document',
          tags: ['Agents'],
          description: 'Returns the current draft (flow, prompts, voice and behaviour settings) as a versioned `voxpilot.agent` document. Knowledge sources, forms and SIP trunks are referenced **by name**; secret header values are blanked.',
          parameters: [idParam()],
          responses: { ...ok('Agent document', ref('AgentExport')), 404: errorResponse('Not found') },
        }),
      },
      '/agents/import': {
        post: op('agents:write', {
          operationId: 'importAgent',
          summary: 'Import an agent document (create or update, with dry run)',
          tags: ['Agents'],
          description:
            'Imports a `voxpilot.agent` document (v1 or v2). `mode=create` (default) adds a new draft agent; `mode=update` overwrites the draft of `targetAgentId` (publish separately) and keeps its workspace-only settings (telephony route, ElevenLabs agent id, stored secret header values). References are re-linked by name; anything not found is reported in `references.unresolved`. `dryRun=true` validates and returns the field-level changes without writing. Options can be sent as query parameters or top-level body fields.',
          parameters: [
            q('mode', { type: 'string', enum: ['create', 'update'], default: 'create' }),
            q('targetAgentId', uuid, 'Required for mode=update'),
            q('dryRun', { type: 'boolean', default: false }),
            { ...idempotencyHeader, description: 'Recommended. Retries with the same key and body replay the first result instead of creating a second agent.' },
          ],
          requestBody: { required: true, ...json(ref('AgentExport')) },
          responses: {
            ...ok('Dry run report, or the updated agent (mode=update) with an `import` summary', ref('AgentImportResult')),
            ...ok('Created agent with an `import` summary', ref('Agent'), 201),
            404: errorResponse('targetAgentId not found in this workspace'),
            422: errorResponse('Idempotency-Key reused with a different body (`idempotency_key_reused`)'),
          },
        }),
      },
      // ---- Contacts
      '/contacts': {
        get: op('contacts:read', { operationId: 'listContacts', summary: 'List contacts', tags: ['Contacts'], parameters: [...pageParams, q('q', { type: 'string' }), q('tag', { type: 'string' }), q('stage', { type: 'string' })], responses: ok('Contacts page', Page(ref('Contact'))) }),
        post: op('contacts:write', { operationId: 'createContact', summary: 'Create contact', tags: ['Contacts'], description: 'Phone numbers are normalized to E.164; consent defaults to `unknown`.', requestBody: { required: true, ...json(ref('ContactInput')) }, responses: { ...ok('Created', ref('Contact'), 201), 409: errorResponse('Duplicate phone') } }),
      },
      '/contacts/{id}': {
        get: op('contacts:read', { operationId: 'getContact', summary: 'Get contact with call history', tags: ['Contacts'], parameters: [idParam()], responses: ok('Contact', ref('Contact')) }),
        patch: op('contacts:write', { operationId: 'updateContact', summary: 'Update contact', tags: ['Contacts'], parameters: [idParam()], requestBody: json(ref('ContactInput')), responses: ok('Updated', ref('Contact')) }),
      },
      '/contacts/tags': { get: op('contacts:read', { operationId: 'listTags', summary: 'List contact tags', tags: ['Contacts'], responses: ok('Tags') }) },
      '/suppression': {
        get: op('contacts:read', { operationId: 'listSuppression', summary: 'List do-not-call entries', tags: ['Contacts'], parameters: pageParams, responses: ok('Entries') }),
        post: op('contacts:write', { operationId: 'addSuppression', summary: 'Add number to the do-not-call list', tags: ['Contacts'], requestBody: json({ type: 'object', required: ['phone'], properties: { phone: { type: 'string' }, reason: { type: 'string' } } }), responses: ok('Added', { type: 'object' }, 201) }),
      },
      '/leads/pipeline': { get: op('contacts:read', { operationId: 'leadPipeline', summary: 'Lead pipeline by stage', tags: ['Contacts'], responses: ok('Pipeline') }) },
      '/contacts/batch': {
        post: op('contacts:write', {
          operationId: 'upsertContactsBatch',
          summary: `Bulk upsert up to ${CONTACT_BATCH_MAX} contacts`,
          tags: ['Contacts'],
          description:
            'Creates or updates contacts in one request (counts once against the rate limit). Rows match existing contacts by `matchBy` order (default `externalId`, then `phone`, then `email`); phones are normalized to E.164 using the row `country`, `defaultCountry` or the workspace country. Each row is validated on its own — the response lists a result per row (`created`, `updated`, `unchanged`, `skipped`, `error` with field errors). Numbers on the do-not-call list are kept but flagged `suppressed`; `doNotCall: true` adds the number to the list and revokes consent. New contacts count against the plan contact limit (rows over the limit fail with `plan_limit`). `dryRun: true` returns the results without writing.',
          parameters: [idempotencyHeader],
          requestBody: { required: true, ...json(ref('BulkContactBatch')) },
          responses: { ...ok('Per-row results', ref('BulkContactResult')), 422: errorResponse('Idempotency-Key reused with a different body') },
        }),
      },
      '/contacts/import-jobs': {
        post: op('contacts:write', {
          operationId: 'createContactImportJob',
          summary: 'Start an async contact import (CSV or JSON)',
          tags: ['Contacts'],
          description: 'Queues a background import with the same upsert rules as `/contacts/batch`. CSV headers such as `phone`, `first_name`, `last_name`, `email`, `company`, `external_id`, `tags`, `consent`, `do_not_call` are detected automatically, or pass `mapping` (field → column header; `custom:<key>` for custom fields).',
          parameters: [idempotencyHeader],
          requestBody: { required: true, ...json(ref('ContactImportJobInput')) },
          responses: ok('Job queued', ref('ContactImportJob'), 202),
        }),
        get: op('contacts:read', { operationId: 'listContactImportJobs', summary: 'List API import jobs (latest 50)', tags: ['Contacts'], responses: ok('Jobs', { type: 'object', properties: { items: { type: 'array', items: ref('ContactImportJob') } } }) }),
      },
      '/contacts/import-jobs/{id}': {
        get: op('contacts:read', { operationId: 'getContactImportJob', summary: 'Import job status, totals and row errors', tags: ['Contacts'], parameters: [idParam()], responses: { ...ok('Job', ref('ContactImportJob')), 404: errorResponse('Not found') } }),
      },
      // ---- Analytics
      '/analytics/overview': { get: op('analytics:read', { operationId: 'analyticsOverview', summary: 'Analytics overview with metric definitions', tags: ['Analytics'], parameters: [q('days', { type: 'integer', minimum: 1, maximum: 365 }), q('campaignId', uuid), q('agentId', uuid)], responses: ok('Overview') }) },
      // ---- Credits
      '/billing/summary': {
        get: op('credits:read', {
          operationId: 'creditSummary',
          summary: 'Credit balance, plan usage and this month’s consumption',
          tags: ['Credits'],
          responses: ok('Summary', { type: 'object', properties: { credits: ref('CreditBalance'), consumedThisMonth: { type: 'integer' }, lowCreditThreshold: { type: 'integer' }, plan: { type: 'object' }, usage: { type: 'object' }, pricing: { type: 'object' } } }),
        }),
      },
      '/billing/ledger': { get: op('credits:read', { operationId: 'creditLedger', summary: 'Credit ledger (append-only)', tags: ['Credits'], parameters: [...pageParams, q('type', { type: 'string' })], responses: ok('Ledger page', Page(ref('LedgerEntry'))) }) },
      // ---- Webhooks
      '/webhook-endpoints': {
        get: op('webhooks:read', { operationId: 'listWebhookEndpoints', summary: 'List webhook endpoints', tags: ['Webhooks'], responses: ok('Endpoints', { type: 'object', properties: { items: { type: 'array', items: ref('WebhookEndpoint') } } }) }),
        post: op('webhooks:write', {
          operationId: 'createWebhookEndpoint',
          summary: 'Create webhook endpoint',
          tags: ['Webhooks'],
          description: 'The signing secret is returned **once** in `secret`. URLs must be public http(s) addresses.',
          requestBody: { required: true, ...json(ref('WebhookEndpointInput')) },
          responses: ok('Created', { allOf: [ref('WebhookEndpoint'), { type: 'object', properties: { secret: { type: 'string', examples: ['whsec_…'] } } }] }, 201),
        }),
      },
      '/webhook-endpoints/{id}': {
        patch: op('webhooks:write', { operationId: 'updateWebhookEndpoint', summary: 'Update webhook endpoint (events, filters, URL, active)', tags: ['Webhooks'], parameters: [idParam()], requestBody: json(ref('WebhookEndpointInput')), responses: ok('Updated', ref('WebhookEndpoint')) }),
        delete: op('webhooks:write', { operationId: 'deleteWebhookEndpoint', summary: 'Delete webhook endpoint', tags: ['Webhooks'], parameters: [idParam()], responses: ok('Deleted') }),
      },
      '/webhook-endpoints/{id}/rotate-secret': { post: op('webhooks:write', { operationId: 'rotateWebhookSecret', summary: 'Rotate signing secret', tags: ['Webhooks'], parameters: [idParam()], responses: ok('New secret (shown once)', { type: 'object', properties: { secret: { type: 'string' } } }) }) },
      '/webhook-endpoints/{id}/test': { post: op('webhooks:write', { operationId: 'testWebhookEndpoint', summary: 'Send a `webhook.test` event', tags: ['Webhooks'], parameters: [idParam()], responses: ok('Queued') }) },
      '/webhook-deliveries': { get: op('webhooks:read', { operationId: 'listWebhookDeliveries', summary: 'Delivery log', tags: ['Webhooks'], parameters: [...pageParams, q('endpointId', uuid), q('status', { type: 'string', enum: ['pending', 'retrying', 'succeeded', 'failed'] })], responses: ok('Deliveries page', Page(ref('WebhookDelivery'))) }) },
      '/webhook-deliveries/{deliveryId}/replay': {
        post: op('webhooks:write', { operationId: 'replayWebhookDelivery', summary: 'Replay a delivery', tags: ['Webhooks'], parameters: [idParam('deliveryId'), { ...idempotencyHeader, description: 'Repeated replay requests with the same key are de-duplicated.' }], responses: ok('Replay queued', { type: 'object', properties: { deliveryId: nullable('string'), duplicate: { type: 'boolean' } } }) }),
      },
      // ---- Forms
      '/forms': { get: op('forms:read', { operationId: 'listForms', summary: 'List forms', tags: ['Forms'], responses: ok('Forms', { type: 'object', properties: { items: { type: 'array', items: ref('Form') } } }) }) },
      '/forms/{id}': { get: op('forms:read', { operationId: 'getForm', summary: 'Get form', tags: ['Forms'], parameters: [idParam()], responses: ok('Form', ref('Form')) }) },
      '/forms/{id}/submissions': { get: op('forms:read', { operationId: 'listFormSubmissions', summary: 'List form submissions', tags: ['Forms'], parameters: [idParam(), ...pageParams], responses: ok('Submissions page', Page(ref('FormSubmission'))) }) },
      '/form-submissions/{id}': { get: op('forms:read', { operationId: 'getFormSubmission', summary: 'Get a form submission', tags: ['Forms'], parameters: [idParam()], responses: ok('Submission', ref('FormSubmission')) }) },
      // ---- Messages
      '/messages': {
        post: op('messages:write', {
          operationId: 'sendMessage',
          summary: 'Send a WhatsApp message',
          tags: ['Messages'],
          description: 'Send an approved template (`templateId` + `templateVars`) or, inside the 24-hour customer-service window, free text (`body`) to a contact or an E.164 number. Opted-out contacts are blocked.',
          requestBody: { required: true, ...json(ref('MessageInput')) },
          responses: ok('Accepted for delivery', ref('Message'), 202),
        }),
        get: op('messages:write', { operationId: 'listMessages', summary: 'List messages', tags: ['Messages'], parameters: [...pageParams, q('contactId', uuid), q('status', { type: 'string' })], responses: ok('Messages page', Page(ref('Message'))) }),
      },
      '/messages/{id}': { get: op('messages:write', { operationId: 'getMessage', summary: 'Get message status', tags: ['Messages'], parameters: [idParam()], responses: ok('Message', ref('Message')) }) },
    },
  };
}

// ---------------------------------------------------------------- Swagger UI playground (/api/docs)

function swaggerUiDir(): string | null {
  for (const base of [path.join(ROOT_DIR, 'node_modules'), path.join(API_DIR, 'node_modules')]) {
    const dir = path.join(base, 'swagger-ui-dist');
    if (fs.existsSync(path.join(dir, 'swagger-ui-bundle.js'))) return dir;
  }
  return null;
}

const DOCS_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>VoxPilot API playground</title>
<link rel="stylesheet" href="/api/docs/assets/swagger-ui.css">
<link rel="icon" type="image/png" href="/api/docs/assets/favicon-32x32.png">
<style>body{margin:0;background:#fafafa}.topbar{display:none}.vp-bar{display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center;padding:12px 20px;background:linear-gradient(135deg,#6D28D9,#A855F7);color:#fff;font-family:Inter,Segoe UI,Arial,sans-serif}.vp-bar b{font-size:16px}.vp-bar span{font-size:13px;opacity:.9}</style>
</head>
<body>
<div class="vp-bar"><b>VoxPilot API playground</b><span>Click “Authorize” and paste an API key (vp_live_…). Requests run against your live workspace.</span></div>
<div id="swagger-ui"></div>
<script src="/api/docs/assets/swagger-ui-bundle.js"></script>
<script src="/api/docs/assets/swagger-ui-standalone-preset.js"></script>
<script src="/api/docs/init.js"></script>
</body>
</html>`;

const INIT_JS = `window.addEventListener('load', function () {
  window.ui = SwaggerUIBundle({
    url: '/api/v1/openapi.json',
    dom_id: '#swagger-ui',
    deepLinking: true,
    tryItOutEnabled: true,
    persistAuthorization: true,
    displayRequestDuration: true,
    filter: true,
    validatorUrl: null,
    presets: [SwaggerUIBundle.presets.apis, SwaggerUIStandalonePreset],
    plugins: [SwaggerUIBundle.plugins.DownloadUrl],
    layout: 'StandaloneLayout'
  });
});
`;

/** Serves the Swagger UI playground at /api/docs (static swagger-ui-dist + external initializer; no inline scripts). */
export function mountApiDocs(app: Express) {
  const dir = swaggerUiDir();
  let apiOrigin = '';
  try {
    apiOrigin = new URL(config.API_URL).origin;
  } catch {
    /* relative */
  }
  const csp = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self' data:",
    `connect-src 'self'${apiOrigin ? ' ' + apiOrigin : ''}`,
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
    "form-action 'self'",
  ].join('; ');
  const router = express.Router();
  router.use((_req, res, next) => {
    res.setHeader('content-security-policy', csp);
    res.setHeader('x-content-type-options', 'nosniff');
    next();
  });
  router.get(['/', '/index.html'], (req, res) => {
    if (req.path === '/' && !req.originalUrl.split('?')[0]!.endsWith('/')) return res.redirect(301, '/api/docs/');
    if (!dir) return res.status(503).type('text/plain').send('API playground unavailable: swagger-ui-dist is not installed.');
    res.setHeader('cache-control', 'no-cache');
    res.type('html').send(DOCS_HTML);
  });
  router.get('/init.js', (_req, res) => {
    res.setHeader('cache-control', 'no-cache');
    res.type('application/javascript').send(INIT_JS);
  });
  if (dir) router.use('/assets', express.static(dir, { index: false, maxAge: '1d', fallthrough: false }));
  app.use('/api/docs', router);
}
