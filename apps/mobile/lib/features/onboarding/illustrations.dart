// ignore_for_file: unused_element_parameter
import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../../core/theme.dart';

/// Premium animated illustrations for onboarding — drawn in code (no image assets),
/// so they stay crisp at any size and animate smoothly. Each takes a looping [t] in 0..1.

// ------------------------------------------------------------------ shared bits
class _Glass extends StatelessWidget {
  const _Glass({required this.child, this.padding = const EdgeInsets.all(12), this.radius = 18, this.width});
  final Widget child;
  final EdgeInsets padding;
  final double radius;
  final double? width;
  @override
  Widget build(BuildContext context) => Container(
        width: width,
        padding: padding,
        decoration: BoxDecoration(
          color: Colors.white.withValues(alpha: 0.10),
          borderRadius: BorderRadius.circular(radius),
          border: Border.all(color: Colors.white.withValues(alpha: 0.18)),
          boxShadow: [BoxShadow(color: Colors.black.withValues(alpha: 0.18), blurRadius: 24, offset: const Offset(0, 12))],
        ),
        child: child,
      );
}

class _Card extends StatelessWidget {
  const _Card({required this.child, this.padding = const EdgeInsets.all(12), this.width});
  final Widget child;
  final EdgeInsets padding;
  final double? width;
  @override
  Widget build(BuildContext context) => Container(
        width: width,
        padding: padding,
        decoration: BoxDecoration(
          color: Colors.white,
          borderRadius: BorderRadius.circular(16),
          boxShadow: [BoxShadow(color: VpColors.brand900.withValues(alpha: 0.35), blurRadius: 28, offset: const Offset(0, 14))],
        ),
        child: child,
      );
}

double _seg(double t, double a, double b) => ((t - a) / (b - a)).clamp(0.0, 1.0);
double _ease(double x) => Curves.easeOutCubic.transform(x.clamp(0.0, 1.0));

class _Bars extends StatelessWidget {
  const _Bars({required this.t, this.count = 22, this.height = 46, this.color = Colors.white, this.width = 4});
  final double t;
  final int count;
  final double height;
  final Color color;
  final double width;
  @override
  Widget build(BuildContext context) => Row(
        mainAxisSize: MainAxisSize.min,
        children: List.generate(count, (i) {
          final env = 0.35 + 0.65 * math.sin(i / (count - 1) * math.pi);
          final v = 0.5 + 0.5 * math.sin(t * math.pi * 8 + i * 0.7);
          return Container(
            width: width,
            height: math.max(4, height * env * (0.25 + 0.75 * v)),
            margin: EdgeInsets.symmetric(horizontal: width * 0.45),
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(width),
              gradient: LinearGradient(begin: Alignment.bottomCenter, end: Alignment.topCenter, colors: [color.withValues(alpha: 0.65), color]),
            ),
          );
        }),
      );
}

/// Soft concentric rings that ripple outward (radar / call pulse).
class _RipplePainter extends CustomPainter {
  _RipplePainter(this.t, this.color);
  final double t;
  final Color color;
  @override
  void paint(Canvas canvas, Size size) {
    final c = size.center(Offset.zero);
    final maxR = size.shortestSide / 2;
    for (var i = 0; i < 3; i++) {
      final p = (t + i / 3) % 1.0;
      final paint = Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = 1.6
        ..color = color.withValues(alpha: (1 - p) * 0.55);
      canvas.drawCircle(c, maxR * (0.28 + 0.72 * p), paint);
    }
  }

  @override
  bool shouldRepaint(_RipplePainter old) => old.t != t;
}

