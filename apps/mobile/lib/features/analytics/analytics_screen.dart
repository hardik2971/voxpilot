import 'dart:math' as math;

import 'package:fl_chart/fl_chart.dart';
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../core/format.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/common.dart';
import '../../widgets/loaders.dart';
import '../calls/calls_screen.dart';

class AnalyticsScreen extends StatefulWidget {
  const AnalyticsScreen({super.key});
  @override
  State<AnalyticsScreen> createState() => _AnalyticsScreenState();
}

class _AnalyticsScreenState extends State<AnalyticsScreen> {
  int _days = 30;
  final _loader = GlobalKey<LoaderState<(Map<String, dynamic>, Map<String, dynamic>?)>>();

  static const _palette = [VpColors.brand600, VpColors.green, VpColors.pink, VpColors.blue, VpColors.amber, Color(0xFF0E7490), VpColors.red, VpColors.ink400];

  num? _pct(Object? v) {
    final n = asNum(v);
    return n == null ? null : (n <= 1 ? n * 100 : n);
  }

  @override
  Widget build(BuildContext context) {
    final api = context.read<Session>().api;
    return Scaffold(
      appBar: AppBar(title: const Text('Analytics')),
      body: Column(children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 4, 16, 8),
          child: SegmentedButton<int>(
            segments: const [ButtonSegment(value: 7, label: Text('7 days')), ButtonSegment(value: 30, label: Text('30 days')), ButtonSegment(value: 90, label: Text('90 days'))],
            selected: {_days},
            onSelectionChanged: (v) {
              setState(() => _days = v.first);
              _loader.currentState?.reload();
            },
          ),
        ),
        Expanded(
          child: Loader<(Map<String, dynamic>, Map<String, dynamic>?)>(
            key: _loader,
            load: () async {
              final o = (await api.get('/analytics/overview', {'days': _days}) as Map).cast<String, dynamic>();
              Map<String, dynamic>? k;
              try {
                k = (await api.get('/analytics/keywords', {'days': _days, 'limit': 12}) as Map).cast<String, dynamic>();
              } catch (_) {}
              return (o, k);
            },
            builder: (context, data, reload) {
              final (o, kw) = data;
              final cur = (o['current'] as Map?)?.cast<String, dynamic>() ?? const {};
              final prev = (o['previous'] as Map?)?.cast<String, dynamic>() ?? const {};
              String? delta(String k) {
                final a = asNum(cur[k]), b = asNum(prev[k]);
                if (a == null || b == null || b == 0) return null;
                final d = (a - b) / b * 100;
                return '${d >= 0 ? '+' : ''}${d.toStringAsFixed(0)}%';
              }

              final disp = ((o['dispositions'] as List?) ?? const []).cast<Map<String, dynamic>>().where((d) => (asNum(d['n']) ?? 0) > 0).toList();
              final sentiment = ((o['sentiment'] as List?) ?? const []).cast<Map<String, dynamic>>();
              final agents = ((o['agents'] as List?) ?? const []).cast<Map<String, dynamic>>();
              final heat = ((o['heatmap'] as List?) ?? const []).cast<Map<String, dynamic>>();
              final keywords = ((kw?['items'] as List?) ?? const []).cast<Map<String, dynamic>>();
              final trend = ((o['trend'] as List?) ?? const []).cast<Map<String, dynamic>>();
              return ListView(padding: const EdgeInsets.fromLTRB(16, 4, 16, 40), children: [
                GridView.count(
                  crossAxisCount: 2,
                  shrinkWrap: true,
                  physics: const NeverScrollableScrollPhysics(),
                  crossAxisSpacing: 12,
                  mainAxisSpacing: 12,
                  childAspectRatio: 1.32,
                  children: [
                    KpiTile(label: 'Calls attempted', value: fmtInt(asNum(cur['attempted'])), icon: Icons.call_rounded, color: VpColors.brand600, delta: delta('attempted')),
                    KpiTile(label: 'Connection rate', value: fmtPct(_pct(cur['connectionRate'])), icon: Icons.link_rounded, color: VpColors.blue, delta: delta('connectionRate')),
                    KpiTile(label: 'Qualified', value: fmtInt(asNum(cur['qualified'])), icon: Icons.verified_rounded, color: VpColors.green, delta: delta('qualified')),
                    KpiTile(label: 'Avg. duration', value: fmtDuration(asNum(cur['avgDuration'])), icon: Icons.timer_outlined, color: VpColors.amber, delta: delta('avgDuration')),
                  ],
                ),
                SectionTitle('Daily minutes'),
                VpCard(
                  padding: const EdgeInsets.fromLTRB(10, 16, 14, 8),
                  child: SizedBox(
                    height: 170,
                    child: BarChart(
                      BarChartData(
                        gridData: FlGridData(drawVerticalLine: false, getDrawingHorizontalLine: (_) => FlLine(color: context.colors.outlineVariant, strokeWidth: 1)),
                        borderData: FlBorderData(show: false),
                        titlesData: FlTitlesData(
                          topTitles: const AxisTitles(),
                          rightTitles: const AxisTitles(),
                          leftTitles: AxisTitles(sideTitles: SideTitles(showTitles: true, reservedSize: 30, getTitlesWidget: (v, m) => v == m.max ? const SizedBox.shrink() : Text(fmtCompact(v.round()), style: const TextStyle(fontSize: 10, color: VpColors.ink400)))),
                          bottomTitles: AxisTitles(
                            sideTitles: SideTitles(
                              showTitles: true,
                              getTitlesWidget: (v, _) {
                                final i = v.toInt();
                                final step = math.max(1, (trend.length / 6).ceil());
                                if (i % step != 0 || i >= trend.length) return const SizedBox.shrink();
                                final d = DateTime.tryParse('${trend[i]['date']}');
                                return Padding(padding: const EdgeInsets.only(top: 6), child: Text(d == null ? '' : '${d.day}/${d.month}', style: const TextStyle(fontSize: 10, color: VpColors.ink400)));
                              },
                            ),
                          ),
                        ),
                        barGroups: [
                          for (final (i, t) in trend.indexed)
                            BarChartGroupData(x: i, barRods: [
                              BarChartRodData(
                                toY: (asNum(t['minutes']) ?? 0).toDouble(),
                                width: math.max(3, 220 / math.max(1, trend.length)),
                                borderRadius: BorderRadius.circular(4),
                                gradient: const LinearGradient(begin: Alignment.bottomCenter, end: Alignment.topCenter, colors: [VpColors.brand500, VpColors.brand300]),
                              ),
                            ]),
                        ],
                      ),
                      duration: const Duration(milliseconds: 500),
                    ),
                  ),
                ),
                if (disp.isNotEmpty) ...[
                  SectionTitle('Call outcomes'),
                  VpCard(
                    child: Row(children: [
                      SizedBox(
                        width: 130,
                        height: 130,
                        child: PieChart(PieChartData(
                          sectionsSpace: 2,
                          centerSpaceRadius: 38,
                          sections: [
                            for (final (i, d) in disp.indexed)
                              PieChartSectionData(value: (asNum(d['n']) ?? 0).toDouble(), color: _palette[i % _palette.length], radius: 22, showTitle: false),
                          ],
                        )),
                      ),
                      const SizedBox(width: 16),
                      Expanded(
                        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                          for (final (i, d) in disp.take(7).indexed)
                            Padding(
                              padding: const EdgeInsets.symmetric(vertical: 3),
                              child: Row(children: [
                                Container(width: 10, height: 10, decoration: BoxDecoration(color: _palette[i % _palette.length], borderRadius: BorderRadius.circular(3))),
                                const SizedBox(width: 8),
                                Expanded(child: Text(dispositionLabel(d['key'] as String? ?? 'unknown'), style: const TextStyle(fontSize: 12.5))),
                                Text(fmtInt(asNum(d['n'])), style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 12.5)),
                              ]),
                            ),
                        ]),
                      ),
                    ]),
                  ),
                ],
                if (sentiment.isNotEmpty) ...[
                  SectionTitle('Caller sentiment'),
                  VpCard(child: _StackBar(sentiment)),
                ],
                if (agents.isNotEmpty) ...[
                  SectionTitle('Top agents'),
                  VpCard(
                    padding: const EdgeInsets.symmetric(vertical: 4),
                    child: Column(children: [
                      for (final (i, a) in agents.take(5).indexed)
                        ListTile(
                          leading: CircleAvatar(
                            backgroundColor: i == 0 ? const Color(0xFFFDE68A) : context.colors.outlineVariant,
                            child: Text('${i + 1}', style: TextStyle(fontWeight: FontWeight.w800, color: i == 0 ? const Color(0xFF92400E) : null)),
                          ),
                          title: Text('${a['name']}', maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w600)),
                          subtitle: Text('${fmtInt(asNum(a['calls']))} calls · ${fmtInt(asNum(a['connected']))} connected'),
                          trailing: a['avgScore'] == null ? null : StatusPill(asNum(a['avgScore'])! >= 70 ? 'hot' : 'warm', label: 'Score ${asNum(a['avgScore'])!.round()}'),
                        ),
                    ]),
                  ),
                ],
                if (heat.isNotEmpty) ...[
                  SectionTitle('Best time to call'),
                  VpCard(child: _Heatmap(heat)),
                ],
                if (keywords.isNotEmpty) ...[
                  SectionTitle('What callers talk about'),
                  Wrap(spacing: 8, runSpacing: 8, children: [
                    for (final k in keywords)
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 7),
                        decoration: BoxDecoration(color: VpColors.brand600.withValues(alpha: 0.08), borderRadius: BorderRadius.circular(99)),
                        child: Text('${k['keyword']} · ${k['count']}', style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 12.5, color: VpColors.brand700)),
                      ),
                  ]),
                ],
              ]);
            },
          ),
        ),
      ]),
    );
  }
}

