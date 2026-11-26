/** Outbound webhook + workflow trigger event names. Payload version is bumped on breaking changes. */
export const WEBHOOK_EVENTS = [
  'campaign.created',
  'campaign.started',
  'campaign.paused',
  'campaign.completed',
  'call.initiated',
  'call.ringing',
  'call.answered',
  'call.completed',
  'call.failed',
  'lead.qualified',
  'appointment.booked',
  'contact.updated',
  'knowledge_source.ready',
  'usage.threshold_reached',
  'subscription.updated',
  'appointment.updated',
  'appointment.cancelled',
  'form.submitted',
  'message.received',
  'message.failed',
  'widget.conversation.completed',
  'flow.completed',
  'kyc.updated',
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

export const WEBHOOK_PAYLOAD_VERSION = '2026-11-01';

export const WEBHOOK_EVENT_DESCRIPTIONS: Record<WebhookEvent, string> = {
  'campaign.created': 'A campaign was created.',
  'campaign.started': 'A campaign started dialing.',
  'campaign.paused': 'A campaign was paused manually or automatically.',
  'campaign.completed': 'Every eligible contact in a campaign reached a final state.',
  'call.initiated': 'An outbound call was placed with the telephony provider.',
  'call.ringing': 'The destination phone is ringing.',
  'call.answered': 'The call was answered.',
  'call.completed': 'A call finished and its transcript and insights are ready.',
  'call.failed': 'A call failed, was busy or was not answered.',
  'lead.qualified': 'A call outcome qualified the contact as a lead.',
  'appointment.booked': 'The agent booked an appointment during a call.',
  'contact.updated': 'A contact record changed.',
  'knowledge_source.ready': 'A knowledge source finished indexing.',
  'usage.threshold_reached': 'Available credits dropped below the low-balance threshold.',
  'subscription.updated': 'The workspace subscription changed.',
  'appointment.updated': 'An appointment was rescheduled or its details changed.',
  'appointment.cancelled': 'An appointment was cancelled.',
  'form.submitted': 'A form was submitted during a call, widget conversation or via the API.',
  'message.received': 'An inbound WhatsApp message was received.',
  'message.failed': 'An outbound WhatsApp message failed to send or deliver.',
  'widget.conversation.completed': 'A website voice widget conversation ended and its transcript and summary are ready.',
  'flow.completed': 'A flow agent execution finished (completed, transferred or failed).',
  'kyc.updated': 'Business verification (KYC) status changed.',
};

/** Workflow triggers are a subset of events. */
export const WORKFLOW_TRIGGERS: WebhookEvent[] = [
  'call.completed',
  'call.failed',
  'call.answered',
  'lead.qualified',
  'appointment.booked',
  'contact.updated',
  'campaign.completed',
  'appointment.updated',
  'appointment.cancelled',
  'form.submitted',
  'message.received',
  'widget.conversation.completed',
  'flow.completed',
];

export const WORKFLOW_ACTIONS = ['send_webhook', 'create_task', 'update_lead_stage', 'add_tag', 'add_to_suppression', 'send_whatsapp', 'append_google_sheet'] as const;
export type WorkflowActionType = (typeof WORKFLOW_ACTIONS)[number];

export const WORKFLOW_ACTION_LABELS: Record<WorkflowActionType, string> = {
  send_webhook: 'Send webhook',
  create_task: 'Create callback task',
  update_lead_stage: 'Update lead stage',
  add_tag: 'Add contact tag',
  add_to_suppression: 'Add to do-not-call list',
  send_whatsapp: 'Send WhatsApp message',
  append_google_sheet: 'Append row to Google Sheet',
};

export const WORKFLOW_CONDITION_OPS = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains', 'exists'] as const;
export type WorkflowConditionOp = (typeof WORKFLOW_CONDITION_OPS)[number];

/** Fields from the structured event payload that conditions can test. */
export const WORKFLOW_CONDITION_FIELDS: { path: string; label: string }[] = [
  { path: 'call.status', label: 'Call status' },
  { path: 'call.disposition', label: 'Call disposition' },
  { path: 'call.durationSec', label: 'Call duration (sec)' },
  { path: 'insights.sentiment', label: 'Sentiment' },
  { path: 'insights.leadTemperature', label: 'Lead temperature' },
  { path: 'insights.leadScore', label: 'Lead score' },
  { path: 'insights.qualified', label: 'Qualified (true/false)' },
  { path: 'contact.leadStage', label: 'Lead stage' },
  { path: 'contact.tags', label: 'Contact tags' },
  { path: 'campaign.goal', label: 'Campaign goal' },
  { path: 'form.name', label: 'Form name' },
  { path: 'message.body', label: 'WhatsApp message text' },
  { path: 'call.channel', label: 'Call channel (phone / widget / sip)' },
  { path: 'call.direction', label: 'Call direction (inbound / outbound)' },
  { path: 'message.from', label: 'WhatsApp sender number' },
  { path: 'contact.phone', label: 'Contact phone' },
];

/** Friendly trigger names for the workflow editor. */
export const WORKFLOW_TRIGGER_LABELS: Partial<Record<WebhookEvent, string>> = {
  'call.completed': 'Call completed (inbound or outbound)',
  'call.failed': 'Call failed / not answered',
  'call.answered': 'Call answered',
  'lead.qualified': 'Lead qualified',
  'appointment.booked': 'Appointment booked',
  'appointment.updated': 'Appointment updated',
  'appointment.cancelled': 'Appointment cancelled',
  'contact.updated': 'Contact updated',
  'campaign.completed': 'Campaign completed',
  'form.submitted': 'Form submitted',
  'message.received': 'WhatsApp message received',
  'widget.conversation.completed': 'Website widget conversation completed',
  'flow.completed': 'Flow agent finished',
};
