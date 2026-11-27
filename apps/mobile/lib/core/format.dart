import 'package:intl/intl.dart';

final _compact = NumberFormat.compact();
final _int = NumberFormat.decimalPattern();

String fmtInt(num? n) => n == null ? '—' : _int.format(n);
String fmtCompact(num? n) => n == null ? '—' : (n.abs() < 10000 ? _int.format(n) : _compact.format(n));
String fmtPct(num? n, {int digits = 1}) => n == null ? '—' : '${n.toStringAsFixed(digits)}%';

/// 0:42, 3:05, 1:02:10
String fmtDuration(num? seconds) {
  final s = (seconds ?? 0).round();
  final h = s ~/ 3600, m = (s % 3600) ~/ 60, sec = s % 60;
  final ss = sec.toString().padLeft(2, '0');
  return h > 0 ? '$h:${m.toString().padLeft(2, '0')}:$ss' : '$m:$ss';
}

DateTime? parseDate(Object? v) => v is String ? DateTime.tryParse(v)?.toLocal() : null;

String fmtDateTime(Object? v) {
  final d = parseDate(v);
  return d == null ? '—' : DateFormat('d MMM, h:mm a').format(d);
}

String fmtDate(Object? v) {
  final d = parseDate(v);
  return d == null ? '—' : DateFormat('d MMM yyyy').format(d);
}

String fmtRelative(Object? v) {
  final d = parseDate(v);
  if (d == null) return '—';
  final diff = DateTime.now().difference(d);
  if (diff.isNegative) {
    final f = -diff.inMinutes;
    if (f < 60) return 'in ${f}m';
    if (f < 1440) return 'in ${f ~/ 60}h';
    return DateFormat('d MMM').format(d);
  }
  if (diff.inSeconds < 45) return 'just now';
  if (diff.inMinutes < 60) return '${diff.inMinutes}m ago';
  if (diff.inHours < 24) return '${diff.inHours}h ago';
  if (diff.inDays < 7) return '${diff.inDays}d ago';
  return DateFormat('d MMM').format(d);
}

/// snake_case / kebab → "Title case"
String humanize(String? s) {
  if (s == null || s.isEmpty) return '—';
  final t = s.replaceAll(RegExp(r'[_-]+'), ' ').trim();
  return t[0].toUpperCase() + t.substring(1);
}

String fullName(Map<String, dynamic> r, {String fallback = 'Unknown'}) {
  final n = [r['firstName'], r['lastName']].whereType<String>().where((e) => e.trim().isNotEmpty).join(' ');
  if (n.isNotEmpty) return n;
  final alt = r['name'] ?? r['contactName'] ?? r['phone'] ?? r['email'];
  return alt is String && alt.isNotEmpty ? alt : fallback;
}

String initialsOf(String name) {
  final p = name.trim().split(RegExp(r'\s+')).where((e) => e.isNotEmpty).toList();
  if (p.isEmpty) return '?';
  return (p.first[0] + (p.length > 1 ? p.last[0] : '')).toUpperCase();
}

num? asNum(Object? v) => v is num ? v : (v is String ? num.tryParse(v) : null);
