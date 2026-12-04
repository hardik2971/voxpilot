import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';

import '../../core/api.dart';
import '../../core/format.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/common.dart';
import '../../widgets/loaders.dart';
import '../calls/calls_screen.dart';
import 'campaign_create.dart';

void openCampaign(BuildContext context, String id) => Navigator.of(context).push(MaterialPageRoute(builder: (_) => CampaignDetailScreen(id: id)));

class CampaignsScreen extends StatefulWidget {
  const CampaignsScreen({super.key});
  @override
  State<CampaignsScreen> createState() => _CampaignsScreenState();
}

class _CampaignsScreenState extends State<CampaignsScreen> {
  final _list = GlobalKey<PagedListState<Map<String, dynamic>>>();

  Future<void> _create() async {
    final id = await Navigator.of(context).push<String>(MaterialPageRoute(fullscreenDialog: true, builder: (_) => const CampaignCreateScreen()));
    if (id == null || !mounted) return;
    _list.currentState?.refresh();
    openCampaign(context, id);
  }

  @override
  Widget build(BuildContext context) {
    final api = context.read<Session>().api;
    final manage = context.read<Session>().can('campaigns.manage');
    return Scaffold(
      appBar: AppBar(title: const Text('Campaigns')),
      floatingActionButton: manage ? FloatingActionButton.extended(onPressed: _create, icon: const Icon(Icons.add_rounded), label: const Text('New campaign')) : null,
      body: PagedList<Map<String, dynamic>>(
        key: _list,
        searchHint: 'Search campaigns',
        filters: const [
          (value: null, label: 'All'),
          (value: 'running', label: 'Running'),
          (value: 'scheduled', label: 'Scheduled'),
          (value: 'paused', label: 'Paused'),
          (value: 'completed', label: 'Completed'),
          (value: 'draft', label: 'Drafts'),
        ],
        fetch: (page, q, f) async => Paged.from(await api.get('/campaigns', {'page': page, 'pageSize': 20, 'q': q, 'status': f}) as Map<String, dynamic>, (j) => j),
        empty: EmptyView(
          icon: Icons.campaign_rounded,
          title: 'No campaigns yet',
          message: 'Pick an agent and who to call, and your AI starts dialing within your calling hours.',
          action: manage ? FilledButton.icon(onPressed: _create, icon: const Icon(Icons.add_rounded), label: const Text('New campaign')) : null,
        ),
        itemBuilder: (_, c, _, refresh) => CampaignTile(c, onChanged: refresh),
      ),
    );
  }
}

class CampaignTile extends StatelessWidget {
  const CampaignTile(this.c, {super.key, this.onChanged});
  final Map<String, dynamic> c;
  final VoidCallback? onChanged;
  @override
  Widget build(BuildContext context) {
    final st = (c['stats'] as Map?)?.cast<String, dynamic>() ?? const {};
    final progress = (asNum(st['progress']) ?? 0).toDouble().clamp(0.0, 1.0);
    final running = c['status'] == 'running';
    return VpCard(
      onTap: () async {
        await Navigator.of(context).push(MaterialPageRoute(builder: (_) => CampaignDetailScreen(id: c['id'] as String)));
        onChanged?.call();
      },
      padding: const EdgeInsets.all(16),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          IconBadge(Icons.campaign_rounded, color: running ? VpColors.green : VpColors.brand600, size: 40),
          const SizedBox(width: 12),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text('${c['name']}', maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 15.5)),
              Text('${c['agentName'] ?? 'No agent'} · ${humanize(c['goal'] as String? ?? c['type'] as String?)}', maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 12.5, color: VpColors.ink500)),
            ]),
          ),
          StatusPill(c['status'] as String?, dot: running),
        ]),
        const SizedBox(height: 14),
        ClipRRect(
          borderRadius: BorderRadius.circular(99),
          child: TweenAnimationBuilder<double>(
            tween: Tween(begin: 0, end: progress),
            duration: const Duration(milliseconds: 900),
            curve: Curves.easeOutCubic,
            builder: (_, v, _) => LinearProgressIndicator(value: v, minHeight: 7, backgroundColor: context.colors.outlineVariant, color: running ? VpColors.green : VpColors.brand500),
          ),
        ),
        const SizedBox(height: 10),
        Row(children: [
          _mini('${(progress * 100).round()}%', 'done'),
          _mini(fmtInt(asNum(st['calls'])), 'calls'),
          _mini(fmtInt(asNum(st['connected'])), 'connected'),
          _mini(fmtInt(asNum(st['qualified'])), 'qualified'),
        ]),
      ]),
    );
  }

  Widget _mini(String v, String l) => Expanded(
        child: RichText(
          text: TextSpan(style: const TextStyle(fontSize: 12, color: VpColors.ink500), children: [
            TextSpan(text: v, style: const TextStyle(fontWeight: FontWeight.w800, color: VpColors.ink700, fontSize: 13)),
            TextSpan(text: ' $l'),
          ]),
        ),
      );
}

