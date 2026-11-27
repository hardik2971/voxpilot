import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../core/api.dart';
import '../core/format.dart';
import '../core/theme.dart';

extension Ctx on BuildContext {
  ThemeData get theme => Theme.of(this);
  TextTheme get text => Theme.of(this).textTheme;
  ColorScheme get colors => Theme.of(this).colorScheme;
  bool get isDark => Theme.of(this).brightness == Brightness.dark;
  void toast(String msg, {bool error = false}) {
    ScaffoldMessenger.of(this)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(
        content: Row(children: [
          Icon(error ? Icons.error_outline_rounded : Icons.check_circle_rounded, color: error ? const Color(0xFFFCA5A5) : const Color(0xFF6EE7B7), size: 20),
          const SizedBox(width: 10),
          Expanded(child: Text(msg)),
        ]),
      ));
  }
}

String errorText(Object e) => e is ApiException ? e.message : 'Something went wrong. Please try again.';

// ---------------------------------------------------------------- Surfaces
class VpCard extends StatelessWidget {
  const VpCard({super.key, required this.child, this.padding = const EdgeInsets.all(16), this.onTap, this.color, this.gradient, this.radius = 20});
  final Widget child;
  final EdgeInsetsGeometry padding;
  final VoidCallback? onTap;
  final Color? color;
  final Gradient? gradient;
  final double radius;

  @override
  Widget build(BuildContext context) {
    final r = BorderRadius.circular(radius);
    return Container(
      decoration: BoxDecoration(
        color: gradient == null ? (color ?? context.colors.surface) : null,
        gradient: gradient,
        borderRadius: r,
        border: gradient == null ? Border.all(color: context.colors.outlineVariant) : null,
        boxShadow: context.isDark ? null : [BoxShadow(color: VpColors.brand900.withValues(alpha: 0.04), blurRadius: 18, offset: const Offset(0, 6))],
      ),
      child: Material(
        type: MaterialType.transparency,
        child: InkWell(borderRadius: r, onTap: onTap, child: Padding(padding: padding, child: child)),
      ),
    );
  }
}

class IconBadge extends StatelessWidget {
  const IconBadge(this.icon, {super.key, this.color = VpColors.brand600, this.size = 40, this.iconSize});
  final IconData icon;
  final Color color;
  final double size;
  final double? iconSize;
  @override
  Widget build(BuildContext context) => Container(
        width: size,
        height: size,
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(size * 0.32),
          gradient: LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: [color.withValues(alpha: 0.18), color.withValues(alpha: 0.08)]),
        ),
        child: Icon(icon, color: color, size: iconSize ?? size * 0.5),
      );
}

class KpiTile extends StatelessWidget {
  const KpiTile({super.key, required this.label, required this.value, required this.icon, required this.color, this.delta, this.onTap});
  final String label;
  final String value;
  final IconData icon;
  final Color color;
  final String? delta;
  final VoidCallback? onTap;
  @override
  Widget build(BuildContext context) => VpCard(
        onTap: onTap,
        padding: const EdgeInsets.all(14),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            IconBadge(icon, color: color, size: 34),
            const Spacer(),
            if (delta != null) Text(delta!, style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: delta!.startsWith('-') ? VpColors.red : VpColors.green)),
          ]),
          const SizedBox(height: 12),
          FittedBox(fit: BoxFit.scaleDown, alignment: Alignment.centerLeft, child: Text(value, style: context.text.headlineSmall?.copyWith(fontSize: 22))),
          const SizedBox(height: 2),
          Text(label, maxLines: 1, overflow: TextOverflow.ellipsis, style: context.text.bodySmall?.copyWith(color: VpColors.ink500)),
        ]),
      );
}

