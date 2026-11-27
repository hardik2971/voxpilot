import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../core/session.dart';
import '../../core/theme.dart';
import 'illustrations.dart';

/// Animated splash: logo pops in over a glowing voice-ripple while the saved session is restored.
class SplashScreen extends StatefulWidget {
  const SplashScreen({super.key});
  @override
  State<SplashScreen> createState() => _SplashScreenState();
}

class _SplashScreenState extends State<SplashScreen> with TickerProviderStateMixin {
  late final _intro = AnimationController(vsync: this, duration: const Duration(milliseconds: 1400))..forward();
  late final _loop = AnimationController(vsync: this, duration: const Duration(milliseconds: 2400))..repeat();

  @override
  void initState() {
    super.initState();
    final session = context.read<Session>();
    // Restore the session in parallel with the intro, and leave only after both are done.
    Future.wait([session.boot(), Future.delayed(const Duration(milliseconds: 2100))]).then((_) => session.splashDone());
  }

  @override
  void dispose() {
    _intro.dispose();
    _loop.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final logo = CurvedAnimation(parent: _intro, curve: const Interval(0, 0.55, curve: Curves.elasticOut));
    final word = CurvedAnimation(parent: _intro, curve: const Interval(0.35, 0.8, curve: Curves.easeOutCubic));
    final tag = CurvedAnimation(parent: _intro, curve: const Interval(0.55, 1, curve: Curves.easeOut));
    return Scaffold(
      body: Container(
        decoration: const BoxDecoration(gradient: VpColors.nightGradient),
        child: Stack(children: [
          // glow orbs
          Positioned(top: -120, left: -80, child: _orb(320, VpColors.brand600.withValues(alpha: 0.45))),
          Positioned(bottom: -140, right: -100, child: _orb(360, const Color(0xFFDB2777).withValues(alpha: 0.22))),
          Center(
            child: AnimatedBuilder(
              animation: Listenable.merge([_intro, _loop]),
              builder: (_, _) => Column(mainAxisSize: MainAxisSize.min, children: [
                SizedBox(
                  width: 220,
                  height: 220,
                  child: Stack(alignment: Alignment.center, children: [
                    CustomPaint(size: const Size(220, 220), painter: _SplashRipple(_loop.value, _intro.value)),
                    Transform.scale(scale: logo.value, child: Transform.rotate(angle: (1 - logo.value) * -0.6, child: const LogoMark(size: 96))),
                  ]),
                ),
                const SizedBox(height: 8),
                Opacity(
                  opacity: word.value,
                  child: Transform.translate(
                    offset: Offset(0, 16 * (1 - word.value)),
                    child: Text('VoxPilot', style: Theme.of(context).textTheme.displaySmall?.copyWith(color: Colors.white, fontSize: 38)),
                  ),
                ),
                const SizedBox(height: 8),
                Opacity(
                  opacity: tag.value,
                  child: Text('AI voice agents · Leads · CRM', style: TextStyle(color: Colors.white.withValues(alpha: 0.7), letterSpacing: 1.4, fontSize: 12.5, fontWeight: FontWeight.w600)),
                ),
              ]),
            ),
          ),
          Positioned(
            left: 0,
            right: 0,
            bottom: 56,
            child: Center(
              child: SizedBox(
                width: 120,
                child: ClipRRect(
                  borderRadius: BorderRadius.circular(99),
                  child: LinearProgressIndicator(minHeight: 3, backgroundColor: Colors.white.withValues(alpha: 0.12), color: VpColors.brand300),
                ),
              ),
            ),
          ),
        ]),
      ),
    );
  }

  Widget _orb(double size, Color c) => Container(
        width: size,
        height: size,
        decoration: BoxDecoration(shape: BoxShape.circle, gradient: RadialGradient(colors: [c, c.withValues(alpha: 0)])),
      );
}

class _SplashRipple extends CustomPainter {
  _SplashRipple(this.t, this.intro);
  final double t;
  final double intro;
  @override
  void paint(Canvas canvas, Size size) {
    final c = size.center(Offset.zero);
    for (var i = 0; i < 3; i++) {
      final p = (t + i / 3) % 1.0;
      canvas.drawCircle(
        c,
        52 + 60 * p,
        Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = 1.5
          ..color = VpColors.brand300.withValues(alpha: (1 - p) * 0.5 * intro),
      );
    }
    // radial voice bars around the logo
    const n = 36;
    for (var i = 0; i < n; i++) {
      final a = i / n * 2 * math.pi;
      final amp = (0.5 + 0.5 * math.sin(t * 2 * math.pi * 2 + i * 0.9)) * intro;
      final r0 = 62.0, r1 = 62.0 + 6 + 16 * amp;
      canvas.drawLine(
        c + Offset(math.cos(a) * r0, math.sin(a) * r0),
        c + Offset(math.cos(a) * r1, math.sin(a) * r1),
        Paint()
          ..strokeWidth = 2.4
          ..strokeCap = StrokeCap.round
          ..color = Color.lerp(VpColors.brand300, const Color(0xFFF9A8D4), i / n)!.withValues(alpha: 0.75 * intro),
      );
    }
  }

  @override
  bool shouldRepaint(_SplashRipple old) => old.t != t || old.intro != intro;
}
