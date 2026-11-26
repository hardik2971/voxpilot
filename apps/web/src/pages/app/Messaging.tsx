import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { FileText, FlaskConical, Inbox, Settings2 } from 'lucide-react';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { Badge, Callout, PageHeader, PermissionDenied, Tabs, Button } from '../../components/ui';
import { InboxTab } from './messaging-inbox';
import { TemplatesTab } from './messaging-templates';
import { SettingsTab } from './messaging-settings';
import { PROVIDER_LABEL, useWaConnection } from './messaging-shared';

type Tab = 'inbox' | 'templates' | 'settings';

export default function Messaging() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const conn = useWaConnection();
  const unread = useQuery({ queryKey: ['wa-conversations', ''], queryFn: () => api.get<{ items: unknown[]; totalUnread: number }>('/whatsapp/conversations'), enabled: can('messaging.view'), refetchInterval: 15_000 });
  if (!can('messaging.view')) return <PermissionDenied what="WhatsApp messaging" />;

  const tab = (['inbox', 'templates', 'settings'].includes(params.get('tab') ?? '') ? params.get('tab') : conn.data && !conn.data.connected ? 'settings' : 'inbox') as Tab;
  const setTab = (t: string) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        n.set('tab', t);
        if (t !== 'inbox') n.delete('contact');
        return n;
      },
      { replace: true },
    );
  const c = conn.data?.connection;

  return (
    <div>
      <PageHeader
        title="WhatsApp"
        description="Two-way WhatsApp conversations, approved templates and automated messages from workflows."
        badge={
          c ? (
            <Badge tone={c.mode === 'sandbox' ? 'amber' : 'green'} icon={c.mode === 'sandbox' ? FlaskConical : undefined} dot={c.mode !== 'sandbox'}>
              {c.mode === 'sandbox' ? 'Sandbox — simulated' : `${PROVIDER_LABEL[c.provider]} · ${c.displayNumber || c.fromNumber || ''}`}
            </Badge>
          ) : conn.data ? (
            <Badge tone="gray">Not connected</Badge>
          ) : null
        }
      />
      {conn.data && !conn.data.connected && tab !== 'settings' && (
        <div className="mb-4">
          <Callout
            tone="amber"
            title="Connect WhatsApp to start messaging"
            action={
              <Button size="sm" variant="outline" onClick={() => setTab('settings')}>
                Open settings
              </Button>
            }
          >
            Use Meta Cloud API, Twilio, or the sandbox to try everything without sending real messages.
          </Callout>
        </div>
      )}
      <Tabs
        className="mb-5"
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'inbox', label: 'Inbox', icon: Inbox, count: unread.data?.totalUnread || undefined },
          { id: 'templates', label: 'Templates', icon: FileText },
          { id: 'settings', label: 'Settings', icon: Settings2 },
        ]}
      />
      {tab === 'inbox' && <InboxTab initialContactId={params.get('contact')} />}
      {tab === 'templates' && <TemplatesTab />}
      {tab === 'settings' && <SettingsTab />}
    </div>
  );
}
