import { PageHeader } from '../../components/ui';
import { SipTrunkManager } from '../app/numbers-sip';
import { ReadOnlyNote, useIsSuper } from './admin-shared';

/** Platform-wide SIP trunks (super admins manage; support staff can view). */
export default function AdminSipTrunks() {
  const isSuper = useIsSuper();
  return (
    <div>
      <PageHeader title="SIP Trunks" description="Platform-wide carrier and PBX trunks shared with every workspace, plus OpenAI Realtime SIP." actions={!isSuper && <ReadOnlyNote />} />
      <SipTrunkManager basePath="/admin/sip-trunks" canManage={isSuper} platform />
    </div>
  );
}
