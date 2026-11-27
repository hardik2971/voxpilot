import 'dart:async';

import 'package:flutter/material.dart';
import 'package:just_audio/just_audio.dart';
import 'package:provider/provider.dart';

import '../../core/api.dart';
import '../../core/format.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/common.dart';
import '../../widgets/loaders.dart';
import '../contacts/contacts_screen.dart';

const _terminal = {'completed', 'busy', 'no_answer', 'failed', 'canceled'};

void openCall(BuildContext context, String id) => Navigator.of(context).push(MaterialPageRoute(builder: (_) => CallDetailScreen(id: id)));

String dispositionLabel(String? d) => switch (d) {
      'appointment_booked' => 'Booked',
      'callback_requested' => 'Callback',
      'not_interested' => 'Not interested',
      'do_not_call' => 'Do not call',
      'no_answer' => 'No answer',
      'wrong_number' => 'Wrong number',
      _ => humanize(d),
    };

class CallsScreen extends StatelessWidget {
  const CallsScreen({super.key});

  static final _filters = <({String? value, String label})>[
    (value: null, label: 'All'),
    (value: 'd:qualified', label: 'Qualified'),
    (value: 'd:appointment_booked', label: 'Booked'),
    (value: 'd:callback_requested', label: 'Callbacks'),
    (value: 'dir:inbound', label: 'Inbound'),
    (value: 'ch:widget', label: 'Website'),
    (value: 's:no_answer,busy,failed', label: 'Missed'),
  ];

  @override
  Widget build(BuildContext context) {
    final api = context.read<Session>().api;
    return Scaffold(
      appBar: AppBar(title: const Text('Calls')),
      body: PagedList<Map<String, dynamic>>(
        searchHint: 'Search name, number or transcript',
        filters: _filters,
        fetch: (page, q, f) async {
          final query = <String, dynamic>{'page': page, 'pageSize': 25, 'q': q};
          if (f != null) {
            final [k, v] = f.split(':');
            query[switch (k) { 'd' => 'disposition', 'dir' => 'direction', 'ch' => 'channel', _ => 'status' }] = v;
          }
          return Paged.from(await api.get('/calls', query) as Map<String, dynamic>, (j) => j);
        },
        empty: const EmptyView(icon: Icons.phone_disabled_rounded, title: 'No calls found', message: 'Calls from campaigns, inbound numbers and your website widget appear here.'),
        itemBuilder: (_, c, _, _) => CallTile(c),
      ),
    );
  }
}

class CallTile extends StatelessWidget {
  const CallTile(this.c, {super.key, this.flat = false});
  final Map<String, dynamic> c;
  final bool flat;

  @override
  Widget build(BuildContext context) {
    final name = fullName(c, fallback: (c['direction'] == 'inbound' ? c['fromNumber'] : c['toNumber']) as String? ?? 'Unknown');
    final live = !_terminal.contains(c['status']);
    final inbound = c['direction'] == 'inbound';
    final channel = c['channel'] as String?;
    final content = Row(children: [
      Stack(clipBehavior: Clip.none, children: [
        Avatar(name, size: 44),
        Positioned(
          right: -3,
          bottom: -3,
          child: Container(
            padding: const EdgeInsets.all(3),
            decoration: BoxDecoration(color: context.colors.surface, shape: BoxShape.circle),
            child: Icon(
              channel == 'widget' ? Icons.language_rounded : (inbound ? Icons.call_received_rounded : Icons.call_made_rounded),
              size: 13,
              color: inbound ? VpColors.blue : VpColors.brand600,
            ),
          ),
        ),
      ]),
      const SizedBox(width: 12),
      Expanded(
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            Flexible(child: Text(name, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 15))),
            if (c['isTest'] == true) ...[const SizedBox(width: 6), const StatusPill('info', label: 'Test')],
          ]),
          const SizedBox(height: 3),
          Text(
            [c['agentName'], c['campaignName']].whereType<String>().join(' · ').ifEmpty(fmtRelative(c['createdAt'])),
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: const TextStyle(fontSize: 12.5, color: VpColors.ink500),
          ),
        ]),
      ),
      const SizedBox(width: 8),
      Column(crossAxisAlignment: CrossAxisAlignment.end, children: [
        live
            ? const StatusPill('in_progress', label: 'Live', dot: true)
            : (c['leadTemperature'] != null
                ? StatusPill(c['leadTemperature'] as String, label: '${humanize(c['leadTemperature'] as String)}${c['leadScore'] != null ? ' · ${c['leadScore']}' : ''}')
                : StatusPill(c['disposition'] as String? ?? c['status'] as String?, label: dispositionLabel(c['disposition'] as String? ?? c['status'] as String?))),
        const SizedBox(height: 5),
        Text('${fmtDuration(asNum(c['durationSec']))} · ${fmtRelative(c['createdAt'])}', style: const TextStyle(fontSize: 11.5, color: VpColors.ink400)),
      ]),
    ]);
    if (flat) {
      return InkWell(onTap: () => openCall(context, c['id'] as String), child: Padding(padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12), child: content));
    }
    return VpCard(onTap: () => openCall(context, c['id'] as String), padding: const EdgeInsets.all(14), child: content);
  }
}

