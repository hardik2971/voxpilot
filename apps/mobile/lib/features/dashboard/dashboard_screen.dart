import 'dart:async';

import 'package:fl_chart/fl_chart.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';

import '../../core/format.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/common.dart';
import '../calls/calls_screen.dart';
import '../campaigns/campaigns_screen.dart';
import '../more/notifications_screen.dart';
import '../more/profile_screen.dart';
import '../shell/home_shell.dart';

class DashboardScreen extends StatefulWidget {
  const DashboardScreen({super.key});
  @override
  State<DashboardScreen> createState() => _DashboardScreenState();
}

class _DashboardScreenState extends State<DashboardScreen> {
  Map<String, dynamic>? _tenant;
  Map<String, dynamic>? _overview;
  List<Map<String, dynamic>> _calls = const [];
  List<Map<String, dynamic>> _campaigns = const [];
  List<Map<String, dynamic>> _appointments = const [];
  int _unread = 0;
  int _days = 7;
  bool _loading = true;
  Object? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<T?> _try<T>(bool allowed, Future<T> Function() f) async {
    if (!allowed) return null;
    try {
      return await f();
    } catch (_) {
      return null;
    }
  }

  Future<void> _load() async {
    final s = context.read<Session>();
    final api = s.api;
    try {
      final results = await Future.wait([
        api.get('/tenants/current'),
        _try(s.can('analytics.view'), () => api.get('/analytics/overview', {'days': _days})),
        _try(s.can('calls.view'), () => api.get('/calls', {'pageSize': 5})),
        _try(s.can('campaigns.view'), () => api.get('/campaigns', {'pageSize': 4})),
        _try(s.can('leads.view'), () => api.get('/appointments', {'from': DateTime.now().toUtc().toIso8601String()})),
        _try(true, () => api.get('/notifications')),
      ]);
      if (!mounted) return;
      List<Map<String, dynamic>> items(Object? r) => r is Map ? ((r['items'] as List?) ?? const []).cast<Map<String, dynamic>>() : const [];
      setState(() {
        _tenant = (results[0] as Map).cast<String, dynamic>();
        _overview = (results[1] as Map?)?.cast<String, dynamic>();
        _calls = items(results[2]);
        _campaigns = items(results[3]);
        _appointments = items(results[4]).take(4).toList();
        _unread = ((results[5] as Map?)?['unread'] as num?)?.toInt() ?? 0;
        _loading = false;
        _error = null;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error = e;
      });
    }
  }

  String _greeting() {
    final h = DateTime.now().hour;
    return h < 12 ? 'Good morning' : (h < 17 ? 'Good afternoon' : 'Good evening');
  }

