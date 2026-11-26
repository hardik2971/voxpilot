import crypto from 'node:crypto';
import { isRetryableStatus, MessagingProviderError, type RemoteTemplateStatus, type TemplateSubmission, type WhatsAppOutbound, type WhatsAppProvider, type WhatsAppSendResult } from './types';

export const META_GRAPH_BASE = 'https://graph.facebook.com/v21.0';

export interface MetaCredentials {
  phoneNumberId: string;
  businessAccountId: string;
  accessToken: string;
}

/** Verify Meta's X-Hub-Signature-256 header: "sha256=" + hex HMAC-SHA256(appSecret, raw request body). */
export function verifyMetaSignature(appSecret: string, rawBody: Buffer | string | undefined, header: string | undefined): boolean {
  if (!appSecret || !rawBody || !header || !header.startsWith('sha256=')) return false;
  const expected = crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex');
  const given = header.slice('sha256='.length).trim();
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(given, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function mapMetaTemplateStatus(s: string): RemoteTemplateStatus['status'] {
  switch (String(s).toUpperCase()) {
    case 'APPROVED':
      return 'approved';
    case 'REJECTED':
    case 'DISABLED':
    case 'PAUSED':
      return 'rejected';
    default:
      return 'pending';
  }
}

/** Meta status webhook values → our message statuses. */
export function mapMetaMessageStatus(s: string): 'sent' | 'delivered' | 'read' | 'failed' | null {
  return (['sent', 'delivered', 'read', 'failed'] as const).find((x) => x === s) ?? null;
}

export class MetaWhatsAppProvider implements WhatsAppProvider {
  readonly name = 'meta' as const;
  constructor(private creds: MetaCredentials) {}

  private async call(method: string, path: string, body?: unknown): Promise<any> {
    let res: Response;
    try {
      res = await fetch(`${META_GRAPH_BASE}${path}`, {
        method,
        headers: { authorization: `Bearer ${this.creds.accessToken}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      throw new MessagingProviderError(`Could not reach WhatsApp Cloud API: ${(err as Error).message}`, true);
    }
    const text = await res.text();
    let json: any = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      /* non-JSON error page */
    }
    if (!res.ok) {
      const e = json?.error ?? {};
      const detail = e.error_data?.details ?? e.message ?? `HTTP ${res.status}`;
      throw new MessagingProviderError(`WhatsApp Cloud API: ${detail}`, isRetryableStatus(res.status), e.code ? String(e.code) : undefined);
    }
    return json;
  }

  async send(msg: WhatsAppOutbound): Promise<WhatsAppSendResult> {
    const to = msg.to.replace(/^\+/, '');
    const payload = msg.template
      ? {
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to,
          type: 'template',
          template: {
            name: msg.template.name,
            language: { code: msg.template.language },
            ...(msg.template.vars.length ? { components: [{ type: 'body', parameters: msg.template.vars.map((v) => ({ type: 'text', text: v })) }] } : {}),
          },
        }
      : { messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'text', text: { preview_url: false, body: msg.body ?? '' } };
    const json = await this.call('POST', `/${encodeURIComponent(this.creds.phoneNumberId)}/messages`, payload);
    const id = json?.messages?.[0]?.id;
    if (!id) throw new MessagingProviderError('WhatsApp Cloud API returned no message id', true);
    return { providerMessageId: String(id) };
  }

  async healthCheck() {
    try {
      const json = await this.call('GET', `/${encodeURIComponent(this.creds.phoneNumberId)}?fields=display_phone_number,verified_name,quality_rating`);
      return { ok: true, message: `Connected to ${json.verified_name ?? 'WhatsApp Business'} (${json.display_phone_number ?? this.creds.phoneNumberId}), quality ${json.quality_rating ?? 'unknown'}`, displayNumber: json.display_phone_number as string | undefined };
    } catch (err) {
      return { ok: false, message: (err as Error).message };
    }
  }

  async submitTemplate(t: TemplateSubmission): Promise<{ id: string; status: RemoteTemplateStatus['status'] }> {
    const components: Record<string, unknown>[] = [];
    if (t.headerText) components.push({ type: 'HEADER', format: 'TEXT', text: t.headerText });
    const varCount = Math.max(0, ...Array.from(t.body.matchAll(/\{\{\s*(\d+)\s*\}\}/g), (m) => Number(m[1])));
    components.push({ type: 'BODY', text: t.body, ...(varCount ? { example: { body_text: [Array.from({ length: varCount }, (_, i) => `sample${i + 1}`)] } } : {}) });
    if (t.footerText) components.push({ type: 'FOOTER', text: t.footerText });
    if (t.buttons.length)
      components.push({
        type: 'BUTTONS',
        buttons: t.buttons.map((b) => (b.type === 'URL' ? { type: 'URL', text: b.text, url: b.value ?? '' } : b.type === 'PHONE_NUMBER' ? { type: 'PHONE_NUMBER', text: b.text, phone_number: b.value ?? '' } : { type: 'QUICK_REPLY', text: b.text })),
      });
    const json = await this.call('POST', `/${encodeURIComponent(this.creds.businessAccountId)}/message_templates`, { name: t.name, language: t.language, category: t.category, components });
    return { id: String(json.id ?? ''), status: mapMetaTemplateStatus(json.status ?? 'PENDING') };
  }

  async listTemplates(): Promise<RemoteTemplateStatus[]> {
    const out: RemoteTemplateStatus[] = [];
    let path: string | null = `/${encodeURIComponent(this.creds.businessAccountId)}/message_templates?fields=id,name,language,status,rejected_reason&limit=200`;
    for (let page = 0; path && page < 10; page++) {
      const json: any = await this.call('GET', path);
      for (const t of json.data ?? []) out.push({ id: String(t.id), name: String(t.name), language: String(t.language), status: mapMetaTemplateStatus(t.status), reason: t.rejected_reason && t.rejected_reason !== 'NONE' ? String(t.rejected_reason) : null });
      const next: string | undefined = json.paging?.next;
      path = next && next.startsWith(META_GRAPH_BASE) ? next.slice(META_GRAPH_BASE.length) : null;
    }
    return out;
  }

  async deleteTemplate(name: string): Promise<void> {
    await this.call('DELETE', `/${encodeURIComponent(this.creds.businessAccountId)}/message_templates?name=${encodeURIComponent(name)}`);
  }
}
