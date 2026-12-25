import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';

import '../../core/api.dart';
import '../../core/format.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/common.dart';
import '../../widgets/loaders.dart';
import '../../core/web_links.dart';
import '../knowledge/add_knowledge.dart';

List<Map<String, dynamic>> _items(Object? r, [String key = 'items']) => r is Map ? ((r[key] as List?) ?? const []).cast<Map<String, dynamic>>() : const [];

String _bytes(num? b) {
  final n = (b ?? 0).toDouble();
  if (n < 1024) return '${n.round()} B';
  if (n < 1024 * 1024) return '${(n / 1024).toStringAsFixed(0)} KB';
  if (n < 1024 * 1024 * 1024) return '${(n / 1024 / 1024).toStringAsFixed(1)} MB';
  return '${(n / 1024 / 1024 / 1024).toStringAsFixed(2)} GB';
}

// ------------------------------------------------------------------ Knowledge base
class KnowledgeScreen extends StatelessWidget {
  const KnowledgeScreen({super.key});
  @override
  Widget build(BuildContext context) {
    final api = context.read<Session>().api;
    final manage = context.read<Session>().can('knowledge.manage');
    return Scaffold(
      appBar: AppBar(title: const Text('Knowledge base')),
      body: Loader<Map<String, dynamic>>(
        load: () async => (await api.get('/knowledge/sources') as Map).cast<String, dynamic>(),
        builder: (context, d, reload) {
          final items = _items(d);
          final st = (d['storage'] as Map?)?.cast<String, dynamic>() ?? const {};
          final used = asNum(st['usedBytes']) ?? 0, limit = asNum(st['limitBytes']) ?? 0;
          return ListView(padding: const EdgeInsets.fromLTRB(16, 4, 16, 40), children: [
            VpCard(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Row(children: [
                  const IconBadge(Icons.cloud_rounded, color: Color(0xFF0E7490), size: 40),
                  const SizedBox(width: 12),
                  Expanded(child: Text('${_bytes(used)} of ${limit > 0 ? _bytes(limit) : 'unlimited'} used', style: const TextStyle(fontWeight: FontWeight.w700))),
                  Text('${items.length} sources', style: const TextStyle(color: VpColors.ink500)),
                ]),
                if (limit > 0) ...[
                  const SizedBox(height: 12),
                  ClipRRect(borderRadius: BorderRadius.circular(99), child: LinearProgressIndicator(value: (used / limit).clamp(0, 1).toDouble(), minHeight: 7, color: const Color(0xFF0E7490), backgroundColor: context.colors.outlineVariant)),
                ],
              ]),
            ),
            const SizedBox(height: 12),
            if (manage)
              FilledButton.icon(
                onPressed: () async {
                  if (await addKnowledge(context)) reload();
                },
                icon: const Icon(Icons.add_rounded),
                label: const Text('Add knowledge'),
                style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(48)),
              ),
            const Padding(padding: EdgeInsets.fromLTRB(4, 10, 4, 12), child: Text('Agents answer only from sources marked Ready. Pull down to refresh the status.', style: TextStyle(color: VpColors.ink500, fontSize: 12.5))),
            if (items.isEmpty) const EmptyView(icon: Icons.menu_book_rounded, title: 'No knowledge yet'),
            for (final (i, k) in items.indexed)
              Padding(
                padding: const EdgeInsets.only(bottom: 10),
                child: Reveal(
                  index: i,
                  child: VpCard(
                    padding: const EdgeInsets.all(14),
                    child: Row(children: [
                      IconBadge(
                        switch (k['type']) { 'url' || 'website' => Icons.public_rounded, 'text' => Icons.notes_rounded, _ => Icons.description_rounded },
                        color: const Color(0xFF0E7490),
                        size: 42,
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                          Text('${k['name']}', maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w700)),
                          const SizedBox(height: 2),
                          Text(
                            [humanize(k['type'] as String?), '${fmtInt(asNum(k['chunkCount']) ?? 0)} chunks', if (k['sizeBytes'] != null) _bytes(asNum(k['sizeBytes']))].join(' · '),
                            style: const TextStyle(fontSize: 12, color: VpColors.ink500),
                          ),
                          if (((k['usedByAgents'] as List?) ?? const []).isNotEmpty)
                            Text('Used by ${(k['usedByAgents'] as List).join(', ')}', maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 11.5, color: VpColors.brand600)),
                          if (k['error'] != null) Text('${k['error']}', maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 11.5, color: VpColors.red)),
                        ]),
                      ),
                      StatusPill(k['status'] == 'ready' ? 'active' : k['status'] as String?, label: humanize(k['status'] as String?)),
                    ]),
                  ),
                ),
              ),
          ]);
        },
      ),
    );
  }
}

