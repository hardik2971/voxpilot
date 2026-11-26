import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, ExternalLink, MessageCircle, Plus } from 'lucide-react';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { cn, fmtRelative, fullName } from '../../lib/format';
import { Avatar, Badge, Button, Card, EmptyState, ErrorState, Field, Input, Modal, SearchInput, Skeleton } from '../../components/ui';
import { DeliveryTicks, ThreadView, WindowIndicator, type WaConversation } from './messaging-shared';

function NewConversation({ open, onClose, onPick }: { open: boolean; onClose: () => void; onPick: (contactId: string) => void }) {
  const [q, setQ] = useState('');
  const results = useQuery({
    queryKey: ['wa-contact-search', q],
    queryFn: () => api.get<{ items: { id: string; firstName: string; lastName: string; phoneE164: string; company: string | null }[] }>('/contacts', { q, pageSize: 8 }),
    enabled: open,
  });
  return (
    <Modal open={open} onClose={onClose} title="New conversation" description="Pick a contact. First messages must use an approved template.">
      <Field label="Search contacts">
        <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, phone or company" />
      </Field>
      <ul className="mt-3 divide-y divide-ink-100 rounded-xl border border-ink-200">
        {results.isLoading && <li className="p-3"><Skeleton className="h-8" /></li>}
        {results.data?.items.map((c) => (
          <li key={c.id}>
            <button className="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-ink-50" onClick={() => onPick(c.id)}>
              <Avatar name={fullName(c)} size={30} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-ink-900">{fullName(c)}</span>
                <span className="block truncate text-xs text-ink-500">{c.phoneE164}{c.company ? ` · ${c.company}` : ''}</span>
              </span>
            </button>
          </li>
        ))}
        {results.data && !results.data.items.length && <li className="p-3 text-sm text-ink-500">No contacts match.</li>}
      </ul>
    </Modal>
  );
}

export function InboxTab({ initialContactId }: { initialContactId?: string | null }) {
  const { can } = useAuth();
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string | null>(initialContactId ?? null);
  const [picker, setPicker] = useState(false);
  const list = useQuery({ queryKey: ['wa-conversations', search], queryFn: () => api.get<{ items: WaConversation[]; totalUnread: number }>('/whatsapp/conversations', { q: search }), refetchInterval: 8000 });

  useEffect(() => {
    if (initialContactId) setSelected(initialContactId);
  }, [initialContactId]);
  // Desktop: open the most recent conversation by default.
  useEffect(() => {
    if (!selected && list.data?.items[0] && typeof window !== 'undefined' && window.matchMedia('(min-width: 1024px)').matches) setSelected(list.data.items[0].contactId);
  }, [list.data, selected]);

  return (
    <Card padded={false} className="overflow-hidden">
      <div className="grid lg:h-[calc(100vh-260px)] lg:min-h-[560px] lg:grid-cols-[320px_minmax(0,1fr)]">
        {/* Conversation list */}
        <aside className={cn('flex min-h-0 flex-col border-ink-200 lg:border-r', selected ? 'hidden lg:flex' : 'flex')}>
          <div className="flex items-center gap-2 border-b border-ink-100 p-3">
            <SearchInput value={search} onChange={setSearch} placeholder="Search conversations" className="min-w-0 flex-1" />
            {can('messaging.send') && <Button size="sm" variant="secondary" icon={Plus} onClick={() => setPicker(true)} aria-label="New conversation" />}
          </div>
          <div className="vp-scroll min-h-0 flex-1 overflow-y-auto">
            {list.isLoading ? (
              <div className="space-y-2 p-3">
                {[0, 1, 2, 3].map((i) => (
                  <Skeleton key={i} className="h-14" />
                ))}
              </div>
            ) : list.error ? (
              <ErrorState error={list.error} onRetry={() => list.refetch()} />
            ) : !list.data?.items.length ? (
              <EmptyState icon={MessageCircle} title={search ? 'No matches' : 'No conversations yet'} description={search ? 'Try another name or number.' : 'Messages you send and replies you receive appear here.'} />
            ) : (
              <ul className="divide-y divide-ink-100">
                {list.data.items.map((c) => (
                  <li key={c.contactId}>
                    <button onClick={() => setSelected(c.contactId)} className={cn('flex w-full items-start gap-3 px-3 py-3 text-left transition hover:bg-ink-50', selected === c.contactId && 'bg-brand-50/60')}>
                      <Avatar name={fullName(c, c.phone)} size={36} />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-2">
                          <span className={cn('truncate text-sm', c.unread ? 'font-semibold text-ink-900' : 'font-medium text-ink-800')}>{fullName(c, c.phone)}</span>
                          <span className="ml-auto shrink-0 text-[11px] text-ink-400">{fmtRelative(c.lastMessageAt)}</span>
                        </span>
                        <span className="mt-0.5 flex items-center gap-1 text-xs text-ink-500">
                          {c.direction === 'outbound' && <DeliveryTicks status={c.status} />}
                          <span className="truncate">{c.body}</span>
                          {c.unread > 0 && <span className="ml-auto inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-emerald-600 px-1.5 text-[11px] font-semibold text-white">{c.unread}</span>}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </aside>

        {/* Thread */}
        <section className={cn('min-h-0 flex-col', selected ? 'flex' : 'hidden lg:flex')}>
          {selected ? (
            <ThreadView
              key={selected}
              contactId={selected}
              header={(t) => (
                <div className="flex flex-wrap items-center gap-2 border-b border-ink-100 px-3 py-2.5">
                  <Button size="xs" variant="ghost" icon={ArrowLeft} className="lg:hidden" onClick={() => setSelected(null)} aria-label="Back to conversations" />
                  <Avatar name={fullName(t.contact, t.contact.phone)} size={32} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-semibold text-ink-900">{fullName(t.contact, t.contact.phone)}</div>
                    <div className="truncate text-xs text-ink-500">
                      {t.contact.phone}
                      {t.contact.company ? ` · ${t.contact.company}` : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="hidden sm:inline-flex">
                      <WindowIndicator window={t.window} />
                    </span>
                    {t.blocked && <Badge tone="red">Blocked</Badge>}
                    <Link to={`/app/contacts/${t.contact.id}`} className="inline-flex items-center gap-1 text-xs font-medium text-brand-700 hover:underline">
                      Profile <ExternalLink size={12} />
                    </Link>
                  </div>
                </div>
              )}
            />
          ) : (
            <div className="flex flex-1 items-center justify-center p-6">
              <EmptyState icon={MessageCircle} title="Select a conversation" description="Pick a contact on the left to read and reply." />
            </div>
          )}
        </section>
      </div>
      <NewConversation
        open={picker}
        onClose={() => setPicker(false)}
        onPick={(id) => {
          setPicker(false);
          setSelected(id);
        }}
      />
    </Card>
  );
}
