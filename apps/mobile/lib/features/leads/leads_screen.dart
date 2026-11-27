import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';

import '../../core/format.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/common.dart';
import '../../widgets/loaders.dart';
import '../contacts/contacts_screen.dart';

/// Leads & CRM: pipeline by stage, upcoming appointments and follow-up tasks.
class LeadsScreen extends StatelessWidget {
  const LeadsScreen({super.key});
  @override
  Widget build(BuildContext context) => DefaultTabController(
        length: 3,
        child: Scaffold(
          appBar: AppBar(
            title: const Text('Leads & CRM'),
            bottom: const TabBar(
              dividerColor: Colors.transparent,
              indicatorSize: TabBarIndicatorSize.label,
              labelStyle: TextStyle(fontWeight: FontWeight.w700),
              tabs: [Tab(text: 'Pipeline'), Tab(text: 'Appointments'), Tab(text: 'Tasks')],
            ),
          ),
          body: const TabBarView(children: [_Pipeline(), _Appointments(), _Tasks()]),
        ),
      );
}

class _Pipeline extends StatefulWidget {
  const _Pipeline();
  @override
  State<_Pipeline> createState() => _PipelineState();
}

class _PipelineState extends State<_Pipeline> with AutomaticKeepAliveClientMixin {
  String? _temp;
  int _stage = 0;
  final _loader = GlobalKey<LoaderState<Map<String, dynamic>>>();
  @override
  bool get wantKeepAlive => true;

  Future<void> _move(Map<String, dynamic> lead) async {
    final s = context.read<Session>();
    final picked = await showModalBottomSheet<String>(
      context: context,
      builder: (ctx) => SafeArea(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Padding(padding: const EdgeInsets.only(bottom: 8), child: Text('Move ${contactName(lead)} to…', style: ctx.text.titleMedium)),
          for (final st in leadStages)
            ListTile(
              leading: Icon(_stageIcon(st), color: VpColors.brand600),
              title: Text(humanize(st)),
              onTap: () => Navigator.pop(ctx, st),
            ),
        ]),
      ),
    );
    if (picked == null) return;
    try {
      await s.api.post('/leads/${lead['id']}/stage', {'stage': picked});
      HapticFeedback.mediumImpact();
      if (mounted) context.toast('Moved to ${humanize(picked)}');
      _loader.currentState?.reload();
    } catch (e) {
      if (mounted) context.toast(errorText(e), error: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    final s = context.read<Session>();
    return Loader<Map<String, dynamic>>(
      key: _loader,
      load: () async => (await s.api.get('/leads/pipeline', {'limit': 50, 'temperature': _temp}) as Map).cast<String, dynamic>(),
      builder: (context, data, reload) {
        final stages = ((data['stages'] as List?) ?? const []).cast<Map<String, dynamic>>();
        final sum = (data['summary'] as Map?)?.cast<String, dynamic>() ?? const {};
        final stage = stages.isEmpty ? null : stages[_stage.clamp(0, stages.length - 1)];
        final items = ((stage?['items'] as List?) ?? const []).cast<Map<String, dynamic>>();
        return ListView(padding: const EdgeInsets.fromLTRB(16, 12, 16, 110), children: [
          Row(children: [
            _tempCard('hot', 'Hot', sum['hot'], VpColors.red, Icons.local_fire_department_rounded),
            const SizedBox(width: 8),
            _tempCard('warm', 'Warm', sum['warm'], VpColors.amber, Icons.wb_sunny_rounded),
            const SizedBox(width: 8),
            _tempCard('cold', 'Cold', sum['cold'], VpColors.blue, Icons.ac_unit_rounded),
          ]),
          const SizedBox(height: 10),
          Text('Average lead score ${asNum(sum['avgScore'])?.round() ?? '—'}${_temp != null ? ' · showing ${humanize(_temp)} leads' : ''}', style: const TextStyle(color: VpColors.ink500, fontSize: 12.5)),
          const SizedBox(height: 14),
          SizedBox(
            height: 74,
            child: ListView.separated(
              scrollDirection: Axis.horizontal,
              itemCount: stages.length,
              separatorBuilder: (_, _) => const SizedBox(width: 8),
              itemBuilder: (_, i) {
                final st = stages[i];
                final sel = i == _stage;
                return GestureDetector(
                  onTap: () => setState(() => _stage = i),
                  child: AnimatedContainer(
                    duration: const Duration(milliseconds: 250),
                    width: 108,
                    padding: const EdgeInsets.all(12),
                    decoration: BoxDecoration(
                      gradient: sel ? VpColors.heroGradient : null,
                      color: sel ? null : context.colors.surface,
                      borderRadius: BorderRadius.circular(16),
                      border: sel ? null : Border.all(color: context.colors.outlineVariant),
                    ),
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Row(children: [
                        Icon(_stageIcon('${st['stage']}'), size: 15, color: sel ? Colors.white : VpColors.brand600),
                        const Spacer(),
                        Text('${st['count']}', style: TextStyle(fontWeight: FontWeight.w800, fontSize: 16, color: sel ? Colors.white : context.colors.onSurface)),
                      ]),
                      const Spacer(),
                      Text(humanize('${st['stage']}'), style: TextStyle(fontWeight: FontWeight.w600, fontSize: 12.5, color: sel ? Colors.white : VpColors.ink500)),
                    ]),
                  ),
                );
              },
            ),
          ),
          const SizedBox(height: 14),
          if (items.isEmpty)
            const Padding(padding: EdgeInsets.only(top: 30), child: EmptyView(icon: Icons.inbox_rounded, title: 'No leads in this stage'))
          else
            for (final (i, l) in items.indexed)
              Padding(
                padding: const EdgeInsets.only(bottom: 10),
                child: Reveal(
                  key: ValueKey('${stage?['stage']}-${l['id']}'),
                  index: i,
                  child: _LeadCard(lead: l, onMove: s.can('leads.manage') ? () => _move(l) : null, onOpen: () async {
                    await openContact(context, l['id'] as String);
                    reload();
                  }),
                ),
              ),
        ]);
      },
    );
  }

  Widget _tempCard(String key, String label, Object? n, Color c, IconData icon) {
    final sel = _temp == key;
    return Expanded(
      child: VpCard(
        onTap: () {
          setState(() => _temp = sel ? null : key);
          _loader.currentState?.reload();
        },
        color: sel ? c.withValues(alpha: 0.1) : null,
        padding: const EdgeInsets.all(12),
        child: Row(children: [
          Icon(icon, color: c, size: 20),
          const SizedBox(width: 8),
          Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(fmtInt(asNum(n) ?? 0), style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 17)),
            Text(label, style: const TextStyle(fontSize: 11.5, color: VpColors.ink500)),
          ]),
        ]),
      ),
    );
  }
}

