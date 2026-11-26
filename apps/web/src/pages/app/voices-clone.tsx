import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ShieldCheck, Upload, Wand2, X } from 'lucide-react';
import { toast } from 'sonner';
import { VOICE_CLONE_CONSENT_STATEMENT, VOICE_CLONE_LIMITS } from '@voxpilot/shared';
import { api, errorMessage } from '../../lib/api';
import { Button, Callout, Checkbox, Field, Input, Modal, Switch, Textarea } from '../../components/ui';
import type { VoiceInfo } from './agents/voicePreview';

export interface ClonesResponse {
  items: { id: string; name: string; sandbox: boolean; voiceId: string; status: string; consent: { givenBy: string; attestedAt: string } }[];
  limit: number;
  used: number;
  mode: 'elevenlabs' | 'sandbox';
  consentStatement: string;
}

export function useClones(enabled: boolean) {
  return useQuery({ queryKey: ['voice-clones'], queryFn: () => api.get<ClonesResponse>('/providers/voices/clones'), enabled, retry: false, staleTime: 60_000 });
}

const mb = (n: number) => `${(n / 1024 / 1024).toFixed(n < 1024 * 1024 ? 2 : 1)} MB`;
const ACCEPT = Object.entries(VOICE_CLONE_LIMITS.types)
  .flatMap(([ext, mime]) => [`.${ext}`, mime])
  .join(',');

