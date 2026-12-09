import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../core/app_version.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/common.dart';
import '../agents/agents_screen.dart';
import '../analytics/analytics_screen.dart';
import '../contacts/contacts_screen.dart';
import '../messaging/messaging_screen.dart';
import '../../core/web_links.dart';
import '../forms/forms_screen.dart';
import '../verification/verification_screen.dart';
import '../voices/voices_screen.dart';
import 'modules.dart';
import 'notifications_screen.dart';
import 'profile_screen.dart';

class _Item {
  const _Item(this.icon, this.label, this.caption, this.color, this.perm, this.page);
  final IconData icon;
  final String label;
  final String caption;
  final Color color;
  final String? perm;
  final Widget Function() page;
}

final _groups = <(String, List<_Item>)>[
  (
    'Build',
    [
      _Item(Icons.smart_toy_rounded, 'AI Agents', 'Voice agents & test chat', VpColors.brand600, 'agents.view', () => const AgentsScreen()),
      _Item(Icons.menu_book_rounded, 'Knowledge', 'Documents agents answer from', Color(0xFF0E7490), 'knowledge.view', () => const KnowledgeScreen()),
      _Item(Icons.language_rounded, 'Website widget', 'Voice assistant on your site', Color(0xFF4F46E5), 'agents.view', () => const WidgetsScreen()),
      _Item(Icons.graphic_eq_rounded, 'Voice library', 'Preview & assign voices', Color(0xFF9333EA), 'agents.view', () => const VoicesScreen()),
      _Item(Icons.assignment_rounded, 'Forms', 'Answers captured on calls', Color(0xFF0891B2), 'forms.view', () => const FormsScreen()),
      _Item(
        Icons.account_tree_rounded,
        'Flow builder',
        'Visual call flows · website',
        Color(0xFF0D9488),
        'agents.view',
        () => const WebOnlyScreen(
          title: 'Flow builder',
          icon: Icons.account_tree_rounded,
          color: Color(0xFF0D9488),
          path: '/app/flows',
          message: 'Flows are built on a drag-and-drop canvas, which needs a bigger screen. Build and edit them on the website. Flow agents work in the app as usual.',
          points: ['Test any flow agent from AI Agents here in the app', 'Publish changes from the agent screen', 'See every flow call in Calls'],
        ),
      ),
    ]
  ),
  (
    'Engage',
    [
      _Item(Icons.groups_rounded, 'Contacts', 'People, consent & DNC', VpColors.blue, 'contacts.view', () => const ContactsScreen()),
      _Item(Icons.forum_rounded, 'WhatsApp', 'Conversations & replies', VpColors.green, 'messaging.view', () => const MessagingScreen()),
    ]
  ),
  (
    'Insights',
    [
      _Item(Icons.insights_rounded, 'Analytics', 'Outcomes, trends & agents', VpColors.pink, 'analytics.view', () => const AnalyticsScreen()),
      _Item(Icons.notifications_rounded, 'Notifications', 'Alerts & announcements', VpColors.amber, null, () => const NotificationsScreen()),
    ]
  ),
  (
    'Workspace',
    [
      _Item(Icons.dialpad_rounded, 'Phone numbers', 'Caller IDs & inbound', Color(0xFF0F766E), 'numbers.view', () => const NumbersScreen()),
      _Item(Icons.account_balance_wallet_rounded, 'Billing & credits', 'Plan, usage & ledger', Color(0xFFEA580C), 'billing.view', () => const BillingScreen()),
      _Item(Icons.badge_rounded, 'Team', 'Members & invitations', Color(0xFF7C3AED), 'members.view', () => const TeamScreen()),
      _Item(Icons.verified_user_rounded, 'Verification', 'Business KYC & documents', Color(0xFF059669), 'numbers.view', () => const VerificationScreen()),
      _Item(
        Icons.power_rounded,
        'Integrations',
        'CRM, webhooks, API · website',
        Color(0xFF2563EB),
        'integrations.view',
        () => const WebOnlyScreen(
          title: 'Integrations',
          icon: Icons.power_rounded,
          color: Color(0xFF2563EB),
          path: '/app/integrations',
          message: 'Connecting other tools means signing in to them and copying keys, which is easier on a computer. Set integrations up on the website.',
          points: ['Google Calendar & Sheets', 'Webhooks and workflows', 'API keys for the developer API'],
        ),
      ),
      _Item(
        Icons.settings_rounded,
        'Workspace settings',
        'Compliance, hours · website',
        Color(0xFF475569),
        'tenant.manage',
        () => const WebOnlyScreen(
          title: 'Workspace settings',
          icon: Icons.settings_rounded,
          color: Color(0xFF475569),
          path: '/app/settings',
          message: 'Workspace-wide settings such as company details, calling hours, compliance and storage are managed on the website. Your own profile and theme are under your name at the top of this menu.',
        ),
      ),
    ]
  ),
];

class MoreScreen extends StatelessWidget {
  const MoreScreen({super.key});
  @override
  Widget build(BuildContext context) {
    final s = context.watch<Session>();
    return Scaffold(
      appBar: AppBar(title: const Text('More')),
      body: ListView(padding: const EdgeInsets.fromLTRB(16, 4, 16, 120), children: [
        VpCard(
          onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => const ProfileScreen())),
          gradient: VpColors.heroGradient,
          padding: const EdgeInsets.all(16),
          child: Row(children: [
            Avatar(s.user?.name ?? '?', size: 52),
            const SizedBox(width: 14),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(s.user?.name ?? '', style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w800, fontSize: 17)),
                Text(s.user?.email ?? '', style: TextStyle(color: Colors.white.withValues(alpha: 0.7), fontSize: 12.5)),
                const SizedBox(height: 6),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                  decoration: BoxDecoration(color: Colors.white.withValues(alpha: 0.16), borderRadius: BorderRadius.circular(99)),
                  child: Text('${s.tenant?.name} · ${s.tenant?.roleName.replaceAll('_', ' ')}', style: const TextStyle(color: Colors.white, fontSize: 11.5, fontWeight: FontWeight.w600)),
                ),
              ]),
            ),
            const Icon(Icons.chevron_right_rounded, color: Colors.white70),
          ]),
        ),
        for (final (title, items) in _groups) ...[
          SectionTitle(title),
          GridView.count(
            crossAxisCount: 2,
            shrinkWrap: true,
            physics: const NeverScrollableScrollPhysics(),
            mainAxisSpacing: 10,
            crossAxisSpacing: 10,
            childAspectRatio: 1.45,
            children: [
              for (final (i, it) in items.where((it) => it.perm == null || s.can(it.perm!)).indexed)
                Reveal(
                  index: i,
                  child: VpCard(
                    onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => it.page())),
                    padding: const EdgeInsets.all(14),
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      IconBadge(it.icon, color: it.color, size: 38),
                      const Spacer(),
                      Text(it.label, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 14.5)),
                      const SizedBox(height: 2),
                      Text(it.caption, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 11.5, color: VpColors.ink500)),
                    ]),
                  ),
                ),
            ],
          ),
        ],
        const SizedBox(height: 24),
        OutlinedButton.icon(
          onPressed: () => confirmSignOut(context),
          icon: const Icon(Icons.logout_rounded),
          label: const Text('Sign out'),
          style: OutlinedButton.styleFrom(minimumSize: const Size.fromHeight(50), foregroundColor: VpColors.red),
        ),
        const SizedBox(height: 14),
        Center(child: AppVersion(builder: (_, v) => Text('VoxPilot for mobile · v$v', style: const TextStyle(color: VpColors.ink400, fontSize: 12)))),
      ]),
    );
  }
}