// ------------------------------------------------------------------ 1. AI voice agents
class VoiceAgentArt extends StatelessWidget {
  const VoiceAgentArt({super.key, required this.t});
  final double t;
  @override
  Widget build(BuildContext context) {
    final b1 = _ease(_seg(t, 0.08, 0.2));
    final b2 = _ease(_seg(t, 0.3, 0.42));
    final b3 = _ease(_seg(t, 0.52, 0.64));
    final fade = 1 - _seg(t, 0.92, 1.0);
    Widget bubble(String s, double p, {bool me = false}) => Opacity(
          opacity: p * fade,
          child: Transform.translate(
            offset: Offset(0, 14 * (1 - p)),
            child: Align(
              alignment: me ? Alignment.centerRight : Alignment.centerLeft,
              child: Container(
                constraints: const BoxConstraints(maxWidth: 210),
                margin: const EdgeInsets.only(bottom: 8),
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
                decoration: BoxDecoration(
                  color: me ? VpColors.ink900 : VpColors.brand50,
                  borderRadius: BorderRadius.only(
                    topLeft: const Radius.circular(14),
                    topRight: const Radius.circular(14),
                    bottomLeft: Radius.circular(me ? 14 : 4),
                    bottomRight: Radius.circular(me ? 4 : 14),
                  ),
                ),
                child: Text(s, style: TextStyle(fontSize: 12, height: 1.35, color: me ? Colors.white : VpColors.ink800, fontWeight: FontWeight.w500)),
              ),
            ),
          ),
        );
    return Stack(alignment: Alignment.center, clipBehavior: Clip.none, children: [
      Positioned.fill(child: CustomPaint(painter: _RipplePainter(t * 2 % 1, Colors.white))),
      _Card(
        width: 280,
        padding: const EdgeInsets.fromLTRB(14, 14, 14, 8),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Row(children: [
            Container(
              width: 38,
              height: 38,
              decoration: BoxDecoration(gradient: VpColors.heroGradient, borderRadius: BorderRadius.circular(12)),
              child: const Icon(Icons.smart_toy_rounded, color: Colors.white, size: 20),
            ),
            const SizedBox(width: 10),
            const Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text('Ava — Sales Agent', style: TextStyle(fontWeight: FontWeight.w700, fontSize: 13.5, color: VpColors.ink900)),
                Text('Live call · English', style: TextStyle(fontSize: 11, color: VpColors.ink500)),
              ]),
            ),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
              decoration: BoxDecoration(gradient: VpColors.heroGradient, borderRadius: BorderRadius.circular(10)),
              child: _Bars(t: t, count: 7, height: 14, width: 2.4),
            ),
          ]),
          const SizedBox(height: 12),
          bubble('Hi Olivia, this is Ava. Do you have two minutes?', b1),
          bubble('Sure — do you offer financing?', b2, me: true),
          bubble('Yes! \$0-down plans. Shall I book a consultation?', b3),
          Opacity(
            opacity: _ease(_seg(t, 0.7, 0.8)) * fade,
            child: Container(
              margin: const EdgeInsets.only(top: 2, bottom: 6),
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 7),
              decoration: BoxDecoration(color: VpColors.brand50, borderRadius: BorderRadius.circular(99), border: Border.all(color: VpColors.brand100)),
              child: const Row(mainAxisSize: MainAxisSize.min, children: [
                Icon(Icons.auto_awesome_rounded, size: 14, color: VpColors.brand600),
                SizedBox(width: 6),
                Flexible(child: Text('Answered from knowledge base', style: TextStyle(color: VpColors.brand700, fontSize: 11.5, fontWeight: FontWeight.w600))),
              ]),
            ),
          ),
        ]),
      ),
    ]);
  }
}