class _StackBar extends StatelessWidget {
  const _StackBar(this.items);
  final List<Map<String, dynamic>> items;
  @override
  Widget build(BuildContext context) {
    final total = items.fold<num>(0, (a, b) => a + (asNum(b['n']) ?? 0));
    Color col(String? k) => switch (k) { 'positive' => VpColors.green, 'negative' => VpColors.red, 'neutral' => VpColors.ink300, _ => VpColors.amber };
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      ClipRRect(
        borderRadius: BorderRadius.circular(99),
        child: Row(children: [
          for (final s in items)
            if ((asNum(s['n']) ?? 0) > 0) Expanded(flex: ((asNum(s['n']) ?? 0) * 1000 ~/ math.max(1, total)).toInt().clamp(1, 1000), child: Container(height: 12, color: col(s['key'] as String?))),
        ]),
      ),
      const SizedBox(height: 10),
      Wrap(spacing: 14, children: [
        for (final s in items)
          Row(mainAxisSize: MainAxisSize.min, children: [
            Container(width: 9, height: 9, decoration: BoxDecoration(color: col(s['key'] as String?), shape: BoxShape.circle)),
            const SizedBox(width: 5),
            Text('${humanize(s['key'] as String? ?? 'unknown')} ${total == 0 ? 0 : ((asNum(s['n']) ?? 0) / total * 100).round()}%', style: const TextStyle(fontSize: 12.5)),
          ]),
      ]),
    ]);
  }
}

