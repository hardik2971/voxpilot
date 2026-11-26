import { createContext, memo, useContext } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import {
  CalendarCheck,
  CircleHelp,
  CirclePlay,
  CircleStop,
  ClipboardList,
  Clock3,
  GitBranch,
  Globe,
  Mail,
  MessageCircle,
  MessageSquare,
  PhoneForwarded,
  Sparkles,
  Volume2,
  Webhook,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import { FLOW_NODE_META, flowNodeHandles, type FlowNode, type FlowNodeType } from '@voxpilot/shared';
import { cn } from '../../../../lib/format';
import { FLOW_COLORS } from './flow-theme';

export const NODE_STYLE: Record<FlowNodeType, { icon: LucideIcon; chip: string; ring: string }> = {
  start: { icon: CirclePlay, chip: 'bg-emerald-100 text-emerald-700', ring: 'border-emerald-300' },
  message: { icon: MessageSquare, chip: 'bg-blue-100 text-blue-700', ring: 'border-blue-200' },
  question: { icon: CircleHelp, chip: 'bg-purple-100 text-purple-700', ring: 'border-purple-200' },
  condition: { icon: GitBranch, chip: 'bg-amber-100 text-amber-700', ring: 'border-amber-200' },
  ai: { icon: Sparkles, chip: 'bg-gradient-to-br from-brand-500 to-accent-500 text-white', ring: 'border-accent-400/60' },
  form: { icon: ClipboardList, chip: 'bg-cyan-100 text-cyan-700', ring: 'border-cyan-200' },
  api_call: { icon: Globe, chip: 'bg-ink-100 text-ink-700', ring: 'border-ink-300' },
  tool: { icon: Wrench, chip: 'bg-stone-100 text-stone-700', ring: 'border-stone-300' },
  transfer: { icon: PhoneForwarded, chip: 'bg-pink-100 text-pink-700', ring: 'border-pink-200' },
  end: { icon: CircleStop, chip: 'bg-red-100 text-red-700', ring: 'border-red-200' },
  appointment: { icon: CalendarCheck, chip: 'bg-emerald-100 text-emerald-700', ring: 'border-emerald-200' },
  webhook: { icon: Webhook, chip: 'bg-violet-100 text-violet-700', ring: 'border-violet-200' },
  delay: { icon: Clock3, chip: 'bg-orange-100 text-orange-700', ring: 'border-orange-200' },
  play_audio: { icon: Volume2, chip: 'bg-teal-100 text-teal-700', ring: 'border-teal-200' },
  send_email: { icon: Mail, chip: 'bg-indigo-100 text-indigo-700', ring: 'border-indigo-200' },
  send_whatsapp: { icon: MessageCircle, chip: 'bg-green-100 text-green-700', ring: 'border-green-200' },
};

export const TOOL_LABELS: Record<string, string> = {
  book_appointment: 'Book appointment',
  schedule_callback: 'Schedule callback',
  add_tag: 'Add contact tag',
  update_lead_stage: 'Update lead stage',
  send_whatsapp: 'Send WhatsApp',
  add_to_dnc: 'Add to do-not-call',
  check_availability: 'Check availability',
  reschedule_appointment: 'Reschedule appointment',
  cancel_appointment: 'Cancel appointment',
};

/** Live UI state shared with node renderers (validation issues, test-run highlight, card style). */
export interface FlowUiState {
  issues: Record<string, { errors: number; warnings: number }>;
  activeNodeId: string | null;
  visited: Set<string>;
  /** "card": white cards (agent editor); "solid": colored cards (Flow Builder). */
  variant?: 'card' | 'solid';
}
export const FlowUi = createContext<FlowUiState>({ issues: {}, activeNodeId: null, visited: new Set() });

export function handleLabel(node: Pick<FlowNode, 'type' | 'data'>, handle: string): string {
  if (node.type === 'condition') return handle === 'else' ? 'Else' : (node.data.branches?.find((b) => b.id === handle)?.label || handle);
  if (node.type === 'appointment') return handle === 'next' ? 'Booked' : 'Failed';
  if (node.type === 'webhook' && handle === 'next') return 'Sent';
  if (handle === 'next') return '';
  return handle[0]!.toUpperCase() + handle.slice(1);
}

/** One-line preview shown on the canvas. */
export function nodeSummary(type: FlowNodeType, d: FlowNode['data']): string {
  switch (type) {
    case 'question':
      return [d.text, d.variable ? `→ {{${d.variable}}}` : ''].filter(Boolean).join(' ');
    case 'condition':
      return `${d.branches?.length ?? 0} branch${(d.branches?.length ?? 0) === 1 ? '' : 'es'} + else`;
    case 'ai':
      return d.instructions || 'No instructions yet';
    case 'form':
      return d.formId ? 'Collects every field of the selected form' : 'No form selected';
    case 'api_call':
      return `${d.method ?? 'GET'} ${d.url || '(no URL)'}`;
    case 'tool':
      return d.tool ? (TOOL_LABELS[d.tool] ?? d.tool) : 'No tool selected';
    case 'transfer':
      return d.number ? `Transfer to ${d.number}` : 'No number set';
    case 'appointment':
      return [d.durationMin ? `${d.durationMin} min` : '', d.whenVariable ? `time from {{${d.whenVariable}}}` : d.text || 'Asks for a time'].filter(Boolean).join(' · ');
    case 'webhook':
      return `POST ${d.url || '(no URL)'}${d.wait ? ' · waits' : ''}`;
    case 'delay':
      return `Wait ${d.seconds ?? 2}s${d.text ? ` · “${d.text}”` : ''}`;
    case 'play_audio':
      return d.audioName || d.audioUrl || 'No audio selected';
    case 'send_email':
      return [d.to ? `To ${d.to}` : 'No recipient', d.subject].filter(Boolean).join(' · ');
    case 'send_whatsapp': {
      const c = (d.config ?? {}) as Record<string, string>;
      return c.templateName ? `Template ${c.templateName}` : c.body || 'No message yet';
    }
    default:
      return d.text || '';
  }
}

export const FlowNodeCard = memo(function FlowNodeCard({ id, type, data, selected }: NodeProps) {
  const ui = useContext(FlowUi);
  const t = type as FlowNodeType;
  const d = data as FlowNode['data'];
  const style = NODE_STYLE[t] ?? NODE_STYLE.message;
  const Icon = style.icon;
  const handles = flowNodeHandles({ type: t, data: d });
  const issue = ui.issues[id];
  const active = ui.activeNodeId === id;
  const visited = ui.visited.has(id);
  const preview = nodeSummary(t, d);

  if (ui.variant === 'solid') {
    const color = FLOW_COLORS[t] ?? FLOW_COLORS.message;
    return (
      <div
        className={cn(
          'relative w-[260px] rounded-xl text-left text-white shadow-[0_6px_18px_-6px_rgba(15,23,42,0.45)] ring-offset-2 transition',
          color.solid,
          selected && 'ring-2 ring-ink-900/70',
          active && 'ring-4 ring-emerald-300',
          visited && !active && 'opacity-95 saturate-150',
          issue?.errors && !selected ? 'outline outline-2 outline-offset-2 outline-red-500' : '',
        )}
      >
        {t !== 'start' && <Handle type="target" position={Position.Top} className="!h-2.5 !w-2.5 !border-2 !border-white !bg-teal-500" />}
        <div className="flex items-start gap-2.5 px-3.5 py-2.5">
          <Icon size={17} className="mt-0.5 shrink-0 opacity-95" />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-[13.5px] font-bold">{d.label || FLOW_NODE_META[t]?.label}</span>
              {active && <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-white" title="Current step" />}
              {!!issue?.errors && <span className="ml-auto shrink-0 rounded-full bg-white px-1.5 text-[10px] font-bold text-red-600">{issue.errors}</span>}
            </div>
            {preview && <p className="truncate text-[11.5px] leading-snug text-white/85">{preview}</p>}
          </div>
        </div>
        {handles.length > 1 && (
          <div className="flex border-t border-white/20">
            {handles.map((h) => (
              <span key={h} className="min-w-0 flex-1 truncate px-1 py-0.5 text-center text-[10px] font-semibold text-white/90">
                {handleLabel({ type: t, data: d }, h)}
              </span>
            ))}
          </div>
        )}
        {handles.map((h, i) => (
          <Handle
            key={h}
            id={h}
            type="source"
            position={Position.Bottom}
            style={{ left: `${((i + 0.5) / handles.length) * 100}%` }}
            className={cn('!h-2.5 !w-2.5 !border-2 !border-white', h === 'error' || h === 'failed' ? '!bg-red-500' : h === 'else' ? '!bg-ink-400' : '!bg-teal-500')}
          />
        ))}
      </div>
    );
  }

  return (
    <div
      className={cn(
        'w-[230px] rounded-2xl border bg-white text-left shadow-[var(--shadow-card)] transition',
        style.ring,
        selected && 'ring-4 ring-brand-500/25 border-brand-500',
        issue?.errors ? 'border-red-400' : '',
        visited && !active && 'bg-emerald-50/40',
        active && 'ring-4 ring-emerald-400/50 border-emerald-500',
      )}
    >
      {t !== 'start' && <Handle type="target" position={Position.Top} className="!h-3 !w-3 !border-2 !border-white !bg-ink-400" />}
      <div className="flex items-center gap-2 px-3 pt-2.5">
        <span className={cn('inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg', style.chip)}>
          <Icon size={15} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-semibold text-ink-900">{d.label || FLOW_NODE_META[t]?.label}</div>
          <div className="text-[10px] font-medium uppercase tracking-wide text-ink-400">{FLOW_NODE_META[t]?.label}</div>
        </div>
        {active && <span className="h-2.5 w-2.5 shrink-0 animate-pulse rounded-full bg-emerald-500" title="Current step" />}
        {!!issue?.errors && <span className="shrink-0 rounded-full bg-red-100 px-1.5 text-[10px] font-bold text-red-700">{issue.errors}</span>}
        {!issue?.errors && !!issue?.warnings && <span className="shrink-0 rounded-full bg-amber-100 px-1.5 text-[10px] font-bold text-amber-700">{issue.warnings}</span>}
      </div>
      <p className="line-clamp-2 px-3 pb-2.5 pt-1.5 text-xs leading-snug text-ink-500">{preview || '—'}</p>
      {handles.length > 1 && (
        <div className="flex border-t border-ink-100">
          {handles.map((h) => (
            <span key={h} className="min-w-0 flex-1 truncate px-1 py-1 text-center text-[10px] font-semibold text-ink-500">
              {handleLabel({ type: t, data: d }, h)}
            </span>
          ))}
        </div>
      )}
      {handles.map((h, i) => (
        <Handle
          key={h}
          id={h}
          type="source"
          position={Position.Bottom}
          style={{ left: `${((i + 0.5) / handles.length) * 100}%` }}
          className={cn('!h-3 !w-3 !border-2 !border-white', h === 'error' || h === 'failed' ? '!bg-red-500' : h === 'else' ? '!bg-ink-400' : '!bg-brand-600')}
        />
      ))}
    </div>
  );
});

export const nodeTypes = Object.fromEntries(Object.keys(FLOW_NODE_META).map((k) => [k, FlowNodeCard]));