export function CloneVoiceModal({ open, onClose, clones }: { open: boolean; onClose: () => void; clones?: ClonesResponse }) {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [consent, setConsent] = useState(false);
  const [givenBy, setGivenBy] = useState('');
  const [denoise, setDenoise] = useState(false);

  const reset = () => {
    setName('');
    setDescription('');
    setFiles([]);
    setConsent(false);
    setGivenBy('');
    setDenoise(false);
  };

  const addFiles = (list: FileList | null) => {
    const next = [...files];
    for (const f of Array.from(list ?? [])) {
      const ext = f.name.split('.').pop()?.toLowerCase() ?? '';
      if (!VOICE_CLONE_LIMITS.types[ext]) {
        toast.error(`${f.name}: unsupported type`);
        continue;
      }
      if (f.size > VOICE_CLONE_LIMITS.maxFileBytes) {
        toast.error(`${f.name} is larger than ${mb(VOICE_CLONE_LIMITS.maxFileBytes)}`);
        continue;
      }
      if (next.length >= VOICE_CLONE_LIMITS.maxFiles) break;
      next.push(f);
    }
    setFiles(next);
  };

  const create = useMutation({
    mutationFn: () => {
      const form = new FormData();
      form.append('name', name.trim());
      form.append('description', description.trim());
      form.append('consentConfirmed', String(consent));
      form.append('consentGivenBy', givenBy.trim());
      form.append('removeBackgroundNoise', String(denoise));
      for (const f of files) form.append('files', f, f.name);
      return api.upload<{ name: string; sandbox: boolean; requiresVerification: boolean }>('/providers/voices/clones', form);
    },
    onSuccess: (c) => {
      toast.success(c.sandbox ? `Sandbox clone “${c.name}” created` : `Voice “${c.name}” cloned`, {
        description: c.sandbox ? 'No ElevenLabs key is connected, so it speaks with a demo voice.' : c.requiresVerification ? 'ElevenLabs requires verification before this voice can be used.' : 'It is now available in every voice picker.',
      });
      qc.invalidateQueries({ queryKey: ['voices'] });
      qc.invalidateQueries({ queryKey: ['voice-clones'] });
      reset();
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const total = files.reduce((s, f) => s + f.size, 0);
  const atLimit = !!clones && clones.limit >= 0 && clones.used >= clones.limit;
  const valid = name.trim().length >= 2 && files.length > 0 && consent && givenBy.trim().length >= 2 && total <= VOICE_CLONE_LIMITS.maxTotalBytes && !atLimit;

  return (
    <Modal
      open={open}
      onClose={onClose}
      icon={Wand2}
      size="lg"
      title="Clone a voice"
      description="Upload clean recordings of one speaker (1–3 minutes in total works best)."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button icon={Wand2} loading={create.isPending} disabled={!valid} onClick={() => create.mutate()}>
            Create clone
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {clones?.mode === 'sandbox' && (
          <Callout tone="amber" title="Sandbox mode">
            No ElevenLabs key is connected. A clearly labelled sandbox clone is created and mapped to a demo voice — nothing is sent to a provider.
          </Callout>
        )}
        {atLimit && (
          <Callout tone="red" title="Clone limit reached">
            Your plan allows {clones!.limit} cloned voice{clones!.limit === 1 ? '' : 's'}. Delete one or upgrade to add more.
          </Callout>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Voice name" required>
            <Input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="e.g. Sarah — Sales" />
          </Field>
          <Field label="Description">
            <Input value={description} maxLength={300} onChange={(e) => setDescription(e.target.value)} placeholder="Warm, mid-30s, US English" />
          </Field>
        </div>
        <Field label="Audio samples" required hint={`Up to ${VOICE_CLONE_LIMITS.maxFiles} files · ${mb(VOICE_CLONE_LIMITS.maxFileBytes)} each · ${mb(VOICE_CLONE_LIMITS.maxTotalBytes)} total · ${Object.keys(VOICE_CLONE_LIMITS.types).join(', ')}`}>
          <label className="flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed border-ink-200 px-4 py-6 text-sm text-ink-500 hover:border-brand-300 hover:bg-brand-50/40">
            <Upload size={20} className="text-brand-600" />
            <span>
              <b className="text-brand-700">Choose files</b> or drop them here
            </span>
            <input type="file" multiple accept={ACCEPT} className="sr-only" onChange={(e) => (addFiles(e.target.files), (e.target.value = ''))} />
          </label>
          {files.length > 0 && (
            <ul className="mt-2 space-y-1">
              {files.map((f, i) => (
                <li key={`${f.name}-${i}`} className="flex items-center justify-between rounded-lg bg-ink-50 px-3 py-1.5 text-sm">
                  <span className="truncate text-ink-700">{f.name}</span>
                  <span className="ml-3 flex shrink-0 items-center gap-2 text-xs text-ink-400">
                    {mb(f.size)}
                    <button type="button" aria-label={`Remove ${f.name}`} onClick={() => setFiles(files.filter((_, j) => j !== i))} className="rounded p-0.5 hover:bg-ink-200">
                      <X size={13} />
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Field>
        <Switch checked={denoise} onChange={setDenoise} label="Remove background noise" description="Only if the recordings are noisy — it can reduce quality on clean audio." />
        <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-4">
          <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-ink-900">
            <ShieldCheck size={16} className="text-amber-600" /> Consent attestation (required)
          </div>
          <Checkbox checked={consent} onChange={setConsent} label={<span className="text-sm text-ink-700">{clones?.consentStatement ?? VOICE_CLONE_CONSENT_STATEMENT}</span>} />
          <Field label="Name of the person who consented" required className="mt-3">
            <Input value={givenBy} maxLength={120} onChange={(e) => setGivenBy(e.target.value)} placeholder="Full name of the voice owner" />
          </Field>
          <p className="mt-2 text-xs text-ink-500">Your name, this statement and the time are recorded with the voice and in the audit log.</p>
        </div>
      </div>
    </Modal>
  );
}

export function RenameCloneModal({ voice, onClose }: { voice: VoiceInfo | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [forId, setForId] = useState<string | null>(null);
  if (voice && forId !== voice.cloneId) {
    setForId(voice.cloneId ?? null);
    setName(voice.name);
    setDescription(voice.sandbox ? '' : voice.description);
  }
  const save = useMutation({
    mutationFn: () => api.patch(`/providers/voices/clones/${voice!.cloneId}`, { name: name.trim(), description: description.trim() }),
    onSuccess: () => {
      toast.success('Voice renamed');
      qc.invalidateQueries({ queryKey: ['voices'] });
      qc.invalidateQueries({ queryKey: ['voice-clones'] });
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Modal
      open={!!voice}
      onClose={onClose}
      title="Rename cloned voice"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} disabled={name.trim().length < 2} onClick={() => save.mutate()}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Name" required>
          <Input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Description">
          <Textarea rows={2} value={description} maxLength={300} onChange={(e) => setDescription(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}
