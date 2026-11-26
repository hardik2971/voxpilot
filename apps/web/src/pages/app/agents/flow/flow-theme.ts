import type { FlowNodeType } from '@voxpilot/shared';

/**
 * Per-type colors of the Flow Builder (palette rows, solid canvas cards, minimap).
 * Class strings are literal so Tailwind can see them.
 */
export interface FlowColor {
  /** Solid canvas card. */
  solid: string;
  /** Palette icon tile. */
  tile: string;
  /** Palette row left accent. */
  accent: string;
  /** "+" button / hover text in the palette. */
  text: string;
  /** Minimap / edge highlight. */
  hex: string;
}

export const FLOW_COLORS: Record<FlowNodeType, FlowColor> = {
  start: { solid: 'bg-gradient-to-br from-sky-500 to-blue-600', tile: 'bg-sky-500', accent: 'border-l-sky-500', text: 'text-sky-600', hex: '#0ea5e9' },
  message: { solid: 'bg-gradient-to-br from-blue-500 to-blue-600', tile: 'bg-blue-500', accent: 'border-l-blue-500', text: 'text-blue-600', hex: '#3b82f6' },
  question: { solid: 'bg-gradient-to-br from-purple-500 to-purple-600', tile: 'bg-purple-500', accent: 'border-l-purple-500', text: 'text-purple-600', hex: '#a855f7' },
  condition: { solid: 'bg-gradient-to-br from-amber-500 to-orange-500', tile: 'bg-amber-500', accent: 'border-l-amber-500', text: 'text-amber-600', hex: '#f59e0b' },
  appointment: { solid: 'bg-gradient-to-br from-emerald-500 to-green-600', tile: 'bg-emerald-500', accent: 'border-l-emerald-500', text: 'text-emerald-600', hex: '#10b981' },
  form: { solid: 'bg-gradient-to-br from-cyan-500 to-teal-500', tile: 'bg-cyan-500', accent: 'border-l-cyan-500', text: 'text-cyan-600', hex: '#06b6d4' },
  webhook: { solid: 'bg-gradient-to-br from-violet-500 to-violet-600', tile: 'bg-violet-500', accent: 'border-l-violet-500', text: 'text-violet-600', hex: '#8b5cf6' },
  transfer: { solid: 'bg-gradient-to-br from-pink-500 to-rose-500', tile: 'bg-pink-500', accent: 'border-l-pink-500', text: 'text-pink-600', hex: '#ec4899' },
  delay: { solid: 'bg-gradient-to-br from-orange-500 to-orange-600', tile: 'bg-orange-500', accent: 'border-l-orange-500', text: 'text-orange-600', hex: '#f97316' },
  play_audio: { solid: 'bg-gradient-to-br from-teal-500 to-teal-600', tile: 'bg-teal-500', accent: 'border-l-teal-500', text: 'text-teal-600', hex: '#14b8a6' },
  send_email: { solid: 'bg-gradient-to-br from-indigo-500 to-indigo-600', tile: 'bg-indigo-500', accent: 'border-l-indigo-500', text: 'text-indigo-600', hex: '#6366f1' },
  send_whatsapp: { solid: 'bg-gradient-to-br from-green-500 to-green-600', tile: 'bg-green-500', accent: 'border-l-green-500', text: 'text-green-600', hex: '#22c55e' },
  end: { solid: 'bg-gradient-to-br from-red-500 to-red-600', tile: 'bg-red-500', accent: 'border-l-red-500', text: 'text-red-600', hex: '#ef4444' },
  ai: { solid: 'bg-gradient-to-br from-fuchsia-500 to-brand-600', tile: 'bg-fuchsia-500', accent: 'border-l-fuchsia-500', text: 'text-fuchsia-600', hex: '#d946ef' },
  api_call: { solid: 'bg-gradient-to-br from-slate-500 to-slate-700', tile: 'bg-slate-600', accent: 'border-l-slate-500', text: 'text-slate-600', hex: '#64748b' },
  tool: { solid: 'bg-gradient-to-br from-stone-500 to-stone-700', tile: 'bg-stone-600', accent: 'border-l-stone-500', text: 'text-stone-600', hex: '#78716c' },
};
