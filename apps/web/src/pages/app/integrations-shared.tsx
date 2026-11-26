import { AlertTriangle, KeyRound } from 'lucide-react';
import { Button, Callout, CopyButton, Modal } from '../../components/ui';

/** Shows a secret exactly once with a copy button and a clear warning. */
export function SecretOnceModal({ open, onClose, title, secret, description }: { open: boolean; onClose: () => void; title: string; secret: string | null; description?: string }) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      icon={KeyRound}
      description={description}
      footer={<Button onClick={onClose}>I’ve stored it safely</Button>}
    >
      <Callout tone="amber" icon={AlertTriangle} title="Copy this now — it won’t be shown again">
        VoxPilot only stores a hash or encrypted copy. If you lose it, rotate to generate a new one.
      </Callout>
      <div className="mt-4 flex items-center gap-2 rounded-xl border border-ink-200 bg-ink-950 p-3">
        <code className="min-w-0 flex-1 break-all font-mono text-[13px] text-brand-200">{secret}</code>
        {secret && <CopyButton text={secret} />}
      </div>
    </Modal>
  );
}

export function JsonBlock({ value, className }: { value: unknown; className?: string }) {
  let text: string;
  if (typeof value === 'string') {
    try {
      text = JSON.stringify(JSON.parse(value), null, 2);
    } catch {
      text = value;
    }
  } else text = JSON.stringify(value ?? null, null, 2);
  return <pre className={`vp-scroll max-h-80 overflow-auto rounded-xl bg-ink-950 p-4 font-mono text-xs leading-relaxed text-ink-100 ${className ?? ''}`}>{text}</pre>;
}

export function CodeBlock({ code, language }: { code: string; language?: string }) {
  return (
    <div className="overflow-hidden rounded-xl border border-ink-800 bg-ink-950">
      <div className="flex items-center justify-between border-b border-white/5 px-4 py-2">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-ink-400">{language ?? 'code'}</span>
        <CopyButton text={code} size="xs" className="!border-white/10 !bg-white/5 !text-ink-200 hover:!bg-white/10" />
      </div>
      <pre className="vp-scroll overflow-x-auto p-4 font-mono text-[12.5px] leading-relaxed text-ink-100">{code}</pre>
    </div>
  );
}