IconData _stageIcon(String s) => switch (s) {
      'new' => Icons.fiber_new_rounded,
      'contacted' => Icons.phone_callback_rounded,
      'qualified' => Icons.verified_rounded,
      'appointment' => Icons.event_available_rounded,
      'converted' => Icons.emoji_events_rounded,
      'lost' => Icons.do_not_disturb_on_rounded,
      _ => Icons.circle_outlined,
    };

class _LeadCard extends StatelessWidget {
  const _LeadCard({required this.lead, required this.onOpen, this.onMove});
  final Map<String, dynamic> lead;
  final VoidCallback onOpen;
  final VoidCallback? onMove;
  @override
  Widget build(BuildContext context) {
    final name = contactName(lead);
    final score = asNum(lead['leadScore']);
    final tone = toneFor(lead['leadTemperature'] as String?);
    return VpCard(
      onTap: onOpen,
      padding: const EdgeInsets.fromLTRB(14, 12, 6, 12),
      child: Row(children: [
        SizedBox(
          width: 46,
          height: 46,
          child: Stack(alignment: Alignment.center, children: [
            CircularProgressIndicator(value: (score ?? 0) / 100, strokeWidth: 4, backgroundColor: context.colors.outlineVariant, color: tone.fg, strokeCap: StrokeCap.round),
            Text(score == null ? '—' : '${score.round()}', style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 13)),
          ]),
        ),
        const SizedBox(width: 12),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(name, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 15)),
            const SizedBox(height: 2),
            Text([lead['company'], lead['phone']].whereType<String>().join(' · '), maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 12.5, color: VpColors.ink500)),
            const SizedBox(height: 4),
            Text('Last call ${fmtRelative(lead['lastCalledAt'])}', style: const TextStyle(fontSize: 11.5, color: VpColors.ink400)),
          ]),
        ),
        if (lead['leadTemperature'] != null) StatusPill(lead['leadTemperature'] as String),
        if (onMove != null) IconButton(onPressed: onMove, icon: const Icon(Icons.more_vert_rounded), tooltip: 'Move stage'),
      ]),
    );
  }
}