extension on String {
  String ifEmpty(String other) => isEmpty ? other : this;
}

// ------------------------------------------------------------------ Detail
class CallDetailScreen extends StatefulWidget {
  const CallDetailScreen({super.key, required this.id});
  final String id;
  @override
  State<CallDetailScreen> createState() => _CallDetailScreenState();
}

class _CallDetailScreenState extends State<CallDetailScreen> {
  Map<String, dynamic>? _call;
  List<Map<String, dynamic>> _segments = const [];
  List<Map<String, dynamic>> _sources = const [];
  Object? _error;
  Timer? _poll;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _poll?.cancel();
    super.dispose();
  }

  bool get _live => _call != null && !_terminal.contains(_call!['status']);

  Future<void> _load() async {
    final api = context.read<Session>().api;
    try {
      final c = (await api.get('/calls/${widget.id}') as Map).cast<String, dynamic>();
      var segs = const <Map<String, dynamic>>[];
      var sources = const <Map<String, dynamic>>[];
      final perms = (c['permissions'] as Map?) ?? const {};
      if (!_terminal.contains(c['status'])) {
        segs = ((c['liveConversation'] as List?) ?? const []).cast<Map<String, dynamic>>();
      } else if (perms['transcripts'] == true) {
        try {
          final t = (await api.get('/calls/${widget.id}/transcript') as Map).cast<String, dynamic>();
          segs = (((t['transcript'] as Map?)?['segments'] as List?) ?? const []).cast<Map<String, dynamic>>();
          sources = ((t['sources'] as List?) ?? const []).cast<Map<String, dynamic>>();
        } catch (_) {}
      }
      if (!mounted) return;
      setState(() {
        _call = c;
        _segments = segs;
        _sources = sources;
        _error = null;
      });
      _poll?.cancel();
      if (_live) _poll = Timer(const Duration(seconds: 3), _load);
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _hangup() async {
    try {
      await context.read<Session>().api.post('/calls/${widget.id}/hangup');
      if (mounted) context.toast('Call ended');
      _load();
    } catch (e) {
      if (mounted) context.toast(errorText(e), error: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final c = _call;
    return Scaffold(
      appBar: AppBar(
        title: const Text('Call details'),
        actions: [
          if (_live && context.read<Session>().can('campaigns.manage'))
            TextButton.icon(onPressed: _hangup, icon: const Icon(Icons.call_end_rounded, color: VpColors.red), label: const Text('End', style: TextStyle(color: VpColors.red))),
        ],
      ),
      body: c == null
          ? (_error != null ? ErrorView(error: _error!, onRetry: _load) : const ListSkeleton())
          : RefreshIndicator(
              onRefresh: _load,
              child: ListView(padding: const EdgeInsets.fromLTRB(16, 4, 16, 40), children: [
                _hero(c),
                if (c['recording'] != null && (c['permissions'] as Map?)?['recordings'] == true) ...[const SizedBox(height: 14), _RecordingPlayer(callId: widget.id, durationSec: asNum((c['recording'] as Map)['durationSec']) ?? asNum(c['durationSec']) ?? 0)],
                if (c['insights'] != null) ...[SectionTitle('AI insights'), _insights((c['insights'] as Map).cast<String, dynamic>())],
                SectionTitle(_live ? 'Live conversation' : 'Transcript'),
                _segments.isEmpty
                    ? VpCard(
                        child: Text(
                          (c['permissions'] as Map?)?['transcripts'] == true ? (_live ? 'Waiting for the conversation to start…' : 'No transcript for this call.') : 'Your role can’t view transcripts.',
                          style: const TextStyle(color: VpColors.ink500),
                        ),
                      )
                    : _Transcript(segments: _segments, agentName: c['agentName'] as String? ?? 'Agent', live: _live),
                if (_sources.isNotEmpty) ...[
                  SectionTitle('Knowledge used'),
                  Wrap(spacing: 8, runSpacing: 8, children: [
                    for (final s in {for (final s in _sources) s['sourceName']: s}.values)
                      Chip(avatar: const Icon(Icons.menu_book_rounded, size: 16), label: Text('${s['sourceName']}')),
                  ]),
                ],
                SectionTitle('Details'),
                VpCard(
                  child: Column(children: [
                    InfoRow('Direction', humanize(c['direction'] as String?), icon: Icons.swap_horiz_rounded),
                    InfoRow('Channel', humanize(c['channel'] as String?), icon: Icons.podcasts_rounded),
                    InfoRow('From', '${c['fromNumber'] ?? '—'}', icon: Icons.call_made_rounded),
                    InfoRow('To', '${c['toNumber'] ?? '—'}', icon: Icons.call_received_rounded),
                    InfoRow('Agent', '${c['agentName'] ?? '—'}', icon: Icons.smart_toy_outlined),
                    if (c['campaignName'] != null) InfoRow('Campaign', '${c['campaignName']}', icon: Icons.campaign_outlined),
                    InfoRow('Started', fmtDateTime(c['startedAt'] ?? c['createdAt']), icon: Icons.schedule_rounded),
                    InfoRow('Credits', fmtInt(asNum(c['creditsCharged'])), icon: Icons.bolt_rounded),
                    if (c['failureReason'] != null) InfoRow('Failure', '${c['failureReason']}', icon: Icons.error_outline_rounded),
                  ]),
                ),
                if (((c['events'] as List?) ?? const []).isNotEmpty) ...[
                  SectionTitle('Timeline'),
                  VpCard(child: _Timeline(((c['events'] as List?) ?? const []).cast<Map<String, dynamic>>())),
                ],
              ]),
            ),
    );
  }

  Widget _hero(Map<String, dynamic> c) {
    final name = fullName(c, fallback: (c['direction'] == 'inbound' ? c['fromNumber'] : c['toNumber']) as String? ?? 'Unknown');
    return VpCard(
      gradient: VpColors.heroGradient,
      padding: const EdgeInsets.all(18),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          Avatar(name, size: 50),
          const SizedBox(width: 12),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(name, style: const TextStyle(color: Colors.white, fontSize: 18, fontWeight: FontWeight.w800)),
              if (c['company'] != null) Text('${c['company']}', style: TextStyle(color: Colors.white.withValues(alpha: 0.7))),
            ]),
          ),
          if (_live) const Waveform(bars: 8, height: 22, color: Colors.white),
        ]),
        const SizedBox(height: 16),
        Row(children: [
          _stat('Duration', fmtDuration(asNum(c['durationSec']))),
          _stat('Outcome', _live ? 'Live' : dispositionLabel(c['disposition'] as String? ?? c['status'] as String?)),
          _stat('Lead score', c['leadScore'] == null ? '—' : '${c['leadScore']}${c['leadTemperature'] != null ? ' · ${humanize(c['leadTemperature'] as String)}' : ''}'),
        ]),
        if (c['contactId'] != null) ...[
          const SizedBox(height: 14),
          SizedBox(
            width: double.infinity,
            child: OutlinedButton.icon(
              onPressed: () => openContact(context, c['contactId'] as String),
              style: OutlinedButton.styleFrom(foregroundColor: Colors.white, side: BorderSide(color: Colors.white.withValues(alpha: 0.35))),
              icon: const Icon(Icons.person_outline_rounded, size: 18),
              label: const Text('Open contact'),
            ),
          ),
        ],
      ]),
    );
  }

  Widget _stat(String l, String v) => Expanded(
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(l, style: TextStyle(color: Colors.white.withValues(alpha: 0.65), fontSize: 11.5)),
          const SizedBox(height: 2),
          Text(v, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w700, fontSize: 14.5)),
        ]),
      );

  Widget _insights(Map<String, dynamic> i) {
    final keywords = ((i['keywords'] as List?) ?? const []).map((e) => '$e').toList();
    return VpCard(
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          if (i['sentiment'] != null) StatusPill(i['sentiment'] as String, label: 'Sentiment: ${humanize(i['sentiment'] as String)}'),
          const SizedBox(width: 6),
          if (i['qualified'] == true) const StatusPill('qualified', label: 'Qualified'),
        ]),
        if (i['summary'] != null) ...[const SizedBox(height: 12), Text('${i['summary']}', style: const TextStyle(height: 1.5))],
        if (i['nextAction'] != null) ...[
          const SizedBox(height: 12),
          Container(
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(color: VpColors.brand600.withValues(alpha: 0.08), borderRadius: BorderRadius.circular(12)),
            child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              const Icon(Icons.tips_and_updates_rounded, size: 18, color: VpColors.brand600),
              const SizedBox(width: 8),
              Expanded(child: Text('${i['nextAction']}', style: const TextStyle(fontWeight: FontWeight.w600))),
            ]),
          ),
        ],
        if (keywords.isNotEmpty) ...[
          const SizedBox(height: 12),
          Wrap(spacing: 6, runSpacing: 6, children: [
            for (final k in keywords)
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 4),
                decoration: BoxDecoration(color: context.colors.outlineVariant, borderRadius: BorderRadius.circular(8)),
                child: Text(k, style: const TextStyle(fontSize: 12)),
              ),
          ]),
        ],
      ]),
    );
  }
}

