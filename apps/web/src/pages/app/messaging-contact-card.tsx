import { Link } from 'react-router-dom';
import { ExternalLink, MessageCircle } from 'lucide-react';
import { useAuth } from '../../lib/auth';
import { Card, CardHeader } from '../../components/ui';
import { ThreadView, useWaConnection } from './messaging-shared';

/** WhatsApp thread + quick send for the contact profile. */
export function WhatsAppContactCard({ contactId }: { contactId: string }) {
  const { can } = useAuth();
  const conn = useWaConnection();
  if (!can('messaging.view')) return null;
  return (
    <Card>
      <CardHeader
        icon={MessageCircle}
        title="WhatsApp"
        description={conn.data?.connection?.mode === 'sandbox' ? 'Sandbox — messages are simulated' : conn.data?.connected ? conn.data.connection?.displayNumber || 'Connected' : 'Not connected'}
        actions={
          <Link to={`/app/messaging?tab=inbox&contact=${contactId}`} className="inline-flex items-center gap-1 text-xs font-medium text-brand-700 hover:underline">
            Open inbox <ExternalLink size={12} />
          </Link>
        }
      />
      <div className="-mx-1 overflow-hidden rounded-xl border border-ink-200">
        <ThreadView contactId={contactId} compact />
      </div>
    </Card>
  );
}