// ------------------------------------------------------------------ Website widgets
class WidgetsScreen extends StatelessWidget {
  const WidgetsScreen({super.key});
  @override
  Widget build(BuildContext context) {
    final api = context.read<Session>().api;
    return Scaffold(
      appBar: AppBar(title: const Text('Website widget')),
      body: Loader<List<Map<String, dynamic>>>(
        load: () async => _items(await api.get('/widgets')),
        builder: (context, items, reload) {
          if (items.isEmpty) {
            return ListView(children: const [SizedBox(height: 60), EmptyView(icon: Icons.language_rounded, title: 'No widgets yet', message: 'Create a widget on the website to let visitors talk to your agent from any page.')]);
          }
          return ListView.separated(
            padding: const EdgeInsets.fromLTRB(16, 4, 16, 40),
            itemCount: items.length,
            separatorBuilder: (_, _) => const SizedBox(height: 12),
            itemBuilder: (_, i) {
              final w = items[i];
              final color = Color(int.tryParse('FF${'${(w['appearance'] as Map?)?['primaryColor'] ?? '#6D28D9'}'.substring(1)}', radix: 16) ?? 0xFF6D28D9);
              final stats = (w['stats'] as Map?)?.cast<String, dynamic>() ?? const {};
              final domains = ((w['allowedDomains'] as List?) ?? const []).map((e) => '$e').toList();
              final snippet = '<script src="${api.baseUrl}/widget.js" data-key="${w['publicKey']}" async></script>';
              return VpCard(
                padding: const EdgeInsets.all(16),
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Row(children: [
                    Container(width: 44, height: 44, decoration: BoxDecoration(color: color, borderRadius: BorderRadius.circular(14)), child: const Icon(Icons.mic_rounded, color: Colors.white)),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        Text('${w['name']}', style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 15)),
                        Text('${w['agentName'] ?? 'Agent removed'}', style: const TextStyle(fontSize: 12.5, color: VpColors.ink500)),
                      ]),
                    ),
                    StatusPill(w['isActive'] == true ? 'active' : 'archived', label: w['isActive'] == true ? 'Active' : 'Off', dot: w['isActive'] == true),
                  ]),
                  const SizedBox(height: 14),
                  Row(children: [
                    _stat(fmtInt(asNum(stats['last30']) ?? 0), 'chats · 30d'),
                    _stat(fmtInt(asNum(stats['qualified30']) ?? 0), 'qualified'),
                    _stat(fmtInt(asNum(w['conversationCount']) ?? 0), 'all-time'),
                  ]),
                  const SizedBox(height: 12),
                  Wrap(spacing: 6, runSpacing: 6, children: [
                    if (domains.isEmpty) const StatusPill('pending', label: '⚠ Any website can embed'),
                    for (final d in domains.take(3)) StatusPill('info', label: d),
                    if (((w['warnings'] as List?) ?? const []).contains('agent_unpublished')) const StatusPill('failed', label: 'Agent not published'),
                  ]),
                  const SizedBox(height: 12),
                  OutlinedButton.icon(
                    onPressed: () {
                      Clipboard.setData(ClipboardData(text: snippet));
                      context.toast('Embed snippet copied');
                    },
                    icon: const Icon(Icons.code_rounded, size: 18),
                    label: const Text('Copy embed snippet'),
                  ),
                ]),
              );
            },
          );
        },
      ),
    );
  }

  Widget _stat(String v, String l) => Expanded(
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(v, style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 17)),
          Text(l, style: const TextStyle(fontSize: 11.5, color: VpColors.ink500)),
        ]),
      );
}