  @override
  Widget build(BuildContext context) {
    final session = context.watch<Session>();
    if (_error != null && _tenant == null) return Scaffold(body: SafeArea(child: ErrorView(error: _error!, onRetry: _load)));
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: SystemUiOverlayStyle.light,
      child: Scaffold(
        body: RefreshIndicator(
          onRefresh: _load,
          edgeOffset: 120,
          child: CustomScrollView(
            physics: const AlwaysScrollableScrollPhysics(),
            slivers: [
              SliverToBoxAdapter(child: _header(session)),
              SliverPadding(
                padding: const EdgeInsets.fromLTRB(16, 0, 16, 120),
                sliver: SliverList.list(children: _loading ? _skeleton() : _body(session)),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _header(Session session) {
    final credits = (_tenant?['credits'] as Map?)?['available'] as num?;
    final plan = (_tenant?['plan'] as Map?)?['name'] as String?;
    final low = credits != null && credits < ((_tenant?['lowCreditThreshold'] as num?) ?? 0);
    return Container(
      decoration: const BoxDecoration(
        gradient: VpColors.heroGradient,
        borderRadius: BorderRadius.vertical(bottom: Radius.circular(30)),
      ),
      padding: EdgeInsets.fromLTRB(20, MediaQuery.of(context).padding.top + 14, 20, 24),
      margin: const EdgeInsets.only(bottom: 18),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text('${_greeting()},', style: TextStyle(color: Colors.white.withValues(alpha: 0.75), fontSize: 13.5)),
              const SizedBox(height: 2),
              GestureDetector(
                onTap: session.memberships.length > 1 ? () => showWorkspaceSwitcher(context) : null,
                child: Row(mainAxisSize: MainAxisSize.min, children: [
                  Flexible(child: Text(session.tenant?.name ?? '', overflow: TextOverflow.ellipsis, style: Theme.of(context).textTheme.titleLarge?.copyWith(color: Colors.white, fontSize: 22))),
                  if (session.memberships.length > 1) const Icon(Icons.expand_more_rounded, color: Colors.white70),
                ]),
              ),
            ]),
          ),
          _roundBtn(
            Badge(
              isLabelVisible: _unread > 0,
              label: Text(_unread > 9 ? '9+' : '$_unread'),
              backgroundColor: VpColors.pink,
              child: const Icon(Icons.notifications_none_rounded, color: Colors.white),
            ),
            () async {
              await Navigator.of(context).push(MaterialPageRoute(builder: (_) => const NotificationsScreen()));
              _load();
            },
          ),
          const SizedBox(width: 10),
          GestureDetector(
            onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => const ProfileScreen())),
            child: Container(
              padding: const EdgeInsets.all(2),
              decoration: BoxDecoration(shape: BoxShape.circle, border: Border.all(color: Colors.white.withValues(alpha: 0.5), width: 1.5)),
              child: Avatar(session.user?.name ?? '?', size: 40),
            ),
          ),
        ]),
        const SizedBox(height: 18),
        Row(children: [
          _glassPill(Icons.bolt_rounded, credits == null ? '—' : '${fmtInt(credits)} credits', warn: low),
          const SizedBox(width: 8),
          if (plan != null) _glassPill(Icons.workspace_premium_rounded, plan.toUpperCase()),
        ]),
      ]),
    );
  }

  Widget _roundBtn(Widget child, VoidCallback onTap) => Material(
        color: Colors.white.withValues(alpha: 0.14),
        shape: const CircleBorder(),
        child: InkWell(customBorder: const CircleBorder(), onTap: onTap, child: SizedBox(width: 44, height: 44, child: Center(child: child))),
      );

  Widget _glassPill(IconData icon, String text, {bool warn = false}) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 7),
        decoration: BoxDecoration(
          color: warn ? VpColors.amber.withValues(alpha: 0.3) : Colors.white.withValues(alpha: 0.14),
          borderRadius: BorderRadius.circular(99),
          border: Border.all(color: Colors.white.withValues(alpha: 0.2)),
        ),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          Icon(icon, size: 16, color: warn ? const Color(0xFFFDE68A) : const Color(0xFFFDE68A)),
          const SizedBox(width: 6),
          Text(text, style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w700, fontSize: 12.5, letterSpacing: 0.2)),
        ]),
      );

  List<Widget> _skeleton() => [
        const Row(children: [Expanded(child: Skeleton(height: 112, radius: 20)), SizedBox(width: 12), Expanded(child: Skeleton(height: 112, radius: 20))]),
        const SizedBox(height: 12),
        const Row(children: [Expanded(child: Skeleton(height: 112, radius: 20)), SizedBox(width: 12), Expanded(child: Skeleton(height: 112, radius: 20))]),
        const SizedBox(height: 16),
        const Skeleton(height: 220, radius: 20),
        const SizedBox(height: 16),
        const Skeleton(height: 160, radius: 20),
      ];

  List<Widget> _body(Session session) {
    final cur = (_overview?['current'] as Map?)?.cast<String, dynamic>();
    final prev = (_overview?['previous'] as Map?)?.cast<String, dynamic>();
    String? delta(String k) {
      final a = asNum(cur?[k]), b = asNum(prev?[k]);
      if (a == null || b == null || b == 0) return null;
      final d = (a - b) / b * 100;
      return '${d >= 0 ? '+' : ''}${d.toStringAsFixed(0)}%';
    }

    final shell = HomeShell.of(context);
    return [
      if (session.can('calls.view')) const _LiveCalls(),
      if (cur != null) ...[
        Row(children: [
          Text('Last $_days days', style: context.text.titleMedium?.copyWith(fontWeight: FontWeight.w700)),
          const Spacer(),
          for (final d in [7, 30])
            Padding(
              padding: const EdgeInsets.only(left: 6),
              child: ChoiceChip(
                label: Text('${d}d'),
                selected: _days == d,
                showCheckmark: false,
                visualDensity: VisualDensity.compact,
                selectedColor: context.colors.primary,
                labelStyle: TextStyle(color: _days == d ? Colors.white : null, fontWeight: FontWeight.w600),
                onSelected: (_) {
                  setState(() => _days = d);
                  _load();
                },
              ),
            ),
        ]),
        const SizedBox(height: 12),
        GridView.count(
          crossAxisCount: 2,
          shrinkWrap: true,
          physics: const NeverScrollableScrollPhysics(),
          crossAxisSpacing: 12,
          mainAxisSpacing: 12,
          childAspectRatio: 1.32,
          children: [
            Reveal(index: 0, child: KpiTile(label: 'Total calls', value: fmtInt(asNum(cur['attempted'])), icon: Icons.call_rounded, color: VpColors.brand600, delta: delta('attempted'), onTap: () => shell?.go(1))),
            Reveal(index: 1, child: KpiTile(label: 'Qualified leads', value: fmtInt(asNum(cur['qualified'])), icon: Icons.verified_rounded, color: VpColors.green, delta: delta('qualified'), onTap: () => shell?.go(2))),
            Reveal(index: 2, child: KpiTile(label: 'Connection rate', value: fmtPct(_rate(cur['connectionRate'])), icon: Icons.track_changes_rounded, color: VpColors.pink, delta: delta('connectionRate'))),
            Reveal(index: 3, child: KpiTile(label: 'Appointments', value: fmtInt(asNum(cur['appointments'])), icon: Icons.event_available_rounded, color: VpColors.blue, delta: delta('appointments'))),
          ],
        ),
        SectionTitle('Call performance'),
        _TrendCard(trend: ((_overview?['trend'] as List?) ?? const []).cast<Map<String, dynamic>>(), totals: cur),
      ],
      if (_campaigns.isNotEmpty) ...[
        SectionTitle('Campaigns', action: 'See all', onAction: () => shell?.go(3)),
        for (final (i, c) in _campaigns.indexed) Padding(padding: const EdgeInsets.only(bottom: 10), child: Reveal(index: i, child: CampaignTile(c))),
      ],
      if (_appointments.isNotEmpty) ...[
        SectionTitle('Upcoming appointments'),
        VpCard(
          padding: const EdgeInsets.symmetric(vertical: 4),
          child: Column(children: [
            for (final (i, a) in _appointments.indexed) ...[
              if (i > 0) const Divider(indent: 70),
              _AppointmentRow(a),
            ],
          ]),
        ),
      ],
      if (_calls.isNotEmpty) ...[
        SectionTitle('Recent calls', action: 'See all', onAction: () => shell?.go(1)),
        VpCard(
          padding: const EdgeInsets.symmetric(vertical: 4),
          child: Column(children: [
            for (final (i, c) in _calls.indexed) ...[
              if (i > 0) const Divider(indent: 70),
              CallTile(c, flat: true),
            ],
          ]),
        ),
      ],
      if (cur == null && _calls.isEmpty && _campaigns.isEmpty)
        const Padding(
          padding: EdgeInsets.only(top: 40),
          child: EmptyView(icon: Icons.rocket_launch_rounded, title: 'You’re all set', message: 'Your dashboard fills up as soon as your agents start calling.'),
        ),
    ];
  }

  // API rates may be 0..1 or 0..100
  num? _rate(Object? v) {
    final n = asNum(v);
    if (n == null) return null;
    return n <= 1 ? n * 100 : n;
  }
}