class _Transcript extends StatelessWidget {
  const _Transcript({required this.segments, required this.agentName, required this.live});
  final List<Map<String, dynamic>> segments;
  final String agentName;
  final bool live;
  @override
  Widget build(BuildContext context) => Column(children: [
        for (final (i, s) in segments.indexed)
          Reveal(
            index: live ? 0 : i,
            child: _bubble(context, s),
          ),
        if (live)
          const Align(
            alignment: Alignment.centerLeft,
            child: Padding(padding: EdgeInsets.only(top: 4, left: 6), child: Waveform(bars: 6, height: 14, color: VpColors.brand400)),
          ),
      ]);

  Widget _bubble(BuildContext context, Map<String, dynamic> s) {
    final agent = s['speaker'] == 'agent';
    final at = asNum(s['startSec'] ?? s['at']);
    return Align(
      alignment: agent ? Alignment.centerLeft : Alignment.centerRight,
      child: Container(
        constraints: BoxConstraints(maxWidth: MediaQuery.of(context).size.width * 0.78),
        margin: const EdgeInsets.only(bottom: 8),
        padding: const EdgeInsets.fromLTRB(13, 9, 13, 8),
        decoration: BoxDecoration(
          color: agent ? (context.isDark ? const Color(0xFF241F3D) : VpColors.brand50) : (context.isDark ? VpColors.brand700 : VpColors.ink900),
          borderRadius: BorderRadius.only(
            topLeft: const Radius.circular(18),
            topRight: const Radius.circular(18),
            bottomLeft: Radius.circular(agent ? 4 : 18),
            bottomRight: Radius.circular(agent ? 18 : 4),
          ),
        ),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(agent ? agentName : 'Caller', style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: agent ? VpColors.brand600 : Colors.white60)),
          const SizedBox(height: 2),
          Text('${s['text'] ?? ''}', style: TextStyle(height: 1.4, color: agent ? context.colors.onSurface : Colors.white)),
          if (at != null) Align(alignment: Alignment.bottomRight, child: Text(fmtDuration(at), style: TextStyle(fontSize: 10, color: agent ? VpColors.ink400 : Colors.white54))),
        ]),
      ),
    );
  }
}