// ------------------------------------------------------------------ Phone numbers
class NumbersScreen extends StatelessWidget {
  const NumbersScreen({super.key});
  @override
  Widget build(BuildContext context) {
    final api = context.read<Session>().api;
    return Scaffold(
      appBar: AppBar(title: const Text('Phone numbers')),
      body: Loader<Map<String, dynamic>>(
        load: () async => (await api.get('/phone-numbers') as Map).cast<String, dynamic>(),
        builder: (context, d, reload) {
          final items = _items(d);
          if (items.isEmpty) {
            return ListView(children: const [SizedBox(height: 60), EmptyView(icon: Icons.dialpad_rounded, title: 'No phone numbers', message: 'Buy or connect numbers on the website to call out and receive calls.')]);
          }
          return ListView(padding: const EdgeInsets.fromLTRB(16, 4, 16, 40), children: [
            if (d['simulated'] == true)
              const Padding(padding: EdgeInsets.only(bottom: 12), child: VpCard(child: Text('Telephony is in simulation mode — calls are simulated, not placed.', style: TextStyle(color: Color(0xFF92400E))))),
            for (final n in items)
              Padding(
                padding: const EdgeInsets.only(bottom: 10),
                child: VpCard(
                  padding: const EdgeInsets.all(14),
                  child: Row(children: [
                    const IconBadge(Icons.sim_card_rounded, color: Color(0xFF0F766E), size: 44),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        Text('${n['numberE164']}', style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 16, letterSpacing: 0.3)),
                        Text([n['friendlyName'], n['country'], humanize(n['provider'] as String?)].whereType<String>().join(' · '), style: const TextStyle(fontSize: 12, color: VpColors.ink500)),
                        const SizedBox(height: 4),
                        Text(n['inboundAgentName'] != null ? 'Inbound → ${n['inboundAgentName']}' : 'No inbound agent', style: TextStyle(fontSize: 12, color: n['inboundAgentName'] != null ? VpColors.brand600 : VpColors.ink400, fontWeight: FontWeight.w600)),
                      ]),
                    ),
                    StatusPill(n['status'] as String?),
                  ]),
                ),
              ),
          ]);
        },
      ),
    );
  }
}