class SectionTitle extends StatelessWidget {
  const SectionTitle(this.title, {super.key, this.action, this.onAction, this.padding = const EdgeInsets.fromLTRB(4, 22, 4, 10)});
  final String title;
  final String? action;
  final VoidCallback? onAction;
  final EdgeInsets padding;
  @override
  Widget build(BuildContext context) => Padding(
        padding: padding,
        child: Row(children: [
          Expanded(child: Text(title, style: context.text.titleMedium?.copyWith(fontSize: 16.5, fontWeight: FontWeight.w700))),
          if (action != null)
            GestureDetector(onTap: onAction, child: Text(action!, style: TextStyle(color: context.colors.primary, fontWeight: FontWeight.w600, fontSize: 13.5))),
        ]),
      );
}

// ---------------------------------------------------------------- Pills & avatars
({Color fg, Color bg}) toneFor(String? status) {
  final s = (status ?? '').toLowerCase();
  if (RegExp(r'hot|won|completed|answered|active|running|published|qualified|booked|positive|success|connected|verified|paid|approved|delivered|read').hasMatch(s)) {
    return (fg: const Color(0xFF047857), bg: VpColors.greenSoft);
  }
  if (RegExp(r'warm|pending|paused|draft|scheduled|in_progress|ringing|queued|neutral|follow|callback|review|processing|trial|sent').hasMatch(s)) {
    return (fg: const Color(0xFFB45309), bg: VpColors.amberSoft);
  }
  if (RegExp(r'cold|lost|failed|busy|no_answer|canceled|cancelled|negative|error|dnc|archived|rejected|suspended|expired|not_interested|voicemail').hasMatch(s)) {
    return (fg: const Color(0xFFB91C1C), bg: VpColors.redSoft);
  }
  if (RegExp(r'new|open|contacted|inbound|outbound|info').hasMatch(s)) return (fg: const Color(0xFF1D4ED8), bg: VpColors.blueSoft);
  return (fg: VpColors.ink600, bg: VpColors.ink100);
}

class StatusPill extends StatelessWidget {
  const StatusPill(this.status, {super.key, this.label, this.dot = false});
  final String? status;
  final String? label;
  final bool dot;
  @override
  Widget build(BuildContext context) {
    final t = toneFor(status);
    final bg = context.isDark ? t.fg.withValues(alpha: 0.22) : t.bg;
    final fg = context.isDark ? Color.lerp(t.fg, Colors.white, 0.55)! : t.fg;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 3.5),
      decoration: BoxDecoration(color: bg, borderRadius: BorderRadius.circular(999)),
      child: Row(mainAxisSize: MainAxisSize.min, children: [
        if (dot) ...[Container(width: 6, height: 6, decoration: BoxDecoration(color: fg, shape: BoxShape.circle)), const SizedBox(width: 5)],
        Text(label ?? humanize(status), style: TextStyle(color: fg, fontSize: 11.5, fontWeight: FontWeight.w700)),
      ]),
    );
  }
}

class Avatar extends StatelessWidget {
  const Avatar(this.name, {super.key, this.size = 42});
  final String name;
  final double size;
  static const _palette = [VpColors.brand600, Color(0xFF0E7490), Color(0xFF059669), Color(0xFFDB2777), Color(0xFFEA580C), Color(0xFF4F46E5)];
  @override
  Widget build(BuildContext context) {
    final c = _palette[name.codeUnits.fold<int>(0, (a, b) => a + b) % _palette.length];
    return Container(
      width: size,
      height: size,
      alignment: Alignment.center,
      decoration: BoxDecoration(shape: BoxShape.circle, gradient: LinearGradient(colors: [c, Color.lerp(c, Colors.white, 0.25)!], begin: Alignment.topLeft, end: Alignment.bottomRight)),
      child: Text(initialsOf(name), style: TextStyle(color: Colors.white, fontWeight: FontWeight.w700, fontSize: size * 0.36)),
    );
  }
}

