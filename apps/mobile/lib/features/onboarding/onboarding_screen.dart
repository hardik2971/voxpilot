import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';

import '../../core/session.dart';
import '../../core/theme.dart';
import 'illustrations.dart';

class _Page {
  const _Page(this.kicker, this.title, this.body, this.points, this.colors, this.art);
  final String kicker;
  final String title;
  final String body;
  final List<(IconData, String)> points;
  final List<Color> colors;
  final Widget Function(double t) art;
}

final _pages = <_Page>[
  _Page(
    'AI VOICE AGENTS',
    'Human-like agents that talk for you',
    'Agents follow your script, answer from your own documents and book appointments — live, in natural voices.',
    [(Icons.graphic_eq_rounded, 'Natural voices'), (Icons.menu_book_rounded, 'Knowledge base'), (Icons.event_available_rounded, 'Books meetings')],
    [Color(0xFF1E0F4D), Color(0xFF4C1D95), Color(0xFF6D28D9)],
    (t) => VoiceAgentArt(t: t),
  ),
  _Page(
    'CAMPAIGNS',
    'Call hundreds of leads automatically',
    'Launch outbound campaigns with calling windows, retries and consent checks — then watch every call live.',
    [(Icons.schedule_rounded, 'Smart windows'), (Icons.replay_rounded, 'Auto retries'), (Icons.verified_user_rounded, 'DNC & consent')],
    [Color(0xFF0B1B3F), Color(0xFF1E3A8A), Color(0xFF4F46E5)],
    (t) => CampaignArt(t: t),
  ),
  _Page(
    'LEAD INTELLIGENCE & CRM',
    'Every call scored, every lead in place',
    'Transcripts, sentiment and a lead score after each call. Hot leads move through your pipeline automatically.',
    [(Icons.local_fire_department_rounded, 'Lead scoring'), (Icons.view_kanban_rounded, 'Pipeline'), (Icons.chat_rounded, 'WhatsApp follow-up')],
    [Color(0xFF3B0A2E), Color(0xFF831843), Color(0xFFBE185D)],
    (t) => LeadArt(t: t),
  ),
  _Page(
    'ANALYTICS',
    'Know what works — in real time',
    'Connection rates, outcomes, best calling hours and campaign results, right in your pocket.',
    [(Icons.insights_rounded, 'Live KPIs'), (Icons.leaderboard_rounded, 'Agent ranking'), (Icons.notifications_active_rounded, 'Alerts')],
    [Color(0xFF052E2B), Color(0xFF115E59), Color(0xFF0E7490)],
    (t) => AnalyticsArt(t: t),
  ),
];

class OnboardingScreen extends StatefulWidget {
  const OnboardingScreen({super.key});
  @override
  State<OnboardingScreen> createState() => _OnboardingScreenState();
}

class _OnboardingScreenState extends State<OnboardingScreen> with SingleTickerProviderStateMixin {
  final _pc = PageController();
  late final _loop = AnimationController(vsync: this, duration: const Duration(milliseconds: 6000))..repeat();
  double _page = 0;

  @override
  void initState() {
    super.initState();
    _pc.addListener(() => setState(() => _page = _pc.page ?? 0));
  }

  @override
  void dispose() {
    _pc.dispose();
    _loop.dispose();
    super.dispose();
  }

  void _next() {
    HapticFeedback.selectionClick();
    final i = _page.round();
    if (i == _pages.length - 1) {
      context.read<Session>().finishOnboarding();
    } else {
      _loop.forward(from: 0);
      _pc.nextPage(duration: const Duration(milliseconds: 520), curve: Curves.easeOutCubic);
    }
  }

  List<Color> _bg() {
    final i = _page.floor().clamp(0, _pages.length - 1);
    final j = (i + 1).clamp(0, _pages.length - 1);
    final f = _page - i;
    return List.generate(3, (k) => Color.lerp(_pages[i].colors[k], _pages[j].colors[k], f)!);
  }