class _Timeline extends StatelessWidget {
  const _Timeline(this.events);
  final List<Map<String, dynamic>> events;
  @override
  Widget build(BuildContext context) => Column(children: [
        for (final (i, e) in events.indexed)
          IntrinsicHeight(
            child: Row(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              Column(children: [
                Container(width: 10, height: 10, margin: const EdgeInsets.only(top: 4), decoration: const BoxDecoration(color: VpColors.brand500, shape: BoxShape.circle)),
                if (i < events.length - 1) Expanded(child: Container(width: 2, color: context.colors.outlineVariant)),
              ]),
              const SizedBox(width: 12),
              Expanded(
                child: Padding(
                  padding: const EdgeInsets.only(bottom: 14),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text(humanize(e['eventType'] as String?), style: const TextStyle(fontWeight: FontWeight.w600)),
                    if (e['summary'] != null) Text('${e['summary']}', style: const TextStyle(fontSize: 12.5, color: VpColors.ink500)),
                    Text(fmtDateTime(e['occurredAt']), style: const TextStyle(fontSize: 11.5, color: VpColors.ink400)),
                  ]),
                ),
              ),
            ]),
          ),
      ]);
}

/// Streams the call recording through a short-lived signed URL (requested on first play).
class _RecordingPlayer extends StatefulWidget {
  const _RecordingPlayer({required this.callId, required this.durationSec});
  final String callId;
  final num durationSec;
  @override
  State<_RecordingPlayer> createState() => _RecordingPlayerState();
}