// ---------------------------------------------------------------- States
class EmptyView extends StatelessWidget {
  const EmptyView({super.key, required this.icon, required this.title, this.message, this.action});
  final IconData icon;
  final String title;
  final String? message;
  final Widget? action;
  @override
  Widget build(BuildContext context) => Center(
        child: Padding(
          padding: const EdgeInsets.all(32),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            Container(
              width: 76,
              height: 76,
              decoration: BoxDecoration(shape: BoxShape.circle, color: context.colors.primary.withValues(alpha: 0.08)),
              child: Icon(icon, size: 34, color: context.colors.primary),
            ),
            const SizedBox(height: 16),
            Text(title, textAlign: TextAlign.center, style: context.text.titleMedium),
            if (message != null) ...[const SizedBox(height: 6), Text(message!, textAlign: TextAlign.center, style: context.text.bodyMedium?.copyWith(color: VpColors.ink500))],
            if (action != null) ...[const SizedBox(height: 18), action!],
          ]),
        ),
      );
}

class ErrorView extends StatelessWidget {
  const ErrorView({super.key, required this.error, required this.onRetry});
  final Object error;
  final VoidCallback onRetry;
  @override
  Widget build(BuildContext context) {
    final denied = error is ApiException && (error as ApiException).status == 403;
    return EmptyView(
      icon: denied ? Icons.lock_outline_rounded : Icons.cloud_off_rounded,
      title: denied ? 'No access' : 'Couldn’t load this',
      message: denied ? 'Your role doesn’t include this area. Ask a workspace owner for access.' : errorText(error),
      action: denied ? null : OutlinedButton.icon(onPressed: onRetry, icon: const Icon(Icons.refresh_rounded), label: const Text('Try again')),
    );
  }
}

/// Animated shimmer placeholder block.
class Skeleton extends StatefulWidget {
  const Skeleton({super.key, this.height = 16, this.width, this.radius = 12});
  final double height;
  final double? width;
  final double radius;
  @override
  State<Skeleton> createState() => _SkeletonState();
}

class _SkeletonState extends State<Skeleton> with SingleTickerProviderStateMixin {
  late final _c = AnimationController(vsync: this, duration: const Duration(milliseconds: 1300))..repeat();
  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final base = context.isDark ? const Color(0xFF221F38) : VpColors.ink100;
    final hi = context.isDark ? const Color(0xFF2E2A47) : VpColors.ink50;
    return AnimatedBuilder(
      animation: _c,
      builder: (_, _) => Container(
        height: widget.height,
        width: widget.width,
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(widget.radius),
          gradient: LinearGradient(
            begin: Alignment(-1.5 + _c.value * 3, 0),
            end: Alignment(-0.5 + _c.value * 3, 0),
            colors: [base, hi, base],
          ),
        ),
      ),
    );
  }
}

class ListSkeleton extends StatelessWidget {
  const ListSkeleton({super.key, this.count = 6});
  final int count;
  @override
  Widget build(BuildContext context) => ListView.separated(
        physics: const NeverScrollableScrollPhysics(),
        padding: const EdgeInsets.all(16),
        itemCount: count,
        separatorBuilder: (_, _) => const SizedBox(height: 12),
        itemBuilder: (_, _) => const Row(children: [
          Skeleton(width: 44, height: 44, radius: 22),
          SizedBox(width: 12),
          Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [Skeleton(height: 14, width: 160), SizedBox(height: 8), Skeleton(height: 12)])),
        ]),
      );
}

// ---------------------------------------------------------------- Motion
/// Animated voice waveform (bars bouncing at different phases).
class Waveform extends StatefulWidget {
  const Waveform({super.key, this.bars = 14, this.color = Colors.white, this.height = 22, this.barWidth = 3, this.active = true});
  final int bars;
  final Color color;
  final double height;
  final double barWidth;
  final bool active;
  @override
  State<Waveform> createState() => _WaveformState();
}

class _WaveformState extends State<Waveform> with SingleTickerProviderStateMixin {
  late final _c = AnimationController(vsync: this, duration: const Duration(milliseconds: 1400));
  @override
  void initState() {
    super.initState();
    if (widget.active) _c.repeat();
  }