// ------------------------------------------------------------------ 2. Campaigns: auto-dial many leads
class CampaignArt extends StatelessWidget {
  const CampaignArt({super.key, required this.t});
  final double t;
  static const _people = ['OM', 'JR', 'AK', 'LS', 'PT', 'MB'];
  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(builder: (context, box) {
      const chipH = 44.0, gap = 22.0;
      final size = math.min(box.maxWidth, box.maxHeight - chipH - gap);
      final r = size * 0.36;
      return Column(mainAxisSize: MainAxisSize.min, children: [
        SizedBox(
        width: size,
        height: size,
        child: Stack(alignment: Alignment.center, children: [
        Positioned.fill(child: CustomPaint(painter: _OrbitPainter(t, r))),
        for (var i = 0; i < _people.length; i++) _orbiting(i, r),
        Container(
          width: 92,
          height: 92,
          decoration: BoxDecoration(
            shape: BoxShape.circle,
            gradient: const LinearGradient(colors: [Colors.white, VpColors.brand100], begin: Alignment.topLeft, end: Alignment.bottomRight),
            boxShadow: [BoxShadow(color: VpColors.brand400.withValues(alpha: 0.6), blurRadius: 40)],
          ),
          child: Transform.rotate(angle: math.sin(t * math.pi * 12) * 0.12, child: const Icon(Icons.campaign_rounded, size: 42, color: VpColors.brand700)),
        ),
      ]),
        ),
        const SizedBox(height: gap),
        SizedBox(
          height: chipH,
          child: _Glass(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
            child: Row(mainAxisSize: MainAxisSize.min, children: [
              const Icon(Icons.phone_in_talk_rounded, color: Colors.white, size: 16),
              const SizedBox(width: 8),
              Text('${(120 + t * 380).round()} calls today', style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w700, fontSize: 13)),
              const SizedBox(width: 10),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
                decoration: BoxDecoration(color: VpColors.green, borderRadius: BorderRadius.circular(99)),
                child: const Text('Running', style: TextStyle(color: Colors.white, fontSize: 10.5, fontWeight: FontWeight.w700)),
              ),
            ]),
          ),
        ),
      ]);
    });
  }

  Widget _orbiting(int i, double r) {
    final a = (i / _people.length) * 2 * math.pi + t * 2 * math.pi * 0.25 - math.pi / 2;
    final active = ((t * _people.length * 2).floor() % _people.length) == i;
    final connected = ((t * _people.length * 2).floor() + 3) % _people.length == i;
    final color = active ? VpColors.amber : (connected ? VpColors.green : Colors.white);
    return Transform.translate(
      offset: Offset(math.cos(a) * r, math.sin(a) * r),
      child: AnimatedScale(
        duration: const Duration(milliseconds: 300),
        scale: active ? 1.15 : 1,
        child: Stack(clipBehavior: Clip.none, children: [
          Container(
            width: 46,
            height: 46,
            alignment: Alignment.center,
            decoration: BoxDecoration(
              shape: BoxShape.circle,
              color: Colors.white.withValues(alpha: 0.14),
              border: Border.all(color: color.withValues(alpha: 0.9), width: 2),
            ),
            child: Text(_people[i], style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w700, fontSize: 13)),
          ),
          if (active || connected)
            Positioned(
              right: -4,
              top: -4,
              child: Container(
                width: 20,
                height: 20,
                decoration: BoxDecoration(color: color, shape: BoxShape.circle, border: Border.all(color: Colors.white, width: 2)),
                child: Icon(active ? Icons.ring_volume_rounded : Icons.check_rounded, size: 11, color: Colors.white),
              ),
            ),
        ]),
      ),
    );
  }
}

class _OrbitPainter extends CustomPainter {
  _OrbitPainter(this.t, this.r);
  final double t;
  final double r;
  @override
  void paint(Canvas canvas, Size size) {
    final c = size.center(Offset.zero);
    final dash = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.2
      ..color = Colors.white.withValues(alpha: 0.25);
    const n = 60;
    for (var i = 0; i < n; i += 2) {
      final a0 = i / n * 2 * math.pi + t * 0.6;
      canvas.drawArc(Rect.fromCircle(center: c, radius: r), a0, math.pi / n, false, dash);
    }
    // travelling "signal" dot from centre to the ringing contact
    final idx = (t * 12).floor() % 6;
    final local = (t * 12) % 1;
    final a = (idx / 6) * 2 * math.pi + t * 2 * math.pi * 0.25 - math.pi / 2;
    final p = Offset.lerp(c, c + Offset(math.cos(a) * r, math.sin(a) * r), Curves.easeInOut.transform(local))!;
    canvas.drawCircle(p, 4, Paint()..color = const Color(0xFFFDE68A));
    canvas.drawCircle(p, 9, Paint()..color = const Color(0xFFFDE68A).withValues(alpha: 0.25));
  }

