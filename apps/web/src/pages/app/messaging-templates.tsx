import { useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { BadgeCheck, FileText, MoreHorizontal, Pencil, Plus, RefreshCw, Send, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { renderTemplateBody, templateVariableCount, templateVariableIssue, WHATSAPP_TEMPLATE_CATEGORIES } from '@voxpilot/shared';
import { api, errorMessage } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { fmtRelative } from '../../lib/format';
import { Badge, Button, Callout, Card, CardHeader, Dropdown, EmptyState, ErrorState, Field, IconButton, Input, Modal, Select, Skeleton, Textarea, useConfirm } from '../../components/ui';
import { TemplateStatusBadge, useWaConnection, useWaTemplates, type WaTemplate } from './messaging-shared';

function TemplateEditor({ template, provider, onClose }: { template: WaTemplate | null; provider: string | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState(template?.name ?? '');
  const [language, setLanguage] = useState(template?.language ?? 'en_US');
  const [category, setCategory] = useState<string>(template?.category ?? 'UTILITY');
  const [headerText, setHeader] = useState(template?.headerText ?? '');
  const [body, setBody] = useState(template?.body ?? 'Hi {{1}}, ');
  const [footerText, setFooter] = useState(template?.footerText ?? '');
  const [contentSid, setContentSid] = useState(template?.contentSid ?? '');
  const count = templateVariableCount(body);
  const [samples, setSamples] = useState<string[]>([]);
  const varIssue = templateVariableIssue(body);
  const nameOk = /^[a-z0-9_]{1,60}$/.test(name);
  const preview = useMemo(() => renderTemplateBody(body, Array.from({ length: count }, (_, i) => samples[i] || '')), [body, count, samples]);

  const save = useMutation({
    mutationFn: () => {
      const payload = { name, language, category, body, headerText: headerText.trim() || null, footerText: footerText.trim() || null, ...(provider === 'twilio' && contentSid.trim() ? { contentSid: contentSid.trim() } : {}) };
      return template ? api.patch<WaTemplate & { notice?: string }>(`/whatsapp/templates/${template.id}`, payload) : api.post<WaTemplate & { notice?: string }>('/whatsapp/templates', payload);
    },
    onSuccess: (t) => {
      qc.invalidateQueries({ queryKey: ['wa-templates'] });
      toast.success(t.notice || (template ? 'Template saved' : 'Template created'));
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={template ? `Edit ${template.name}` : 'New WhatsApp template'}
      description="Templates are required to start conversations or message contacts outside the 24-hour reply window."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} disabled={!nameOk || !body.trim() || !!varIssue || (provider === 'twilio' && !contentSid.trim())} onClick={() => save.mutate()}>
            {template ? 'Save' : provider === 'meta' ? 'Submit to Meta' : 'Create template'}
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name" required hint="Lowercase letters, digits and underscores" error={name && !nameOk ? 'Use lowercase letters, digits and _ only' : null}>
          <Input value={name} onChange={(e) => setName(e.target.value.toLowerCase())} placeholder="appointment_reminder" maxLength={60} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Language">
            <Select value={language} onChange={(e) => setLanguage(e.target.value)}>
              {['en_US', 'en_GB', 'es_ES', 'es_MX', 'pt_BR', 'fr_FR', 'de_DE', 'it_IT', 'hi_IN'].map((l) => (
                <option key={l} value={l}>
                  {l}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Category">
            <Select value={category} onChange={(e) => setCategory(e.target.value)}>
              {WHATSAPP_TEMPLATE_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c.charAt(0) + c.slice(1).toLowerCase()}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Field label="Header (optional)" className="sm:col-span-2">
          <Input value={headerText} onChange={(e) => setHeader(e.target.value)} maxLength={60} />
        </Field>
        <Field label="Body" required className="sm:col-span-2" hint="Use {{1}}, {{2}}… for values you fill in when sending." error={varIssue}>
          <Textarea rows={4} value={body} onChange={(e) => setBody(e.target.value)} maxLength={1024} />
        </Field>
        <Field label="Footer (optional)" className="sm:col-span-2">
          <Input value={footerText} onChange={(e) => setFooter(e.target.value)} maxLength={60} />
        </Field>
        {provider === 'twilio' && (
          <Field label="Twilio Content SID" required className="sm:col-span-2" hint="Create the template in Twilio Content Template Builder and paste its SID (HX…).">
            <Input value={contentSid} onChange={(e) => setContentSid(e.target.value.trim())} placeholder="HX0123456789abcdef0123456789abcdef" />
          </Field>
        )}
        {count > 0 && (
          <div className="sm:col-span-2">
            <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-ink-500">Preview values</div>
            <div className="grid gap-2 sm:grid-cols-2">
              {Array.from({ length: count }, (_, i) => (
                <Input key={i} value={samples[i] ?? ''} onChange={(e) => setSamples((s) => Object.assign([...s], { [i]: e.target.value }))} placeholder={`{{${i + 1}}}`} aria-label={`Sample for variable ${i + 1}`} />
              ))}
            </div>
          </div>
        )}
        <div className="sm:col-span-2">
          <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-ink-500">Preview</div>
          <div className="rounded-2xl bg-[#e7f6e9] p-3">
            <div className="max-w-sm rounded-xl rounded-tl-sm bg-white px-3 py-2 text-sm shadow-xs">
              {headerText && <div className="font-semibold text-ink-900">{headerText}</div>}
              <p className="whitespace-pre-wrap break-words text-ink-800">{preview || ' '}</p>
              {footerText && <div className="mt-1 text-xs text-ink-500">{footerText}</div>}
            </div>
          </div>
        </div>
      </div>
    </Modal>
  );
}

export function TemplatesTab() {
  const { can } = useAuth();
  const manage = can('integrations.manage');
  const qc = useQueryClient();
  const confirm = useConfirm();
  const conn = useWaConnection();
  const provider = conn.data?.connection?.provider ?? null;
  const templates = useWaTemplates();
  const [editing, setEditing] = useState<WaTemplate | 'new' | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['wa-templates'] });

  const sync = useMutation({
    mutationFn: () => api.post<{ provider: string; updated: number }>('/whatsapp/templates/sync', {}),
    onSuccess: (r) => {
      refresh();
      toast.success(r.provider === 'meta' ? `Synced with Meta — ${r.updated} template${r.updated === 1 ? '' : 's'} updated` : 'Template statuses refreshed');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const act = useMutation({
    mutationFn: ({ t, action }: { t: WaTemplate; action: 'submit' | 'approve' | 'delete' }) => (action === 'delete' ? api.delete(`/whatsapp/templates/${t.id}`) : api.post<{ notice?: string }>(`/whatsapp/templates/${t.id}/${action}`, {})),
    onSuccess: (r: any, v) => {
      refresh();
      toast.success(r?.notice || (v.action === 'delete' ? 'Template deleted' : v.action === 'approve' ? 'Marked approved' : 'Submitted for review'));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <Card padded={false}>
      <div className="p-5 pb-3">
        <CardHeader
          icon={FileText}
          title="Message templates"
          description={provider === 'meta' ? 'Submitted to your WhatsApp Business Account for Meta review.' : provider === 'twilio' ? 'Linked to Twilio Content templates by Content SID.' : provider === 'sandbox' ? 'Sandbox templates are auto-approved after a short simulated review.' : 'Connect WhatsApp to submit templates for approval.'}
          actions={
            manage && (
              <div className="flex flex-wrap gap-2">
                {provider && (
                  <Button variant="outline" size="sm" icon={RefreshCw} loading={sync.isPending} onClick={() => sync.mutate()}>
                    Sync
                  </Button>
                )}
                <Button size="sm" icon={Plus} onClick={() => setEditing('new')}>
                  New template
                </Button>
              </div>
            )
          }
        />
      </div>
      {templates.isLoading ? (
        <div className="space-y-2 p-5 pt-0">
          <Skeleton className="h-20" />
          <Skeleton className="h-20" />
        </div>
      ) : templates.error ? (
        <ErrorState error={templates.error} onRetry={() => templates.refetch()} />
      ) : !templates.data?.items.length ? (
        <EmptyState icon={FileText} title="No templates yet" description="Create an appointment confirmation or follow-up template to message contacts any time." action={manage && <Button icon={Plus} onClick={() => setEditing('new')}>New template</Button>} />
      ) : (
        <ul className="divide-y divide-ink-100 border-t border-ink-100">
          {templates.data.items.map((t) => (
            <li key={t.id} className="flex flex-col gap-2 px-5 py-4 sm:flex-row sm:items-start">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="break-all font-mono text-sm font-semibold text-ink-900">{t.name}</span>
                  <TemplateStatusBadge status={t.status} />
                  <Badge tone={t.category === 'MARKETING' ? 'pink' : t.category === 'AUTHENTICATION' ? 'blue' : 'gray'}>{t.category.toLowerCase()}</Badge>
                  <span className="text-xs text-ink-400">{t.language}</span>
                  {t.variableCount > 0 && <span className="text-xs text-ink-400">· {t.variableCount} variable{t.variableCount > 1 ? 's' : ''}</span>}
                </div>
                <p className="mt-1 line-clamp-3 whitespace-pre-wrap break-words text-sm text-ink-600">{t.body}</p>
                {t.rejectionReason && <p className="mt-1 text-xs text-red-600">{t.status === 'rejected' ? 'Rejected: ' : ''}{t.rejectionReason}</p>}
                {t.contentSid && <p className="mt-1 break-all font-mono text-[11px] text-ink-400">{t.contentSid}</p>}
                <p className="mt-1 text-[11px] text-ink-400">Updated {fmtRelative(t.updatedAt)}</p>
              </div>
              {manage && (
                <div className="flex shrink-0 items-center gap-1">
                  {(t.status === 'draft' || t.status === 'rejected') && provider && (
                    <Button size="xs" variant="secondary" icon={Send} onClick={() => act.mutate({ t, action: 'submit' })}>
                      Submit
                    </Button>
                  )}
                  {provider === 'twilio' && t.status !== 'approved' && t.contentSid && (
                    <Button size="xs" variant="secondary" icon={BadgeCheck} onClick={() => act.mutate({ t, action: 'approve' })}>
                      Mark approved
                    </Button>
                  )}
                  <Dropdown
                    trigger={<IconButton icon={MoreHorizontal} label="Template actions" size="sm" />}
                    items={[
                      { label: 'Edit', icon: Pencil, onClick: () => setEditing(t) },
                      { divider: true, label: '' },
                      {
                        label: 'Delete',
                        icon: Trash2,
                        danger: true,
                        onClick: async () => {
                          if (await confirm({ title: `Delete ${t.name}?`, message: provider === 'meta' ? 'It will also be deleted from your WhatsApp Business Account. Workflows using it will fail.' : 'Workflows using it will fail until you pick another template.', confirmLabel: 'Delete', tone: 'danger' })) act.mutate({ t, action: 'delete' });
                        },
                      },
                    ]}
                  />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {provider === 'meta' && (
        <div className="p-5 pt-3">
          <Callout tone="blue" title="Meta review">
            Statuses refresh automatically every 15 minutes. Approved templates can’t be edited — create a new version instead.
          </Callout>
        </div>
      )}
      {editing && <TemplateEditor template={editing === 'new' ? null : editing} provider={provider} onClose={() => setEditing(null)} />}
    </Card>
  );
}