  @override
  Widget build(BuildContext context) {
    final idx = _page.round();
    final last = idx == _pages.length - 1;
    final bg = _bg();
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: SystemUiOverlayStyle.light,
      child: Scaffold(
        backgroundColor: bg[0],
        body: Container(
          decoration: BoxDecoration(gradient: LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: bg)),
          child: SafeArea(
            bottom: false,
            child: Column(children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(20, 8, 8, 0),
                child: Row(children: [
                  const LogoMark(size: 32),
                  const SizedBox(width: 10),
                  const Text('VoxPilot', style: TextStyle(color: Colors.white, fontWeight: FontWeight.w800, fontSize: 18)),
                  const Spacer(),
                  AnimatedOpacity(
                    opacity: last ? 0 : 1,
                    duration: const Duration(milliseconds: 250),
                    child: TextButton(
                      onPressed: last ? null : () => context.read<Session>().finishOnboarding(),
                      child: const Text('Skip', style: TextStyle(color: Colors.white70, fontWeight: FontWeight.w600)),
                    ),
                  ),
                ]),
              ),
              Expanded(
                child: PageView.builder(
                  controller: _pc,
                  itemCount: _pages.length,
                  onPageChanged: (_) => _loop.forward(from: 0),
                  itemBuilder: (_, i) {
                    final delta = (_page - i);
                    return Opacity(
                      opacity: (1 - delta.abs() * 0.8).clamp(0, 1),
                      child: Transform.translate(
                        offset: Offset(delta * 60, 0),
                        child: Transform.scale(
                          scale: 1 - delta.abs() * 0.08,
                          child: Padding(
                            padding: const EdgeInsets.fromLTRB(24, 24, 24, 34),
                            child: Center(
                              child: AnimatedBuilder(animation: _loop, builder: (_, _) => _pages[i].art(_loop.value)),
                            ),
                          ),
                        ),
                      ),
                    );
                  },
                ),
              ),
              _Panel(page: _pages[idx], index: idx, count: _pages.length, progress: _page, onNext: _next, last: last),
            ]),
          ),
        ),
      ),
    );
  }
}

class _Panel extends StatelessWidget {
  const _Panel({required this.page, required this.index, required this.count, required this.progress, required this.onNext, required this.last});
  final _Page page;
  final int index;
  final int count;
  final double progress;
  final VoidCallback onNext;
  final bool last;

  @override
  Widget build(BuildContext context) {
    final accent = page.colors[2];
    return Container(
      width: double.infinity,
      padding: EdgeInsets.fromLTRB(24, 26, 24, 20 + MediaQuery.of(context).padding.bottom),
      decoration: const BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.vertical(top: Radius.circular(32)),
      ),
      child: AnimatedSwitcher(
        duration: const Duration(milliseconds: 380),
        switchInCurve: Curves.easeOutCubic,
        transitionBuilder: (c, a) => FadeTransition(opacity: a, child: SlideTransition(position: Tween(begin: const Offset(0, 0.06), end: Offset.zero).animate(a), child: c)),
        child: Column(
          key: ValueKey(index),
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(page.kicker, style: TextStyle(color: accent, fontSize: 12, letterSpacing: 1.6, fontWeight: FontWeight.w800)),
            const SizedBox(height: 8),
            Text(page.title, style: Theme.of(context).textTheme.headlineSmall?.copyWith(color: VpColors.ink950, fontSize: 25, height: 1.15)),
            const SizedBox(height: 10),
            Text(page.body, style: const TextStyle(color: VpColors.ink500, fontSize: 14.5, height: 1.5)),
            const SizedBox(height: 16),
            Wrap(spacing: 8, runSpacing: 8, children: [
              for (final (icon, label) in page.points)
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 7),
                  decoration: BoxDecoration(color: accent.withValues(alpha: 0.08), borderRadius: BorderRadius.circular(99)),
                  child: Row(mainAxisSize: MainAxisSize.min, children: [
                    Icon(icon, size: 15, color: accent),
                    const SizedBox(width: 6),
                    Text(label, style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: Color.lerp(accent, VpColors.ink900, 0.35))),
                  ]),
                ),
            ]),
            const SizedBox(height: 24),
            Row(children: [
              // expanding page indicator
              Row(
                children: List.generate(count, (i) {
                  final d = (progress - i).abs().clamp(0.0, 1.0);
                  return Container(
                    width: 8 + 20 * (1 - d),
                    height: 8,
                    margin: const EdgeInsets.only(right: 6),
                    decoration: BoxDecoration(color: Color.lerp(accent, VpColors.ink200, d), borderRadius: BorderRadius.circular(99)),
                  );
                }),
              ),
              const Spacer(),
              AnimatedContainer(
                duration: const Duration(milliseconds: 350),
                curve: Curves.easeOutCubic,
                width: last ? 168 : 60,
                height: 60,
                child: FilledButton(
                  onPressed: onNext,
                  style: FilledButton.styleFrom(
                    backgroundColor: accent,
                    padding: EdgeInsets.zero,
                    minimumSize: const Size(60, 60),
                    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
                  ),
                  child: last
                      ? const FittedBox(
                          child: Row(mainAxisSize: MainAxisSize.min, children: [
                            Text('Get started', style: TextStyle(fontWeight: FontWeight.w700, fontSize: 16)),
                            SizedBox(width: 8),
                            Icon(Icons.arrow_forward_rounded, size: 20),
                          ]),
                        )
                      : const Icon(Icons.arrow_forward_rounded, size: 24),
                ),
              ),
            ]),
          ],
        ),
      ),
    );
  }
}