// ------------------------------------------------------------------ Billing & credits
class BillingScreen extends StatelessWidget {
  const BillingScreen({super.key});
  @override
  Widget build(BuildContext context) {
    final api = context.read<Session>().api;
    return Scaffold(
      appBar: AppBar(title: const Text('Billing & credits')),
      body: Loader<(Map<String, dynamic>, List<Map<String, dynamic>>)>(
        load: () async {
          final s = (await api.get('/billing/summary') as Map).cast<String, dynamic>();
          List<Map<String, dynamic>> ledger = const [];
          try {
            ledger = _items(await api.get('/billing/ledger', {'pageSize': 20}));
          } catch (_) {}
          return (s, ledger);
        },
        builder: (context, data, reload) {
          final (s, ledger) = data;
          final credits = (s['credits'] as Map?)?.cast<String, dynamic>() ?? const {};
          final plan = (s['plan'] as Map?)?.cast<String, dynamic>();
          final sub = (s['subscription'] as Map?)?.cast<String, dynamic>();
          final usage = (s['usage'] as Map?)?.cast<String, dynamic>() ?? const {};
          return ListView(padding: const EdgeInsets.fromLTRB(16, 4, 16, 40), children: [
            VpCard(
              gradient: const LinearGradient(colors: [VpColors.ink900, VpColors.brand800], begin: Alignment.topLeft, end: Alignment.bottomRight),
              padding: const EdgeInsets.all(20),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Row(children: [
                  const Icon(Icons.bolt_rounded, color: Color(0xFFFDE68A)),
                  const SizedBox(width: 6),
                  Text('Available credits', style: TextStyle(color: Colors.white.withValues(alpha: 0.75))),
                  const Spacer(),
                  if (plan != null)
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                      decoration: BoxDecoration(color: Colors.white.withValues(alpha: 0.14), borderRadius: BorderRadius.circular(99)),
                      child: Text('${plan['name']}'.toUpperCase(), style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w800, fontSize: 11.5, letterSpacing: 0.6)),
                    ),
                ]),
                const SizedBox(height: 8),
                TweenAnimationBuilder<double>(
                  tween: Tween(begin: 0, end: (asNum(credits['available']) ?? 0).toDouble()),
                  duration: const Duration(milliseconds: 900),
                  curve: Curves.easeOutCubic,
                  builder: (_, v, _) => Text(fmtInt(v.round()), style: const TextStyle(color: Colors.white, fontSize: 38, fontWeight: FontWeight.w800, letterSpacing: -1)),
                ),
                const SizedBox(height: 4),
                Text('1 credit ≈ 1 call minute · ${fmtInt(asNum(credits['reserved']) ?? 0)} reserved for live calls', style: TextStyle(color: Colors.white.withValues(alpha: 0.6), fontSize: 12.5)),
                const SizedBox(height: 14),
                Row(children: [
                  _w('This month', fmtInt(asNum(s['consumedThisMonth']) ?? 0)),
                  _w('Lifetime', fmtInt(asNum(credits['lifetimeConsumed']) ?? 0)),
                  _w(sub == null ? 'Status' : (sub['prepaid'] == true ? 'Paid until' : sub['cancelAtPeriodEnd'] == true ? 'Ends' : 'Renews'), sub == null ? humanize(s['tenantStatus'] as String?) : fmtDate(sub['currentPeriodEnd'])),
                ]),
              ]),
            ),
            if (context.read<Session>().can('billing.manage')) ...[
              const SizedBox(height: 12),
              FilledButton.icon(
                onPressed: () => openOnWeb(context, '/app/billing'),
                icon: const Icon(Icons.add_card_rounded),
                label: const Text('Buy credits or change plan'),
                style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(48)),
              ),
              const Padding(padding: EdgeInsets.fromLTRB(4, 8, 4, 0), child: Text('Opens secure checkout on the VoxPilot website. Pull down here to refresh your balance afterwards.', style: TextStyle(color: VpColors.ink500, fontSize: 12))),
            ],
            if (usage.isNotEmpty) ...[
              SectionTitle('Plan usage'),
              VpCard(
                child: Column(children: [
                  for (final e in usage.entries)
                    if (e.value is Map) _usageRow(context, humanize(e.key.replaceAllMapped(RegExp(r'[A-Z]'), (m) => ' ${m[0]!.toLowerCase()}')), (e.value as Map).cast<String, dynamic>()),
                ]),
              ),
            ],
            if (ledger.isNotEmpty) ...[
              SectionTitle('Recent activity'),
              VpCard(
                padding: const EdgeInsets.symmetric(vertical: 4),
                child: Column(children: [
                  for (final l in ledger)
                    ListTile(
                      dense: true,
                      leading: Icon((asNum(l['amount']) ?? 0) >= 0 ? Icons.add_circle_rounded : Icons.remove_circle_outline_rounded, color: (asNum(l['amount']) ?? 0) >= 0 ? VpColors.green : VpColors.ink400),
                      title: Text('${l['description'] ?? humanize(l['type'] as String?)}', maxLines: 1, overflow: TextOverflow.ellipsis),
                      subtitle: Text(fmtDateTime(l['createdAt'])),
                      trailing: Text('${(asNum(l['amount']) ?? 0) > 0 ? '+' : ''}${fmtInt(asNum(l['amount']))}', style: TextStyle(fontWeight: FontWeight.w700, color: (asNum(l['amount']) ?? 0) >= 0 ? VpColors.green : null)),
                    ),
                ]),
              ),
            ],
          ]);
        },
      ),
    );
  }

  Widget _w(String l, String v) => Expanded(
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(l, style: TextStyle(color: Colors.white.withValues(alpha: 0.55), fontSize: 11.5)),
          Text(v, style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w700)),
        ]),
      );

  Widget _usageRow(BuildContext context, String label, Map<String, dynamic> u) {
    final used = asNum(u['used']) ?? 0, limit = asNum(u['limit']) ?? -1;
    final unlimited = limit < 0;
    final p = unlimited || limit == 0 ? 0.0 : (used / limit).clamp(0, 1).toDouble();
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 8),
      child: Column(children: [
        Row(children: [
          Expanded(child: Text(label, style: const TextStyle(fontWeight: FontWeight.w600))),
          Text(unlimited ? '${fmtInt(used)} · unlimited' : '${fmtInt(used)} / ${fmtInt(limit)}', style: const TextStyle(color: VpColors.ink500, fontSize: 12.5)),
        ]),
        const SizedBox(height: 6),
        ClipRRect(
          borderRadius: BorderRadius.circular(99),
          child: LinearProgressIndicator(value: unlimited ? 0 : p, minHeight: 6, backgroundColor: context.colors.outlineVariant, color: p > 0.9 ? VpColors.red : (p > 0.7 ? VpColors.amber : VpColors.brand500)),
        ),
      ]),
    );
  }
}