class CampaignDetailScreen extends StatefulWidget {
  const CampaignDetailScreen({super.key, required this.id});
  final String id;
  @override
  State<CampaignDetailScreen> createState() => _CampaignDetailScreenState();
}

class _CampaignDetailScreenState extends State<CampaignDetailScreen> {
  Map<String, dynamic>? _c;
  Map<String, dynamic>? _live;
  Object? _error;
  bool _busy = false;
  Timer? _timer;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  Future<void> _load() async {
    final api = context.read<Session>().api;
    try {
      final c = (await api.get('/campaigns/${widget.id}') as Map).cast<String, dynamic>();
      Map<String, dynamic>? live;
      if (['running', 'queued', 'paused'].contains(c['status'])) {
        try {
          live = (await api.get('/campaigns/${widget.id}/live') as Map).cast<String, dynamic>();
        } catch (_) {}
      }
      if (!mounted) return;
      setState(() {
        _c = c;
        _live = live;
        _error = null;
      });
      _timer?.cancel();
      if (c['status'] == 'running') _timer = Timer(const Duration(seconds: 4), _load);
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _action(String action, String done) async {
    if (action == 'cancel') {
      final ok = await showDialog<bool>(
        context: context,
        builder: (d) => AlertDialog(
          title: const Text('Cancel this campaign?'),
          content: const Text('Pending calls are stopped and the campaign can’t be restarted.'),
          actions: [TextButton(onPressed: () => Navigator.pop(d, false), child: const Text('Keep running')), TextButton(onPressed: () => Navigator.pop(d, true), child: const Text('Cancel campaign'))],
        ),
      );
      if (ok != true || !mounted) return;
    }
    setState(() => _busy = true);
    try {
      await context.read<Session>().api.post('/campaigns/${widget.id}/$action');
      HapticFeedback.mediumImpact();
      if (mounted) context.toast(done);
      await _load();
    } on ApiException catch (e) {
      var msg = e.message;
      final d = e.details;
      if (d is Map && d['errors'] is List && (d['errors'] as List).isNotEmpty) msg = (d['errors'] as List).join('\n');
      if (mounted) context.toast(msg, error: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final c = _c;
    final manage = context.read<Session>().can('campaigns.manage');
    return Scaffold(
      appBar: AppBar(title: Text(c?['name'] as String? ?? 'Campaign')),
      bottomNavigationBar: c == null || !manage ? null : _actions(c),
      body: c == null
          ? (_error != null ? ErrorView(error: _error!, onRetry: _load) : const ListSkeleton())
          : RefreshIndicator(onRefresh: _load, child: _body(c)),
    );
  }

  Widget? _actions(Map<String, dynamic> c) {
    final s = c['status'];
    final buttons = <Widget>[
      if (s == 'draft' || s == 'scheduled') Expanded(child: FilledButton.icon(onPressed: _busy ? null : () => _action('start', 'Campaign started'), icon: const Icon(Icons.play_arrow_rounded), label: const Text('Start'))),
      if (s == 'running' || s == 'queued' || s == 'scheduled')
        Expanded(child: FilledButton.tonalIcon(onPressed: _busy ? null : () => _action('pause', 'Campaign paused'), icon: const Icon(Icons.pause_rounded), label: const Text('Pause'), style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(54)))),
      if (s == 'paused') Expanded(child: FilledButton.icon(onPressed: _busy ? null : () => _action('resume', 'Campaign resumed'), icon: const Icon(Icons.play_arrow_rounded), label: const Text('Resume'))),
      if (['running', 'paused', 'scheduled', 'queued'].contains(s))
        SizedBox(
          width: 60,
          height: 54,
          child: OutlinedButton(
            onPressed: _busy ? null : () => _action('cancel', 'Campaign cancelled'),
            style: OutlinedButton.styleFrom(padding: EdgeInsets.zero, foregroundColor: VpColors.red),
            child: const Icon(Icons.stop_rounded),
          ),
        ),
    ];
    if (buttons.isEmpty) return null;
    return SafeArea(
      child: Container(
        padding: const EdgeInsets.fromLTRB(16, 10, 16, 10),
        decoration: BoxDecoration(color: context.colors.surface, border: Border(top: BorderSide(color: context.colors.outlineVariant))),
        child: Row(children: [for (final (i, b) in buttons.indexed) ...[if (i > 0) const SizedBox(width: 10), b]]),
      ),
    );
  }

  Widget _body(Map<String, dynamic> c) {
    final st = ((_live?['stats'] ?? c['stats']) as Map?)?.cast<String, dynamic>() ?? const {};
    final progress = (asNum(st['progress']) ?? 0).toDouble().clamp(0.0, 1.0);
    final active = ((_live?['active'] as List?) ?? const []).cast<Map<String, dynamic>>();
    final recent = ((_live?['recent'] as List?) ?? const []).cast<Map<String, dynamic>>();
    final events = ((c['events'] as List?) ?? const []).cast<Map<String, dynamic>>();
    final sched = (c['schedule'] as Map?)?.cast<String, dynamic>() ?? const {};
    return ListView(padding: const EdgeInsets.fromLTRB(16, 4, 16, 30), children: [
      VpCard(
        gradient: VpColors.heroGradient,
        padding: const EdgeInsets.all(18),
        child: Row(children: [
          SizedBox(
            width: 92,
            height: 92,
            child: TweenAnimationBuilder<double>(
              tween: Tween(begin: 0, end: progress),
              duration: const Duration(milliseconds: 900),
              curve: Curves.easeOutCubic,
              builder: (_, v, _) => Stack(alignment: Alignment.center, children: [
                SizedBox.expand(child: CircularProgressIndicator(value: v, strokeWidth: 9, strokeCap: StrokeCap.round, backgroundColor: Colors.white.withValues(alpha: 0.18), color: Colors.white)),
                Text('${(v * 100).round()}%', style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w800, fontSize: 20)),
              ]),
            ),
          ),
          const SizedBox(width: 18),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(children: [
                if (c['status'] == 'running') const PulseDot(color: Color(0xFF6EE7B7)),
                Text(humanize(c['status'] as String?), style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w800, fontSize: 18)),
              ]),
              const SizedBox(height: 4),
              Text('${fmtInt(asNum(st['completed']))} of ${fmtInt(asNum(st['total']))} contacts done', style: TextStyle(color: Colors.white.withValues(alpha: 0.75))),
              if (c['pauseReason'] != null) ...[const SizedBox(height: 6), Text('${c['pauseReason']}', style: const TextStyle(color: Color(0xFFFDE68A), fontSize: 12.5))],
              const SizedBox(height: 8),
              Text('Agent: ${(c['agent'] as Map?)?['name'] ?? '—'}', style: TextStyle(color: Colors.white.withValues(alpha: 0.75), fontSize: 12.5)),
            ]),
          ),
        ]),
      ),
      const SizedBox(height: 14),
      GridView.count(
        crossAxisCount: 3,
        shrinkWrap: true,
        physics: const NeverScrollableScrollPhysics(),
        crossAxisSpacing: 10,
        mainAxisSpacing: 10,
        childAspectRatio: 1.05,
        children: [
          _stat('Calls', fmtInt(asNum(st['calls'])), Icons.call_rounded, VpColors.brand600),
          _stat('Connected', fmtPct(_pct(st['connectionRate']), digits: 0), Icons.link_rounded, VpColors.blue),
          _stat('Qualified', fmtInt(asNum(st['qualified'])), Icons.verified_rounded, VpColors.green),
          _stat('Booked', fmtInt(asNum(st['appointments'])), Icons.event_available_rounded, VpColors.pink),
          _stat('Minutes', fmtInt(asNum(st['minutes'])), Icons.timer_outlined, VpColors.amber),
          _stat('Credits', fmtInt(asNum(st['credits'])), Icons.bolt_rounded, VpColors.brand500),
        ],
      ),
      if (active.isNotEmpty) ...[
        SectionTitle('On the phone now'),
        for (final a in active)
          Padding(
            padding: const EdgeInsets.only(bottom: 10),
            child: VpCard(
              onTap: () => openCall(context, a['id'] as String),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Row(children: [
                  const PulseDot(),
                  const SizedBox(width: 4),
                  Expanded(child: Text(fullName(a, fallback: a['toNumber'] as String? ?? 'Contact'), style: const TextStyle(fontWeight: FontWeight.w700))),
                  const Waveform(bars: 7, height: 16, color: VpColors.brand500),
                ]),
                for (final m in ((a['conversation'] as List?) ?? const []).cast<Map<String, dynamic>>())
                  Padding(
                    padding: const EdgeInsets.only(top: 6),
                    child: Text('${m['speaker'] == 'agent' ? 'Agent' : 'Caller'}: ${m['text']}', maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 12.5, color: m['speaker'] == 'agent' ? VpColors.brand600 : VpColors.ink600)),
                  ),
              ]),
            ),
          ),
      ],
      if (recent.isNotEmpty) ...[
        SectionTitle('Latest results'),
        VpCard(
          padding: const EdgeInsets.symmetric(vertical: 4),
          child: Column(children: [
            for (final r in recent.take(8))
              ListTile(
                dense: true,
                onTap: () => openCall(context, r['id'] as String),
                leading: Avatar(fullName(r, fallback: 'Contact'), size: 34),
                title: Text(fullName(r, fallback: 'Contact'), style: const TextStyle(fontWeight: FontWeight.w600)),
                subtitle: Text('${fmtDuration(asNum(r['durationSec']))} · ${fmtRelative(r['endedAt'])}'),
                trailing: StatusPill(r['disposition'] as String? ?? r['status'] as String?, label: dispositionLabel(r['disposition'] as String? ?? r['status'] as String?)),
              ),
          ]),
        ),
      ],
      SectionTitle('Setup'),
      VpCard(
        child: Column(children: [
          InfoRow('Goal', humanize(c['goal'] as String?), icon: Icons.flag_outlined),
          InfoRow('Caller ID', '${(c['phoneNumber'] as Map?)?['numberE164'] ?? '—'}', icon: Icons.dialpad_rounded),
          InfoRow('Window', '${sched['windowStart'] ?? '—'} – ${sched['windowEnd'] ?? '—'} (${c['timezone'] ?? ''})', icon: Icons.schedule_rounded),
          InfoRow('Concurrency', '${c['maxConcurrent'] ?? '—'} calls at once', icon: Icons.call_split_rounded),
          InfoRow('Retries', '${(c['retry'] as Map?)?['maxAttempts'] ?? '—'} attempts', icon: Icons.replay_rounded),
          InfoRow('Recording', c['recordingEnabled'] == true ? 'On' : 'Off', icon: Icons.mic_none_rounded),
        ]),
      ),
      if (events.isNotEmpty) ...[
        SectionTitle('Activity'),
        VpCard(
          padding: const EdgeInsets.symmetric(vertical: 4),
          child: Column(children: [
            for (final e in events.take(10))
              ListTile(
                dense: true,
                leading: const Icon(Icons.bolt_rounded, color: VpColors.brand500, size: 20),
                title: Text('${e['message'] ?? humanize(e['type'] as String?)}', maxLines: 2, overflow: TextOverflow.ellipsis),
                subtitle: Text(fmtRelative(e['createdAt'])),
              ),
          ]),
        ),
      ],
    ]);
  }

  num? _pct(Object? v) {
    final n = asNum(v);
    return n == null ? null : (n <= 1 ? n * 100 : n);
  }

  Widget _stat(String l, String v, IconData i, Color c) => VpCard(
        padding: const EdgeInsets.all(12),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Icon(i, color: c, size: 20),
          const Spacer(),
          FittedBox(child: Text(v, style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 18))),
          Text(l, style: const TextStyle(fontSize: 11.5, color: VpColors.ink500)),
        ]),
      );
}