class _RecordingPlayerState extends State<_RecordingPlayer> {
  final _player = AudioPlayer();
  bool _ready = false;
  bool _busy = false;
  double _speed = 1;

  @override
  void dispose() {
    _player.dispose();
    super.dispose();
  }

  Future<void> _toggle() async {
    if (_player.playing) return _player.pause();
    if (!_ready) {
      setState(() => _busy = true);
      try {
        final api = context.read<Session>().api;
        final r = (await api.post('/calls/${widget.callId}/recording-access') as Map).cast<String, dynamic>();
        final url = '${r['url']}'.startsWith('http') ? '${r['url']}' : '${api.baseUrl}${r['url']}';
        await _player.setUrl(url);
        _ready = true;
      } catch (e) {
        if (mounted) context.toast(e is ApiException ? e.message : 'Couldn’t play the recording', error: true);
        return;
      } finally {
        if (mounted) setState(() => _busy = false);
      }
    }
    _player.play();
  }

  @override
  Widget build(BuildContext context) {
    return VpCard(
      padding: const EdgeInsets.fromLTRB(10, 10, 14, 10),
      child: StreamBuilder<PlayerState>(
        stream: _player.playerStateStream,
        builder: (_, st) {
          final playing = st.data?.playing ?? false;
          return Row(children: [
            Material(
              color: VpColors.brand600,
              shape: const CircleBorder(),
              child: InkWell(
                customBorder: const CircleBorder(),
                onTap: _busy ? null : _toggle,
                child: SizedBox(
                  width: 48,
                  height: 48,
                  child: _busy
                      ? const Padding(padding: EdgeInsets.all(14), child: CircularProgressIndicator(strokeWidth: 2.4, color: Colors.white))
                      : Icon(playing ? Icons.pause_rounded : Icons.play_arrow_rounded, color: Colors.white, size: 28),
                ),
              ),
            ),
            const SizedBox(width: 8),
            Expanded(
              child: StreamBuilder<Duration>(
                stream: _player.positionStream,
                builder: (_, pos) {
                  final total = _player.duration ?? Duration(seconds: widget.durationSec.round());
                  final p = pos.data ?? Duration.zero;
                  final max = total.inMilliseconds.toDouble().clamp(1, double.infinity).toDouble();
                  return Column(mainAxisSize: MainAxisSize.min, children: [
                    SliderTheme(
                      data: SliderTheme.of(context).copyWith(trackHeight: 4, thumbShape: const RoundSliderThumbShape(enabledThumbRadius: 7), overlayShape: SliderComponentShape.noOverlay),
                      child: Slider(
                        value: p.inMilliseconds.toDouble().clamp(0, max),
                        max: max,
                        onChanged: _ready ? (v) => _player.seek(Duration(milliseconds: v.round())) : null,
                      ),
                    ),
                    const SizedBox(height: 6),
                    Row(children: [
                      Text(fmtDuration(p.inSeconds), style: const TextStyle(fontSize: 11.5, color: VpColors.ink500)),
                      const Spacer(),
                      Text(fmtDuration(total.inSeconds), style: const TextStyle(fontSize: 11.5, color: VpColors.ink500)),
                    ]),
                  ]);
                },
              ),
            ),
            const SizedBox(width: 6),
            GestureDetector(
              onTap: () {
                setState(() => _speed = _speed == 1 ? 1.5 : (_speed == 1.5 ? 2 : 1));
                _player.setSpeed(_speed);
              },
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 5),
                decoration: BoxDecoration(color: context.colors.outlineVariant, borderRadius: BorderRadius.circular(8)),
                child: Text('${_speed == _speed.roundToDouble() ? _speed.toInt() : _speed}×', style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 12)),
              ),
            ),
          ]);
        },
      ),
    );
  }
}