  @override
  void didUpdateWidget(Waveform old) {
    super.didUpdateWidget(old);
    if (widget.active && !_c.isAnimating) _c.repeat();
    if (!widget.active && _c.isAnimating) _c.stop();
  }

  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => AnimatedBuilder(
        animation: _c,
        builder: (_, _) => Row(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.center,
          children: List.generate(widget.bars, (i) {
            final phase = (_c.value * 2 * math.pi) + i * 0.62;
            final env = 0.45 + 0.55 * math.sin((i / (widget.bars - 1)) * math.pi);
            final h = widget.height * (0.22 + 0.78 * env * (0.5 + 0.5 * math.sin(phase).abs()));
            return Container(
              width: widget.barWidth,
              height: widget.active ? h : widget.height * 0.25,
              margin: EdgeInsets.symmetric(horizontal: widget.barWidth * 0.45),
              decoration: BoxDecoration(color: widget.color, borderRadius: BorderRadius.circular(widget.barWidth)),
            );
          }),
        ),
      );
}

class PulseDot extends StatefulWidget {
  const PulseDot({super.key, this.color = VpColors.green, this.size = 8});
  final Color color;
  final double size;
  @override
  State<PulseDot> createState() => _PulseDotState();
}

class _PulseDotState extends State<PulseDot> with SingleTickerProviderStateMixin {
  late final _c = AnimationController(vsync: this, duration: const Duration(milliseconds: 1600))..repeat();
  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => SizedBox(
        width: widget.size * 2.4,
        height: widget.size * 2.4,
        child: AnimatedBuilder(
          animation: _c,
          builder: (_, _) => Stack(alignment: Alignment.center, children: [
            Container(
              width: widget.size * (1 + 1.4 * _c.value),
              height: widget.size * (1 + 1.4 * _c.value),
              decoration: BoxDecoration(shape: BoxShape.circle, color: widget.color.withValues(alpha: 0.35 * (1 - _c.value))),
            ),
            Container(width: widget.size, height: widget.size, decoration: BoxDecoration(shape: BoxShape.circle, color: widget.color)),
          ]),
        ),
      );
}

/// Fades + slides its child in once, staggered by [index].
class Reveal extends StatefulWidget {
  const Reveal({super.key, required this.child, this.index = 0, this.offset = 18});
  final Widget child;
  final int index;
  final double offset;
  @override
  State<Reveal> createState() => _RevealState();
}

class _RevealState extends State<Reveal> with SingleTickerProviderStateMixin {
  late final _c = AnimationController(vsync: this, duration: const Duration(milliseconds: 520));
  @override
  void initState() {
    super.initState();
    Future.delayed(Duration(milliseconds: 45 * widget.index.clamp(0, 12)), () {
      if (mounted) _c.forward();
    });
  }

  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final a = CurvedAnimation(parent: _c, curve: Curves.easeOutCubic);
    return AnimatedBuilder(
      animation: a,
      child: widget.child,
      builder: (_, child) => Opacity(opacity: a.value, child: Transform.translate(offset: Offset(0, widget.offset * (1 - a.value)), child: child)),
    );
  }
}

/// Small key/value row used on detail screens.
class InfoRow extends StatelessWidget {
  const InfoRow(this.label, this.value, {super.key, this.icon});
  final String label;
  final String value;
  final IconData? icon;
  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 9),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          if (icon != null) ...[Icon(icon, size: 18, color: VpColors.ink400), const SizedBox(width: 10)],
          SizedBox(width: 110, child: Text(label, style: context.text.bodyMedium?.copyWith(color: VpColors.ink500))),
          Expanded(child: Text(value, style: context.text.bodyMedium?.copyWith(fontWeight: FontWeight.w600, color: context.colors.onSurface))),
        ]),
      );
}