class _Heatmap extends StatelessWidget {
  const _Heatmap(this.cells);
  final List<Map<String, dynamic>> cells;
  @override
  Widget build(BuildContext context) {
    final grid = List.generate(7, (_) => List<num>.filled(24, 0));
    num max = 1;
    for (final c in cells) {
      final d = (asNum(c['dow']) ?? 0).toInt(), h = (asNum(c['hour']) ?? 0).toInt();
      if (d < 7 && h < 24) {
        final v = asNum(c['connected']) ?? 0;
        grid[d][h] = v;
        if (v > max) max = v;
      }
    }
    const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    return Column(children: [
      for (var d = 0; d < 7; d++)
        Padding(
          padding: const EdgeInsets.only(bottom: 3),
          child: Row(children: [
            SizedBox(width: 30, child: Text(days[d], style: const TextStyle(fontSize: 10.5, color: VpColors.ink500))),
            for (var h = 7; h < 21; h++)
              Expanded(
                child: Container(
                  height: 16,
                  margin: const EdgeInsets.symmetric(horizontal: 1.2),
                  decoration: BoxDecoration(
                    borderRadius: BorderRadius.circular(3),
                    color: grid[d][h] == 0 ? context.colors.outlineVariant : Color.lerp(VpColors.brand100, VpColors.brand700, grid[d][h] / max),
                  ),
                ),
              ),
          ]),
        ),
      const SizedBox(height: 4),
      const Row(children: [
        SizedBox(width: 30),
        Expanded(child: Text('7am', style: TextStyle(fontSize: 10, color: VpColors.ink400))),
        Text('Connected calls by hour', style: TextStyle(fontSize: 10, color: VpColors.ink400)),
        Expanded(child: Text('8pm', textAlign: TextAlign.right, style: TextStyle(fontSize: 10, color: VpColors.ink400))),
      ]),
    ]);
  }
}