  @override
  bool shouldRepaint(_OrbitPainter old) => old.t != t;
}

// ------------------------------------------------------------------ 3. Lead intelligence & CRM
class LeadArt extends StatelessWidget {
  const LeadArt({super.key, required this.t});
  final double t;
  @override
  Widget build(BuildContext context) {
    final score = (_ease(_seg(t, 0.05, 0.45)) * 86).round();
    final move = _ease(_seg(t, 0.5, 0.72));
    final fade = 1 - _seg(t, 0.93, 1.0);
    return Stack(alignment: Alignment.center, clipBehavior: Clip.none, children: [
      // pipeline columns
      Positioned(
        top: 0,
        child: Row(children: [
          for (final (i, s) in ['New', 'Qualified', 'Booked'].indexed)
            Container(
              width: 92,
              height: 150,
              margin: const EdgeInsets.symmetric(horizontal: 4),
              padding: const EdgeInsets.all(8),
              decoration: BoxDecoration(
                color: Colors.white.withValues(alpha: i == 2 ? 0.16 : 0.08),
                borderRadius: BorderRadius.circular(14),
                border: Border.all(color: Colors.white.withValues(alpha: 0.16)),
              ),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(s, style: const TextStyle(color: Colors.white, fontSize: 11, fontWeight: FontWeight.w700)),
                const SizedBox(height: 8),
                for (var k = 0; k < 2; k++)
                  Container(height: 22, margin: const EdgeInsets.only(bottom: 6), decoration: BoxDecoration(color: Colors.white.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(7))),
              ]),
            ),
        ]),
      ),
      // the lead card travelling from "Qualified" to "Booked"
      Positioned(
        top: 64,
        left: null,
        child: Transform.translate(
          offset: Offset(-48 + move * 100, 0),
          child: Opacity(
            opacity: fade,
            child: _Card(
              width: 150,
              padding: const EdgeInsets.all(10),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
                Row(children: [
                  const CircleAvatar(radius: 12, backgroundColor: VpColors.brand600, child: Text('OM', style: TextStyle(fontSize: 9, color: Colors.white, fontWeight: FontWeight.w700))),
                  const SizedBox(width: 6),
                  const Expanded(child: Text('Olivia M.', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: VpColors.ink900))),
                  Icon(Icons.local_fire_department_rounded, size: 16, color: score > 70 ? VpColors.red : VpColors.ink300),
                ]),
                const SizedBox(height: 6),
                Text(move > 0.5 ? 'Appointment booked' : 'Asked about financing', style: const TextStyle(fontSize: 10.5, color: VpColors.ink500)),
              ]),
            ),
          ),
        ),
      ),
      // score gauge
      Positioned(
        bottom: 0,
        child: _Glass(
          padding: const EdgeInsets.fromLTRB(14, 12, 18, 12),
          child: Row(mainAxisSize: MainAxisSize.min, children: [
            SizedBox(
              width: 58,
              height: 58,
              child: CustomPaint(
                painter: _GaugePainter(score / 100),
                child: Center(child: Text('$score', style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w800, fontSize: 18))),
              ),
            ),
            const SizedBox(width: 12),
            Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
              const Text('Lead score', style: TextStyle(color: Colors.white70, fontSize: 11)),
              Text(score > 70 ? 'Hot lead 🔥' : score > 40 ? 'Warm lead' : 'Scoring…', style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w700, fontSize: 14)),
              const SizedBox(height: 2),
              const Text('Sentiment: Positive', style: TextStyle(color: Color(0xFF6EE7B7), fontSize: 11, fontWeight: FontWeight.w600)),
            ]),
          ]),
        ),
      ),
    ]);
  }
}

