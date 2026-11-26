import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CONSENT_STATUSES, LEAD_STAGES, LEAD_STAGE_LABELS, TIMEZONES } from '@voxpilot/shared';
import { UserPlus } from 'lucide-react';
import { api, ApiError, errorMessage } from '../../../lib/api';
import { Button, Callout, Field, Input, Modal, Select, Textarea } from '../../../components/ui';
import { titleCase } from '../../../lib/format';

export interface ContactRecord {
  id: string;
  firstName: string;
  lastName: string;
  phoneE164: string;
  email: string | null;
  company: string | null;
  tags: string[];
  timezone: string | null;
  country: string | null;
  customFields: Record<string, string>;
  consentStatus: string;
  consentSource: string | null;
  consentPurpose: string | null;
  consentEvidence: string | null;
  consentAt: string | null;
  leadStage: string;
  leadTemperature: string | null;
  leadScore: number | null;
  notes: string | null;
  lastCalledAt: string | null;
  archivedAt: string | null;
  createdAt: string;
  suppressed?: boolean;
}

interface FormState {
  firstName: string;
  lastName: string;
  phone: string;
  email: string;
  company: string;
  tags: string;
  timezone: string;
  consentStatus: string;
  consentSource: string;
  consentPurpose: string;
  consentEvidence: string;
  leadStage: string;
  notes: string;
}

const empty: FormState = { firstName: '', lastName: '', phone: '', email: '', company: '', tags: '', timezone: '', consentStatus: 'unknown', consentSource: '', consentPurpose: '', consentEvidence: '', leadStage: 'new', notes: '' };

/** Create or edit a contact. */
export function ContactFormModal({ open, onClose, contact, onSaved }: { open: boolean; onClose: () => void; contact?: ContactRecord | null; onSaved?: (c: ContactRecord) => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState<FormState>(empty);
  const [dup, setDup] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setDup(null);
    setF(
      contact
        ? {
            firstName: contact.firstName,
            lastName: contact.lastName,
            phone: contact.phoneE164,
            email: contact.email ?? '',
            company: contact.company ?? '',
            tags: contact.tags.join(', '),
            timezone: contact.timezone ?? '',
            consentStatus: contact.consentStatus,
            consentSource: contact.consentSource ?? '',
            consentPurpose: contact.consentPurpose ?? '',
            consentEvidence: contact.consentEvidence ?? '',
            leadStage: contact.leadStage,
            notes: contact.notes ?? '',
          }
        : empty,
    );
  }, [open, contact]);
  const set = (k: keyof FormState) => (e: { target: { value: string } }) => setF((s) => ({ ...s, [k]: e.target.value }));

  const save = useMutation({
    mutationFn: () => {
      const body: Record<string, unknown> = {
        firstName: f.firstName,
        lastName: f.lastName,
        phone: f.phone,
        email: f.email,
        company: f.company || undefined,
        tags: f.tags.split(',').map((t) => t.trim()).filter(Boolean),
        timezone: f.timezone || undefined,
        consentStatus: f.consentStatus,
        consentSource: f.consentSource || undefined,
        consentPurpose: f.consentPurpose || undefined,
        consentEvidence: f.consentEvidence || undefined,
        leadStage: f.leadStage,
        notes: f.notes || undefined,
      };
      return contact ? api.patch<ContactRecord>(`/contacts/${contact.id}`, body) : api.post<ContactRecord>('/contacts', body);
    },
    onSuccess: (c) => {
      toast.success(contact ? 'Contact updated' : 'Contact created');
      qc.invalidateQueries({ queryKey: ['contacts'] });
      qc.invalidateQueries({ queryKey: ['contact', c.id] });
      onSaved?.(c);
      onClose();
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 409) setDup((e.details as { contactId?: string })?.contactId ?? 'exists');
      else toast.error(errorMessage(e));
    },
  });

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      icon={UserPlus}
      title={contact ? 'Edit contact' : 'Add contact'}
      description="Phone numbers are normalized to E.164. Unknown consent is never treated as consent."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} disabled={!f.phone.trim()} onClick={() => save.mutate()}>
            {contact ? 'Save changes' : 'Create contact'}
          </Button>
        </>
      }
    >
      <form
        className="grid gap-4 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        {dup && (
          <div className="sm:col-span-2">
            <Callout tone="amber" title="A contact with this phone number already exists">
              {dup !== 'exists' ? (
                <Link to={`/app/contacts/${dup}`} className="font-semibold underline" onClick={onClose}>
                  Open existing contact
                </Link>
              ) : (
                'Search for the number in your contacts.'
              )}
            </Callout>
          </div>
        )}
        <Field label="First name" htmlFor="cf-first">
          <Input id="cf-first" value={f.firstName} onChange={set('firstName')} autoFocus />
        </Field>
        <Field label="Last name" htmlFor="cf-last">
          <Input id="cf-last" value={f.lastName} onChange={set('lastName')} />
        </Field>
        <Field label="Phone" required htmlFor="cf-phone" hint="Include the country code, e.g. +1 415 555 0123">
          <Input id="cf-phone" value={f.phone} onChange={set('phone')} placeholder="+1 415 555 0123" />
        </Field>
        <Field label="Email" htmlFor="cf-email">
          <Input id="cf-email" type="email" value={f.email} onChange={set('email')} />
        </Field>
        <Field label="Company" htmlFor="cf-company">
          <Input id="cf-company" value={f.company} onChange={set('company')} />
        </Field>
        <Field label="Tags" htmlFor="cf-tags" hint="Comma separated">
          <Input id="cf-tags" value={f.tags} onChange={set('tags')} placeholder="homeowner, website-lead" />
        </Field>
        <Field label="Timezone" htmlFor="cf-tz" hint="Blank = workspace timezone">
          <Select id="cf-tz" value={f.timezone} onChange={set('timezone')}>
            <option value="">Workspace default</option>
            {TIMEZONES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Lead stage" htmlFor="cf-stage">
          <Select id="cf-stage" value={f.leadStage} onChange={set('leadStage')}>
            {LEAD_STAGES.map((s) => (
              <option key={s} value={s}>
                {LEAD_STAGE_LABELS[s]}
              </option>
            ))}
          </Select>
        </Field>
        <div className="rounded-xl border border-ink-200 bg-ink-50/60 p-4 sm:col-span-2">
          <div className="mb-3 text-sm font-semibold text-ink-800">Consent</div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Status" htmlFor="cf-consent">
              <Select id="cf-consent" value={f.consentStatus} onChange={set('consentStatus')}>
                {CONSENT_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {titleCase(s)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Source" htmlFor="cf-csrc">
              <Input id="cf-csrc" value={f.consentSource} onChange={set('consentSource')} placeholder="Website form opt-in" />
            </Field>
            <Field label="Purpose" htmlFor="cf-cpur">
              <Input id="cf-cpur" value={f.consentPurpose} onChange={set('consentPurpose')} placeholder="Consultation follow-up calls" />
            </Field>
            <Field label="Evidence reference" htmlFor="cf-cev">
              <Input id="cf-cev" value={f.consentEvidence} onChange={set('consentEvidence')} placeholder="Form submission ID, recording ref…" />
            </Field>
          </div>
        </div>
        <Field label="Notes" htmlFor="cf-notes" className="sm:col-span-2">
          <Textarea id="cf-notes" rows={3} value={f.notes} onChange={set('notes')} />
        </Field>
        <button type="submit" className="hidden" />
      </form>
    </Modal>
  );
}