class _TrendCard extends StatelessWidget {
  const _TrendCard({required this.trend, required this.totals});
  final List<Map<String, dynamic>> trend;
  final Map<String, dynamic> totals;
  @override
  Widget build(BuildContext context) {
    final spotsA = <FlSpot>[], spotsC = <FlSpot>[];
    for (final (i, t) in trend.indexed) {
      spotsA.add(FlSpot(i.toDouble(), (asNum(t['attempted']) ?? 0).toDouble()));
      spotsC.add(FlSpot(i.toDouble(), (asNum(t['connected']) ?? 0).toDouble()));
    }
    final maxY = [...spotsA.map((e) => e.y), 4.0].reduce((a, b) => a > b ? a : b) * 1.2;
    LineChartBarData line(List<FlSpot> s, Color c, {bool fill = false}) => LineChartBarData(
          spots: s,
          isCurved: true,
          curveSmoothness: 0.3,
          preventCurveOverShooting: true,
          color: c,
          barWidth: 3,
          dotData: const FlDotData(show: false),
          belowBarData: BarAreaData(
            show: fill,
            gradient: LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [c.withValues(alpha: 0.28), c.withValues(alpha: 0)]),
          ),
        );
    return VpCard(
      padding: const EdgeInsets.fromLTRB(16, 16, 16, 10),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          _legend(VpColors.brand600, 'Attempted'),
          const SizedBox(width: 14),
          _legend(VpColors.green, 'Connected'),
          const Spacer(),
          Text('${fmtDuration(asNum(totals['totalDuration']))} talk time', style: const TextStyle(fontSize: 12, color: VpColors.ink500, fontWeight: FontWeight.w600)),
        ]),
        const SizedBox(height: 16),
        SizedBox(
          height: 170,
          child: spotsA.isEmpty
              ? const Center(child: Text('No calls in this period', style: TextStyle(color: VpColors.ink400)))
              : LineChart(
                  LineChartData(
                    minY: 0,
                    maxY: maxY,
                    gridData: FlGridData(drawVerticalLine: false, horizontalInterval: maxY / 4, getDrawingHorizontalLine: (_) => FlLine(color: context.colors.outlineVariant, strokeWidth: 1)),
                    borderData: FlBorderData(show: false),
                    titlesData: FlTitlesData(
                      topTitles: const AxisTitles(),
                      rightTitles: const AxisTitles(),
                      leftTitles: AxisTitles(sideTitles: SideTitles(showTitles: true, reservedSize: 30, interval: maxY / 4, getTitlesWidget: (v, _) => Text(fmtCompact(v.round()), style: const TextStyle(fontSize: 10, color: VpColors.ink400)))),
                      bottomTitles: AxisTitles(
                        sideTitles: SideTitles(
                          showTitles: true,
                          interval: (trend.length / 6).ceilToDouble().clamp(1, 100),
                          getTitlesWidget: (v, _) {
                            final i = v.toInt();
                            if (i < 0 || i >= trend.length) return const SizedBox.shrink();
                            final d = DateTime.tryParse('${trend[i]['date']}');
                            return Padding(padding: const EdgeInsets.only(top: 6), child: Text(d == null ? '' : '${d.day}/${d.month}', style: const TextStyle(fontSize: 10, color: VpColors.ink400)));
                          },
                        ),
                      ),
                    ),
                    lineTouchData: LineTouchData(
                      touchTooltipData: LineTouchTooltipData(getTooltipColor: (_) => VpColors.ink900, tooltipBorderRadius: BorderRadius.circular(10)),
                    ),
                    lineBarsData: [line(spotsA, VpColors.brand600, fill: true), line(spotsC, VpColors.green)],
                  ),
                  duration: const Duration(milliseconds: 600),
                ),
        ),
      ]),
    );
  }

  Widget _legend(Color c, String l) => Row(children: [
        Container(width: 10, height: 10, decoration: BoxDecoration(color: c, borderRadius: BorderRadius.circular(3))),
        const SizedBox(width: 6),
        Text(l, style: const TextStyle(fontSize: 12, color: VpColors.ink500, fontWeight: FontWeight.w600)),
      ]);
}