class _Appointments extends StatelessWidget {
  const _Appointments();
  @override
  Widget build(BuildContext context) {
    final s = context.read<Session>();
    return Loader<List<Map<String, dynamic>>>(
      load: () async => (((await s.api.get('/appointments', {'from': DateTime.now().subtract(const Duration(days: 1)).toUtc().toIso8601String()})) as Map)['items'] as List? ?? const [])
          .cast<Map<String, dynamic>>(),
      builder: (context, items, reload) {
        if (items.isEmpty) {
          return ListView(children: const [SizedBox(height: 80), EmptyView(icon: Icons.event_busy_rounded, title: 'No upcoming appointments', message: 'Agents book meetings here during calls.')]);
        }
        String? lastDay;
        return ListView(padding: const EdgeInsets.fromLTRB(16, 8, 16, 110), children: [
          for (final a in items) ...[
            if (fmtDate(a['startsAt']) != lastDay) ...[
              Padding(padding: const EdgeInsets.fromLTRB(4, 14, 4, 8), child: Text(lastDay = fmtDate(a['startsAt']), style: const TextStyle(fontWeight: FontWeight.w700, color: VpColors.ink500))),
            ],
            Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: VpCard(
                onTap: a['contactId'] == null ? null : () => openContact(context, a['contactId'] as String),
                padding: const EdgeInsets.all(14),
                child: Row(children: [
                  Container(width: 4, height: 44, decoration: BoxDecoration(color: toneFor(a['status'] as String?).fg, borderRadius: BorderRadius.circular(4))),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Text('${a['title']}', style: const TextStyle(fontWeight: FontWeight.w700)),
                      const SizedBox(height: 2),
                      Text('${fullName(((a['contact'] as Map?) ?? const {}).cast<String, dynamic>())} · ${a['durationMin'] ?? 30} min', style: const TextStyle(fontSize: 12.5, color: VpColors.ink500)),
                    ]),
                  ),
                  Column(crossAxisAlignment: CrossAxisAlignment.end, children: [
                    Text(TimeOfDay.fromDateTime(parseDate(a['startsAt']) ?? DateTime.now()).format(context), style: const TextStyle(fontWeight: FontWeight.w800)),
                    const SizedBox(height: 4),
                    StatusPill(a['status'] as String?),
                  ]),
                ]),
              ),
            ),
          ],
        ]);
      },
    );
  }
}

class _Tasks extends StatefulWidget {
  const _Tasks();
  @override
  State<_Tasks> createState() => _TasksState();
}

class _TasksState extends State<_Tasks> {
  String _status = 'open';
  final _loader = GlobalKey<LoaderState<List<Map<String, dynamic>>>>();

  @override
  Widget build(BuildContext context) {
    final s = context.read<Session>();
    return Column(children: [
      Padding(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 4),
        child: SegmentedButton<String>(
          segments: const [ButtonSegment(value: 'open', label: Text('Open')), ButtonSegment(value: 'done', label: Text('Done')), ButtonSegment(value: 'all', label: Text('All'))],
          selected: {_status},
          onSelectionChanged: (v) {
            setState(() => _status = v.first);
            _loader.currentState?.reload();
          },
        ),
      ),
      Expanded(
        child: Loader<List<Map<String, dynamic>>>(
          key: _loader,
          load: () async => (((await s.api.get('/tasks', {'status': _status})) as Map)['items'] as List? ?? const []).cast<Map<String, dynamic>>(),
          builder: (context, items, reload) {
            if (items.isEmpty) return ListView(children: const [SizedBox(height: 60), EmptyView(icon: Icons.task_alt_rounded, title: 'All caught up', message: 'Callbacks and follow-ups created by your agents show up here.')]);
            return ListView.separated(
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 110),
              itemCount: items.length,
              separatorBuilder: (_, _) => const SizedBox(height: 8),
              itemBuilder: (_, i) {
                final t = items[i];
                final done = t['status'] == 'done';
                final due = parseDate(t['dueAt']);
                final overdue = !done && due != null && due.isBefore(DateTime.now());
                return VpCard(
                  padding: const EdgeInsets.fromLTRB(4, 4, 12, 4),
                  onTap: t['contactId'] == null ? null : () => openContact(context, t['contactId'] as String),
                  child: Row(children: [
                    Checkbox(
                      value: done,
                      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(6)),
                      onChanged: !s.can('leads.manage')
                          ? null
                          : (v) async {
                              try {
                                await s.api.patch('/tasks/${t['id']}', {'status': v == true ? 'done' : 'open'});
                                HapticFeedback.lightImpact();
                                reload();
                              } catch (e) {
                                if (context.mounted) context.toast(errorText(e), error: true);
                              }
                            },
                    ),
                    Expanded(
                      child: Padding(
                        padding: const EdgeInsets.symmetric(vertical: 10),
                        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                          Text('${t['title']}', style: TextStyle(fontWeight: FontWeight.w600, decoration: done ? TextDecoration.lineThrough : null)),
                          const SizedBox(height: 2),
                          Text(
                            [if (t['contact'] != null) fullName((t['contact'] as Map).cast<String, dynamic>()), humanize(t['type'] as String?), if (due != null) 'Due ${fmtRelative(t['dueAt'])}'].join(' · '),
                            style: TextStyle(fontSize: 12.5, color: overdue ? VpColors.red : VpColors.ink500),
                          ),
                        ]),
                      ),
                    ),
                  ]),
                );
              },
            );
          },
        ),
      ),
    ]);
  }
}
