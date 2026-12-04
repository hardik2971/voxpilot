import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, X, type LucideIcon } from 'lucide-react';
import { cn } from '../../lib/format';
import { Button } from './primitives';

function useEscape(open: boolean, onClose: () => void) {
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', h);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', h);
      document.body.style.overflow = prev;
    };
  }, [open, onClose]);
}

const widths = { sm: 'max-w-md', md: 'max-w-lg', lg: 'max-w-2xl', xl: 'max-w-4xl', '2xl': 'max-w-6xl' };

export function Modal({ open, onClose, title, description, children, footer, size = 'md', icon: Icon }: { open: boolean; onClose: () => void; title?: ReactNode; description?: ReactNode; children?: ReactNode; footer?: ReactNode; size?: keyof typeof widths; icon?: LucideIcon }) {
  useEscape(open, onClose);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6" role="dialog" aria-modal="true">
      <div className="fixed inset-0 bg-ink-950/50 backdrop-blur-[2px] animate-[var(--animate-fade-in)]" onClick={onClose} />
      {/* Capped to the viewport: header and footer stay put, the body scrolls when the content is taller. */}
      <div className={cn('relative flex max-h-[90dvh] w-full flex-col rounded-2xl bg-white shadow-[var(--shadow-pop)] animate-[var(--animate-fade-in)] sm:max-h-[85dvh]', widths[size])}>
        {(title || description) && (
          <div className="flex shrink-0 items-start gap-3 border-b border-ink-100 px-6 py-4">
            {Icon && (
              <span className="mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-700">
                <Icon size={18} />
              </span>
            )}
            <div className="min-w-0 flex-1">
              {title && <h2 className="text-lg font-semibold text-ink-900">{title}</h2>}
              {description && <p className="mt-0.5 text-sm text-ink-500">{description}</p>}
            </div>
            <button onClick={onClose} aria-label="Close" className="rounded-lg p-1.5 text-ink-400 hover:bg-ink-100 hover:text-ink-700">
              <X size={18} />
            </button>
          </div>
        )}
        <div className="vp-scroll vp-modal-body min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 py-5">{children}</div>
        {footer && <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 rounded-b-2xl border-t border-ink-100 bg-ink-50/60 px-6 py-3.5">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

export function Drawer({ open, onClose, title, description, children, footer, width = 'max-w-xl' }: { open: boolean; onClose: () => void; title?: ReactNode; description?: ReactNode; children?: ReactNode; footer?: ReactNode; width?: string }) {
  useEscape(open, onClose);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true">
      <div className="fixed inset-0 bg-ink-950/40 animate-[var(--animate-fade-in)]" onClick={onClose} />
      <aside className={cn('fixed inset-y-0 right-0 flex w-full flex-col bg-white shadow-[var(--shadow-pop)] animate-[var(--animate-slide-in)]', width)}>
        <div className="flex items-start justify-between gap-3 border-b border-ink-100 px-6 py-4">
          <div className="min-w-0">
            {title && <h2 className="truncate text-lg font-semibold text-ink-900">{title}</h2>}
            {description && <div className="mt-0.5 text-sm text-ink-500">{description}</div>}
          </div>
          <button onClick={onClose} aria-label="Close" className="rounded-lg p-1.5 text-ink-400 hover:bg-ink-100 hover:text-ink-700">
            <X size={18} />
          </button>
        </div>
        <div className="vp-scroll flex-1 overflow-y-auto px-6 py-5">{children}</div>
        {footer && <div className="flex items-center justify-end gap-2 border-t border-ink-100 bg-ink-50/60 px-6 py-3.5">{footer}</div>}
      </aside>
    </div>,
    document.body,
  );
}

// ------------------------------------------------------------------ Confirm dialog
interface ConfirmOptions {
  title: string;
  message?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'danger' | 'primary';
}
const ConfirmCtx = createContext<(o: ConfirmOptions) => Promise<boolean>>(async () => false);

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<(ConfirmOptions & { resolve: (v: boolean) => void }) | null>(null);
  const confirm = useCallback((o: ConfirmOptions) => new Promise<boolean>((resolve) => setState({ ...o, resolve })), []);
  const close = (v: boolean) => {
    state?.resolve(v);
    setState(null);
  };
  return (
    <ConfirmCtx.Provider value={confirm}>
      {children}
      <Modal
        open={!!state}
        onClose={() => close(false)}
        size="sm"
        footer={
          <>
            <Button variant="outline" onClick={() => close(false)}>
              {state?.cancelLabel ?? 'Cancel'}
            </Button>
            <Button variant={state?.tone === 'danger' ? 'danger' : 'primary'} onClick={() => close(true)} autoFocus>
              {state?.confirmLabel ?? 'Confirm'}
            </Button>
          </>
        }
      >
        <div className="flex gap-4">
          <span className={cn('inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full', state?.tone === 'danger' ? 'bg-red-50 text-red-600' : 'bg-brand-50 text-brand-700')}>
            <AlertTriangle size={20} />
          </span>
          <div>
            <h3 className="text-base font-semibold text-ink-900">{state?.title}</h3>
            {state?.message && <div className="mt-1 text-sm text-ink-600">{state.message}</div>}
          </div>
        </div>
      </Modal>
    </ConfirmCtx.Provider>
  );
}

/** `const confirm = useConfirm(); if (await confirm({ title: 'Delete?', tone: 'danger' })) ...` */
export function useConfirm() {
  return useContext(ConfirmCtx);
}

// ------------------------------------------------------------------ Dropdown menu
export interface MenuItem {
  label: string;
  icon?: LucideIcon;
  onClick?: () => void;
  danger?: boolean;
  disabled?: boolean;
  divider?: boolean;
}

export function Dropdown({ trigger, items, align = 'right', width = 'w-52', header }: { trigger: ReactNode; items: MenuItem[]; align?: 'left' | 'right'; width?: string; header?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const k = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', h);
    document.addEventListener('keydown', k);
    return () => {
      document.removeEventListener('mousedown', h);
      document.removeEventListener('keydown', k);
    };
  }, [open]);
  return (
    <div className="relative inline-block" ref={ref}>
      <div
        onClick={(e) => {
          e.stopPropagation();
          setOpen((o) => !o);
        }}
      >
        {trigger}
      </div>
      {open && (
        <div className={cn('vp-scroll absolute z-40 mt-1.5 max-h-[min(24rem,calc(100dvh-6rem))] overflow-y-auto overscroll-contain rounded-xl border border-ink-200 bg-white p-1 shadow-[var(--shadow-pop)] animate-[var(--animate-fade-in)]', width, align === 'right' ? 'right-0' : 'left-0')} role="menu">
          {header && <div className="border-b border-ink-100 px-3 py-2">{header}</div>}
          {items.map((it, i) =>
            it.divider ? (
              <div key={i} className="my-1 h-px bg-ink-100" />
            ) : (
              <button
                key={i}
                role="menuitem"
                disabled={it.disabled}
                onClick={(e) => {
                  e.stopPropagation();
                  setOpen(false);
                  it.onClick?.();
                }}
                className={cn('flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm transition disabled:opacity-40', it.danger ? 'text-red-600 hover:bg-red-50' : 'text-ink-700 hover:bg-ink-50')}
              >
                {it.icon && <it.icon size={15} className={it.danger ? '' : 'text-ink-400'} />}
                {it.label}
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
}