/// Live calls in progress — polls every 5 s while visible.
class _LiveCalls extends StatefulWidget {
  const _LiveCalls();
  @override
  State<_LiveCalls> createState() => _LiveCallsState();
}

class _LiveCallsState extends State<_LiveCalls> {
  List<Map<String, dynamic>> _items = const [];
  Timer? _t;

  @override
  void initState() {
    super.initState();
    _poll();
    _t = Timer.periodic(const Duration(seconds: 5), (_) => _poll());
  }

  @override
  void dispose() {
    _t?.cancel();
    super.dispose();
  }

  Future<void> _poll() async {
    if (!mounted || !(TickerMode.valuesOf(context).enabled)) return;
    try {
      final r = await context.read<Session>().api.get('/calls/active');
      if (mounted) setState(() => _items = ((r as Map)['items'] as List? ?? const []).cast<Map<String, dynamic>>());
    } catch (_) {}
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedSize(
      duration: const Duration(milliseconds: 350),
      curve: Curves.easeOutCubic,
      child: _items.isEmpty
          ? const SizedBox(width: double.infinity)
          : Padding(
              padding: const EdgeInsets.only(bottom: 18),
              child: VpCard(
                gradient: const LinearGradient(colors: [VpColors.ink900, Color(0xFF2A1366)], begin: Alignment.topLeft, end: Alignment.bottomRight),
                padding: const EdgeInsets.all(16),
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Row(children: [
                    const PulseDot(color: VpColors.green),
                    const SizedBox(width: 6),
                    Text('${_items.length} live call${_items.length == 1 ? '' : 's'}', style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w700, fontSize: 15)),
                    const Spacer(),
                    const Waveform(bars: 9, height: 18, color: VpColors.brand300),
                  ]),
                  const SizedBox(height: 10),
                  for (final c in _items.take(3))
                    InkWell(
                      onTap: () => openCall(context, c['id'] as String),
                      borderRadius: BorderRadius.circular(12),
                      child: Padding(
                        padding: const EdgeInsets.symmetric(vertical: 8),
                        child: Row(children: [
                          Avatar(fullName(c, fallback: c['toNumber'] as String? ?? 'Caller'), size: 34),
                          const SizedBox(width: 10),
                          Expanded(
                            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                              Text('${c['agentName'] ?? 'Agent'} · ${fullName(c, fallback: c['toNumber'] as String? ?? 'Caller')}', maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w600)),
                              Text(humanize(c['status'] as String?), style: TextStyle(color: Colors.white.withValues(alpha: 0.6), fontSize: 12)),
                            ]),
                          ),
                          const Icon(Icons.chevron_right_rounded, color: Colors.white54),
                        ]),
                      ),
                    ),
                ]),
              ),
            ),
    );
  }
}

class _AppointmentRow extends StatelessWidget {
  const _AppointmentRow(this.a);
  final Map<String, dynamic> a;
  @override
  Widget build(BuildContext context) {
    final d = parseDate(a['startsAt']);
    final contact = (a['contact'] as Map?)?.cast<String, dynamic>() ?? const {};
    return ListTile(
      leading: Container(
        width: 46,
        padding: const EdgeInsets.symmetric(vertical: 5),
        decoration: BoxDecoration(color: VpColors.brand600.withValues(alpha: 0.1), borderRadius: BorderRadius.circular(12)),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Text(d == null ? '' : ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'][d.month - 1], style: const TextStyle(fontSize: 9.5, fontWeight: FontWeight.w800, color: VpColors.brand600)),
          Text('${d?.day ?? ''}', style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w800, color: VpColors.brand700, height: 1.1)),
        ]),
      ),
      title: Text(a['title'] as String? ?? 'Appointment', maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w600)),
      subtitle: Text('${fullName(contact)} · ${fmtDateTime(a['startsAt'])}', maxLines: 1, overflow: TextOverflow.ellipsis),
    );
  }
}