class _GaugePainter extends CustomPainter {
  _GaugePainter(this.v);
  final double v;
  @override
  void paint(Canvas canvas, Size size) {
    final rect = Offset.zero & size;
    final bg = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 6
      ..strokeCap = StrokeCap.round
      ..color = Colors.white.withValues(alpha: 0.18);
    final fg = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 6
      ..strokeCap = StrokeCap.round
      ..shader = const SweepGradient(colors: [Color(0xFFFDE68A), Color(0xFFF472B6), Color(0xFFA78BFA)]).createShader(rect);
    canvas.drawArc(rect.deflate(4), -math.pi / 2, 2 * math.pi, false, bg);
    canvas.drawArc(rect.deflate(4), -math.pi / 2, 2 * math.pi * v, false, fg);
  }

  @override
  bool shouldRepaint(_GaugePainter old) => old.v != v;
}

// ------------------------------------------------------------------ 4. Analytics
class AnalyticsArt extends StatelessWidget {
  const AnalyticsArt({super.key, required this.t});
  final double t;
  @override
  Widget build(BuildContext context) {
    final draw = _ease(_seg(t, 0.05, 0.55));
    final fade = 1 - _seg(t, 0.93, 1.0);
    return Stack(alignment: Alignment.center, clipBehavior: Clip.none, children: [
      _Card(
        width: 290,
        padding: const EdgeInsets.fromLTRB(14, 14, 14, 12),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
          Row(children: [
            const Text('Call performance', style: TextStyle(fontWeight: FontWeight.w700, fontSize: 13.5, color: VpColors.ink900)),
            const Spacer(),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
              decoration: BoxDecoration(color: VpColors.greenSoft, borderRadius: BorderRadius.circular(99)),
              child: Text('+${(draw * 24).round()}%', style: const TextStyle(color: Color(0xFF047857), fontSize: 11, fontWeight: FontWeight.w700)),
            ),
          ]),
          const SizedBox(height: 10),
          SizedBox(height: 110, width: double.infinity, child: CustomPaint(painter: _LineChartPainter(draw * fade + (1 - fade) * draw))),
          const SizedBox(height: 10),
          Row(children: [
            _stat('Answered', '${(draw * 68).round()}%', VpColors.brand600),
            _stat('Qualified', '${(draw * 27.1).toStringAsFixed(1)}%', VpColors.green),
            _stat('Booked', '${(draw * 286).round()}', VpColors.pink),
          ]),
        ]),
      ),
      Positioned(
        top: -26,
        right: -8,
        child: Opacity(
          opacity: _ease(_seg(t, 0.55, 0.68)) * fade,
          child: _Glass(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
            child: const Row(mainAxisSize: MainAxisSize.min, children: [
              Icon(Icons.insights_rounded, color: Colors.white, size: 16),
              SizedBox(width: 6),
              Text('Best time: Tue 10–12', style: TextStyle(color: Colors.white, fontSize: 11.5, fontWeight: FontWeight.w600)),
            ]),
          ),
        ),
      ),
    ]);
  }

  Widget _stat(String l, String v, Color c) => Expanded(
        child: Row(children: [
          Container(width: 4, height: 26, decoration: BoxDecoration(color: c, borderRadius: BorderRadius.circular(4))),
          const SizedBox(width: 6),
          Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(v, style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 13, color: VpColors.ink900)),
            Text(l, style: const TextStyle(fontSize: 10, color: VpColors.ink500)),
          ]),
        ]),
      );
}