// ------------------------------------------------------------------ Team
class TeamScreen extends StatelessWidget {
  const TeamScreen({super.key});
  @override
  Widget build(BuildContext context) {
    final s = context.read<Session>();
    return Scaffold(
      appBar: AppBar(title: const Text('Team')),
      body: Loader<Map<String, dynamic>>(
        load: () async => (await s.api.get('/tenants/current/members') as Map).cast<String, dynamic>(),
        builder: (context, d, reload) {
          final members = _items(d, 'members');
          final invites = _items(d, 'invitations');
          // Seat usage from the API (the server enforces it; this only explains it).
          final seats = (d['seats'] as Map?)?.cast<String, dynamic>();
          final limit = (seats?['limit'] as num?)?.toInt() ?? -1;
          final used = (seats?['used'] as num?)?.toInt() ?? members.where((m) => m['status'] == 'active').length;
          final pending = (seats?['pending'] as num?)?.toInt() ?? 0;
          final available = (seats?['available'] as num?)?.toInt();
          final overLimit = seats?['overLimit'] == true;
          final planName = seats?['planName'] as String? ?? 'current';
          final full = seats != null && available != null && available <= 0;
          final seatLine = limit < 0
              ? '$used active · unlimited seats'
              : '$used of $limit seats used${pending > 0 ? ' · $pending held by invitation${pending == 1 ? '' : 's'}' : ''}';
          return Stack(children: [
            ListView(padding: const EdgeInsets.fromLTRB(16, 4, 16, 100), children: [
            if (overLimit || (full && s.can('members.manage')))
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: VpCard(
                  color: VpColors.amber.withValues(alpha: 0.12),
                  child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    const Icon(Icons.warning_amber_rounded, color: VpColors.amber),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Text(
                        overLimit
                            ? 'Your team is over the $planName plan limit of $limit. Everyone keeps access, but you can\'t invite or reactivate members until you remove ${used - limit} or upgrade.'
                            : 'All $limit seats on the $planName plan are taken${pending > 0 ? ' (including open invitations). Revoke an unused invitation on the web or upgrade' : '. Upgrade your plan'} to invite more teammates.',
                        style: const TextStyle(fontSize: 13.5),
                      ),
                    ),
                  ]),
                ),
              ),
            SectionTitle(seatLine, padding: const EdgeInsets.fromLTRB(4, 8, 4, 10)),
            VpCard(
              padding: const EdgeInsets.symmetric(vertical: 4),
              child: Column(children: [
                for (final (i, m) in members.indexed) ...[
                  if (i > 0) const Divider(indent: 70),
                  ListTile(
                    leading: Avatar('${m['name'] ?? m['email']}', size: 42),
                    title: Text('${m['name'] ?? m['email']}', style: const TextStyle(fontWeight: FontWeight.w600)),
                    subtitle: Text('${m['email']} · active ${fmtRelative(m['lastLoginAt'])}', maxLines: 1, overflow: TextOverflow.ellipsis),
                    trailing: StatusPill('info', label: '${m['customRoleName'] ?? humanize(m['role'] as String?)}'),
                  ),
                ],
              ]),
            ),
            if (invites.isNotEmpty) ...[
              SectionTitle('Pending invitations'),
              VpCard(
                padding: const EdgeInsets.symmetric(vertical: 4),
                child: Column(children: [
                  for (final inv in invites)
                    ListTile(
                      leading: const IconBadge(Icons.mail_outline_rounded, size: 40),
                      title: Text('${inv['email']}'),
                      subtitle: Text('${inv['customRoleName'] ?? humanize(inv['role'] as String?)} · expires ${fmtRelative(inv['expiresAt'])}'),
                    ),
                ]),
              ),
            ],
            ]),
            if (s.can('members.manage'))
              Positioned(
                right: 16,
                bottom: 16 + MediaQuery.of(context).padding.bottom,
                child: FloatingActionButton.extended(
                  onPressed: full
                      ? () => context.toast(overLimit ? 'Your team is over its seat limit.' : 'No seats left on the $planName plan.', error: true)
                      : () => _invite(context, reload),
                  backgroundColor: full ? context.colors.surfaceContainerHighest : null,
                  foregroundColor: full ? VpColors.ink500 : null,
                  icon: const Icon(Icons.person_add_rounded),
                  label: const Text('Invite'),
                ),
              ),
          ]);
        },
      ),
    );
  }

  Future<void> _invite(BuildContext context, Future<void> Function() reload) async {
    final email = TextEditingController();
    String role = 'campaign_manager';
    const roles = [('admin', 'Admin'), ('campaign_manager', 'Campaign manager'), ('agent_builder', 'Agent builder'), ('analyst', 'Analyst'), ('billing_manager', 'Billing manager'), ('readonly', 'Read-only')];
    await showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, set) => Padding(
          padding: EdgeInsets.fromLTRB(20, 0, 20, 20 + MediaQuery.of(ctx).viewInsets.bottom),
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Text('Invite a teammate', style: ctx.text.titleLarge),
            const SizedBox(height: 14),
            TextField(controller: email, keyboardType: TextInputType.emailAddress, autofocus: true, decoration: const InputDecoration(labelText: 'Email', prefixIcon: Icon(Icons.mail_outline_rounded))),
            const SizedBox(height: 12),
            DropdownButtonFormField<String>(
              initialValue: role,
              decoration: const InputDecoration(labelText: 'Role'),
              items: [for (final (v, l) in roles) DropdownMenuItem(value: v, child: Text(l))],
              onChanged: (v) => set(() => role = v ?? role),
            ),
            const SizedBox(height: 18),
            FilledButton(
              onPressed: () async {
                try {
                  await ctx.read<Session>().api.post('/tenants/current/invitations', {'email': email.text.trim(), 'role': role});
                  if (ctx.mounted) {
                    Navigator.pop(ctx);
                    context.toast('Invitation sent to ${email.text.trim()}');
                    reload();
                  }
                } on ApiException catch (e) {
                  if (ctx.mounted) ctx.toast(e.message, error: true);
                }
              },
              child: const Text('Send invitation'),
            ),
          ]),
        ),
      ),
    );
  }
}
