import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:just_audio/just_audio.dart';
import 'package:provider/provider.dart';

import '../../core/api.dart';
import '../../core/format.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/common.dart';

const _voiceColor = Color(0xFF9333EA);

/// Saves preview audio to the app's temp folder so the player can open it.
Future<String> _tempAudio(List<int> bytes, String mimeType) async {
  final ext = mimeType.contains('wav') ? 'wav' : (mimeType.contains('ogg') ? 'ogg' : 'mp3');
  final f = File('${Directory.systemTemp.path}/vp_voice_preview.$ext');
  await f.writeAsBytes(bytes, flush: true);
  return f.path;
}

/// Browse provider voices, hear a preview, and assign a voice to an agent.
class VoicesScreen extends StatefulWidget {
  const VoicesScreen({super.key});
  @override
  State<VoicesScreen> createState() => _VoicesScreenState();
}

class _VoicesScreenState extends State<VoicesScreen> {
  final _player = AudioPlayer();
  List<Map<String, dynamic>> _voices = const [];
  List<Map<String, dynamic>> _agents = const [];
  String? _source;
  Object? _error;
  bool _loading = true;
  String _q = '';
  String? _gender;
  String? _playing; // voiceId being loaded or played
  StreamSubscription<PlayerState>? _sub;

  ApiClient get _api => context.read<Session>().api;

  @override
  void initState() {
    super.initState();
    _sub = _player.playerStateStream.listen((s) {
      if (s.processingState == ProcessingState.completed && mounted) setState(() => _playing = null);
    });
    _load();
  }