class _LineChartPainter extends CustomPainter {
  _LineChartPainter(this.p);
  final double p;
  static const _pts = [0.25, 0.32, 0.28, 0.45, 0.4, 0.62, 0.58, 0.8, 0.72, 0.9];
  static const _bars = [0.3, 0.42, 0.36, 0.55, 0.48, 0.7, 0.62, 0.78, 0.7, 0.86];
  @override
  void paint(Canvas canvas, Size s) {
    final grid = Paint()..color = VpColors.ink100;
    for (var i = 1; i < 4; i++) {
      canvas.drawLine(Offset(0, s.height * i / 4), Offset(s.width, s.height * i / 4), grid);
    }
    final w = s.width / _pts.length;
    for (var i = 0; i < _bars.length; i++) {
      final h = s.height * _bars[i] * 0.7 * p;
      canvas.drawRRect(
        RRect.fromRectAndRadius(Rect.fromLTWH(i * w + w * 0.28, s.height - h, w * 0.44, h), const Radius.circular(3)),
        Paint()..color = VpColors.brand100,
      );
    }
    final path = Path();
    for (var i = 0; i < _pts.length; i++) {
      final o = Offset(i * w + w / 2, s.height * (1 - _pts[i]));
      if (i == 0) {
        path.moveTo(o.dx, o.dy);
      } else {
        final prev = Offset((i - 1) * w + w / 2, s.height * (1 - _pts[i - 1]));
        path.cubicTo((prev.dx + o.dx) / 2, prev.dy, (prev.dx + o.dx) / 2, o.dy, o.dx, o.dy);
      }
    }
    final metric = path.computeMetrics().first;
    final drawn = metric.extractPath(0, metric.length * p);
    final fill = Path.from(drawn)
      ..lineTo(metric.getTangentForOffset(metric.length * p)?.position.dx ?? 0, s.height)
      ..lineTo(w / 2, s.height)
      ..close();
    canvas.drawPath(
      fill,
      Paint()
        ..shader = LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [VpColors.brand500.withValues(alpha: 0.32), VpColors.brand500.withValues(alpha: 0)])
            .createShader(Offset.zero & s),
    );
    canvas.drawPath(
      drawn,
      Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = 3
        ..strokeCap = StrokeCap.round
        ..color = VpColors.brand600,
    );
    final tip = metric.getTangentForOffset(metric.length * p)?.position;
    if (tip != null && p > 0.02) {
      canvas.drawCircle(tip, 7, Paint()..color = VpColors.brand600.withValues(alpha: 0.2));
      canvas.drawCircle(tip, 4, Paint()..color = VpColors.brand600);
    }
  }

  @override
  bool shouldRepaint(_LineChartPainter old) => old.p != p;
}

// ------------------------------------------------------------------ splash logo mark
class LogoMark extends StatelessWidget {
  const LogoMark({super.key, this.size = 84, this.round = false});
  final double size;
  /// Circle instead of the rounded square (used on the splash screen).
  final bool round;
  @override
  Widget build(BuildContext context) => Container(
        width: size,
        height: size,
        decoration: BoxDecoration(
          shape: round ? BoxShape.circle : BoxShape.rectangle,
          borderRadius: round ? null : BorderRadius.circular(size * 0.3),
          gradient: const LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: [Color(0xFFA78BFA), VpColors.brand600, VpColors.brand800]),
          boxShadow: [BoxShadow(color: VpColors.brand500.withValues(alpha: 0.55), blurRadius: size * 0.5, offset: Offset(0, size * 0.12))],
        ),
        child: CustomPaint(painter: _SparklePainter()),
      );
}

/// The VoxPilot sparkle (same artwork as the launcher icon).
class _SparklePainter extends CustomPainter {
  Path _star(double cx, double cy, double r) {
    final k = r * 0.14; // curve tightness
    return Path()
      ..moveTo(cx, cy - r)
      ..cubicTo(cx + k, cy - k, cx + k, cy - k, cx + r, cy)
      ..cubicTo(cx + k, cy + k, cx + k, cy + k, cx, cy + r)
      ..cubicTo(cx - k, cy + k, cx - k, cy + k, cx - r, cy)
      ..cubicTo(cx - k, cy - k, cx - k, cy - k, cx, cy - r)
      ..close();
  }

  @override
  void paint(Canvas canvas, Size s) {
    final w = s.width;
    canvas.drawPath(_star(w * 0.47, w * 0.53, w * 0.27), Paint()..color = Colors.white);
    canvas.drawPath(_star(w * 0.72, w * 0.28, w * 0.1), Paint()..color = const Color(0xFFFDE68A));
  }

  @override
  bool shouldRepaint(_SparklePainter old) => false;
}
