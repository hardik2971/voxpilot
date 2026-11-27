import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../core/format.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/common.dart';
import '../../widgets/loaders.dart';

class NotificationsScreen extends StatefulWidget {
  const NotificationsScreen({super.key});
  @override
  State<NotificationsScreen> createState() => _NotificationsScreenState();
}

class _NotificationsScreenState extends State<NotificationsScreen> {
  final _loader = GlobalKey<LoaderState<Map<String, dynamic>>>();

  @override
  Widget build(BuildContext context) {
    final api = context.read<Session>().api;
    return Scaffold(
      appBar: AppBar(
        title: const Text('Notifications'),
        actions: [
          TextButton(
            onPressed: () async {
              try {
                await api.post('/notifications/read', {});
                _loader.currentState?.reload();
              } catch (e) {
                if (context.mounted) context.toast(errorText(e), error: true);
              }
            },
            child: const Text('Mark all read'),
          ),
        ],
      ),
      body: Loader<Map<String, dynamic>>(
        key: _loader,
        load: () async => (await api.get('/notifications') as Map).cast<String, dynamic>(),
        builder: (context, d, reload) {
          final items = ((d['items'] as List?) ?? const []).cast<Map<String, dynamic>>();
          final ann = ((d['announcements'] as List?) ?? const []).cast<Map<String, dynamic>>();
          if (items.isEmpty && ann.isEmpty) {
            return ListView(children: const [SizedBox(height: 80), EmptyView(icon: Icons.notifications_off_rounded, title: 'You’re all caught up', message: 'Low credits, finished campaigns and other alerts appear here.')]);
          }
          return ListView(padding: const EdgeInsets.fromLTRB(16, 4, 16, 40), children: [
            for (final a in ann)
              Padding(
                padding: const EdgeInsets.only(bottom: 10),
                child: VpCard(
                  gradient: VpColors.heroGradient,
                  child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    const Icon(Icons.campaign_rounded, color: Colors.white),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        Text('${a['title']}', style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w700)),
                        const SizedBox(height: 4),
                        Text('${a['body']}', style: TextStyle(color: Colors.white.withValues(alpha: 0.8), height: 1.4)),
                      ]),
                    ),
                  ]),
                ),
              ),
            for (final (i, n) in items.indexed)
              Padding(
                padding: const EdgeInsets.only(bottom: 10),
                child: Reveal(
                  index: i,
                  child: VpCard(
                    color: n['readAt'] == null ? context.colors.primary.withValues(alpha: context.isDark ? 0.12 : 0.05) : null,
                    onTap: n['readAt'] != null
                        ? null
                        : () async {
                            await api.post('/notifications/read', {'ids': [n['id']]});
                            reload();
                          },
                    child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      IconBadge(
                        switch (n['level']) { 'warning' => Icons.warning_amber_rounded, 'error' || 'critical' => Icons.error_outline_rounded, 'success' => Icons.check_circle_outline_rounded, _ => Icons.notifications_rounded },
                        color: switch (n['level']) { 'warning' => VpColors.amber, 'error' || 'critical' => VpColors.red, 'success' => VpColors.green, _ => VpColors.brand600 },
                        size: 40,
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                          Row(children: [
                            Expanded(child: Text('${n['title']}', style: TextStyle(fontWeight: n['readAt'] == null ? FontWeight.w800 : FontWeight.w600))),
                            if (n['readAt'] == null) Container(width: 8, height: 8, decoration: const BoxDecoration(color: VpColors.brand600, shape: BoxShape.circle)),
                          ]),
                          if (n['body'] != null) ...[const SizedBox(height: 3), Text('${n['body']}', style: const TextStyle(color: VpColors.ink500, height: 1.4))],
                          const SizedBox(height: 4),
                          Text(fmtRelative(n['createdAt']), style: const TextStyle(fontSize: 11.5, color: VpColors.ink400)),
                        ]),
                      ),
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