  @override
  void dispose() {
    _sub?.cancel();
    _player.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() {
      _loading = _voices.isEmpty;
      _error = null;
    });
    final manage = context.read<Session>().can('agents.manage');
    try {
      final r = (await _api.get('/providers/voices') as Map).cast<String, dynamic>();
      var agents = <Map<String, dynamic>>[];
      if (manage) {
        try {
          agents = ((await _api.get('/agents') as Map)['items'] as List? ?? const []).cast<Map>().map((m) => m.cast<String, dynamic>()).toList();
        } catch (_) {}
      }
      if (!mounted) return;
      setState(() {
        _voices = ((r['items'] as List?) ?? const []).cast<Map>().map((m) => m.cast<String, dynamic>()).toList();
        _source = r['source'] as String?;
        _agents = agents;
        _loading = false;
      });
    } catch (e) {
      if (mounted) {
        setState(() {
          _error = e;
          _loading = false;
        });
      }
    }
  }

  Future<void> _togglePreview(Map<String, dynamic> v) async {
    final id = v['voiceId'] as String;
    if (_playing == id) {
      await _player.stop();
      setState(() => _playing = null);
      return;
    }
    await _player.stop();
    setState(() => _playing = id);
    try {
      final audio = await _api.postBytes('/providers/voices/preview', {'voiceId': id});
      if (!mounted || _playing != id) return;
      if (audio != null) {
        await _player.setFilePath(await _tempAudio(audio.bytes, audio.mimeType));
      } else if ((v['previewUrl'] as String?)?.isNotEmpty == true) {
        await _player.setUrl(v['previewUrl'] as String);
      } else {
        setState(() => _playing = null);
        if (mounted) context.toast('No preview available for this voice', error: true);
        return;
      }
      await _player.play();
    } catch (e) {
      if (mounted) {
        setState(() => _playing = null);
        context.toast(errorText(e), error: true);
      }
    }
  }

  Future<void> _assign(Map<String, dynamic> v) async {
    if (_agents.isEmpty) {
      context.toast('Create an agent first, then assign voices to it.', error: true);
      return;
    }
    final agent = await showModalBottomSheet<Map<String, dynamic>>(
      context: context,
      showDragHandle: true,
      isScrollControlled: true,
      builder: (ctx) => SafeArea(
        child: ConstrainedBox(
          constraints: BoxConstraints(maxHeight: MediaQuery.of(ctx).size.height * 0.7),
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Padding(padding: const EdgeInsets.fromLTRB(20, 0, 20, 8), child: Text('Use “${v['name']}” for…', style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 17))),
            Flexible(
              child: ListView(shrinkWrap: true, children: [
                for (final a in _agents)
                  ListTile(
                    leading: const IconBadge(Icons.smart_toy_rounded, size: 38),
                    title: Text('${a['name']}'),
                    subtitle: Text('Current voice: ${'${((a['config'] as Map?)?['voice'] as Map?)?['voiceName'] ?? ''}'.trim().isEmpty ? 'not set' : ((a['config'] as Map)['voice'] as Map)['voiceName']}'),
                    trailing: ((a['config'] as Map?)?['voice'] as Map?)?['voiceId'] == v['voiceId'] ? const Icon(Icons.check_circle_rounded, color: VpColors.green) : null,
                    onTap: () => Navigator.pop(ctx, a),
                  ),
              ]),
            ),
            const SizedBox(height: 8),
          ]),
        ),
      ),
    );
    if (agent == null || !mounted) return;
    final current = (((agent['config'] as Map?)?['voice'] as Map?) ?? const {}).cast<String, dynamic>();
    try {
      await _api.patch('/agents/${agent['id']}', {
        'config': {
          'voice': {...current, 'voiceId': v['voiceId'], 'voiceName': v['name'], 'provider': v['provider']},
        },
      });
      if (!mounted) return;
      context.toast('${agent['name']} now speaks as ${v['name']}. Publish the agent to use it on calls.');
      _load();
    } catch (e) {
      if (mounted) context.toast(errorText(e), error: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final usage = <String, List<String>>{};
    for (final a in _agents) {
      final id = ((a['config'] as Map?)?['voice'] as Map?)?['voiceId'];
      if (id is String) usage.putIfAbsent(id, () => []).add('${a['name']}');
    }
    final q = _q.toLowerCase();
    final shown = _voices.where((v) {
      final text = '${v['name']} ${v['description']} ${v['accent']} ${v['useCase']} ${v['category']}'.toLowerCase();
      return (q.isEmpty || text.contains(q)) && (_gender == null || v['gender'] == _gender);
    }).toList();

    return Scaffold(
      appBar: AppBar(title: const Text('Voice library')),
      body: _loading
          ? const ListSkeleton()
          : _error != null
              ? ErrorView(error: _error!, onRetry: _load)
              : Column(children: [
                  Padding(
                    padding: const EdgeInsets.fromLTRB(16, 4, 16, 8),
                    child: TextField(
                      onChanged: (v) => setState(() => _q = v.trim()),
                      decoration: const InputDecoration(hintText: 'Search voices, accents, styles', prefixIcon: Icon(Icons.search_rounded), contentPadding: EdgeInsets.symmetric(vertical: 12)),
                    ),
                  ),
                  SizedBox(
                    height: 44,
                    child: ListView(scrollDirection: Axis.horizontal, padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 4), children: [
                      for (final (v, l) in const [(null, 'All'), ('female', 'Female'), ('male', 'Male'), ('neutral', 'Neutral')])
                        Padding(
                          padding: const EdgeInsets.only(right: 8),
                          child: ChoiceChip(
                            label: Text(l),
                            selected: _gender == v,
                            showCheckmark: false,
                            selectedColor: context.colors.primary,
                            labelStyle: TextStyle(color: _gender == v ? Colors.white : null, fontWeight: FontWeight.w600),
                            onSelected: (_) => setState(() => _gender = v),
                          ),
                        ),
                    ]),
                  ),
                  if (_source == 'demo')
                    const Padding(
                      padding: EdgeInsets.fromLTRB(20, 4, 20, 4),
                      child: Text('Showing demo voices. Connect a voice provider on the website for the full catalog.', style: TextStyle(color: VpColors.ink500, fontSize: 12)),
                    ),
                  Expanded(
                    child: RefreshIndicator(
                      onRefresh: _load,
                      child: shown.isEmpty
                          ? ListView(children: const [SizedBox(height: 40), EmptyView(icon: Icons.graphic_eq_rounded, title: 'No voices match')])
                          : ListView.separated(
                              padding: const EdgeInsets.fromLTRB(16, 8, 16, 40),
                              itemCount: shown.length,
                              separatorBuilder: (_, _) => const SizedBox(height: 10),
                              itemBuilder: (_, i) => _tile(shown[i], usage[shown[i]['voiceId']] ?? const []),
                            ),
                    ),
                  ),
                ]),
    );
  }

  Widget _tile(Map<String, dynamic> v, List<String> usedBy) {
    final playing = _playing == v['voiceId'];
    final tags = [v['gender'], v['accent'], v['age'], v['useCase']].whereType<String>().where((t) => t.isNotEmpty).map(humanize).toList();
    return VpCard(
      padding: const EdgeInsets.all(14),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          InkWell(
            onTap: () => _togglePreview(v),
            borderRadius: BorderRadius.circular(24),
            child: Container(
              width: 48,
              height: 48,
              decoration: const BoxDecoration(shape: BoxShape.circle, gradient: LinearGradient(colors: [_voiceColor, VpColors.brand500])),
              child: Icon(playing ? Icons.stop_rounded : Icons.play_arrow_rounded, color: Colors.white, size: 28),
            ),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(children: [
                Flexible(child: Text('${v['name']}', maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 15))),
                if (v['cloneId'] != null) ...[const SizedBox(width: 6), const StatusPill('info', label: 'Your clone')],
              ]),
              if (playing)
                const Padding(padding: EdgeInsets.only(top: 4), child: Waveform(color: _voiceColor, height: 16, bars: 18, barWidth: 2.5))
              else if ('${v['description'] ?? ''}'.isNotEmpty)
                Text('${v['description']}', maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 12.5, color: VpColors.ink500)),
            ]),
          ),
        ]),
        if (tags.isNotEmpty) ...[
          const SizedBox(height: 10),
          Wrap(spacing: 6, runSpacing: 6, children: [for (final t in tags.take(4)) StatusPill('info', label: t)]),
        ],
        if (usedBy.isNotEmpty) ...[
          const SizedBox(height: 8),
          Text('Used by ${usedBy.join(', ')}', maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 12, color: VpColors.brand600, fontWeight: FontWeight.w600)),
        ],
        if (_agents.isNotEmpty) ...[
          const SizedBox(height: 10),
          OutlinedButton.icon(onPressed: () => _assign(v), icon: const Icon(Icons.smart_toy_outlined, size: 18), label: const Text('Use for an agent')),
        ],
      ]),
    );
  }
}
