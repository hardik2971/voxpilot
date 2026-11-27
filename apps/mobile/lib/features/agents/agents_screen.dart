import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';

import '../../core/api.dart';
import '../../core/format.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/common.dart';
import '../../widgets/loaders.dart';

class AgentsScreen extends StatefulWidget {
  const AgentsScreen({super.key});
  @override
  State<AgentsScreen> createState() => _AgentsScreenState();
}

class _AgentsScreenState extends State<AgentsScreen> {
  String _status = 'any';
  final _loader = GlobalKey<LoaderState<List<Map<String, dynamic>>>>();

  @override
  Widget build(BuildContext context) {
    final api = context.read<Session>().api;
    return Scaffold(
      appBar: AppBar(title: const Text('AI Agents')),
      body: Column(children: [
        SizedBox(
          height: 46,
          child: ListView(scrollDirection: Axis.horizontal, padding: const EdgeInsets.fromLTRB(16, 4, 16, 6), children: [
            for (final (v, l) in [('any', 'All'), ('published', 'Published'), ('draft', 'Drafts'), ('paused', 'Paused')])
              Padding(
                padding: const EdgeInsets.only(right: 8),
                child: ChoiceChip(
                  label: Text(l),
                  selected: _status == v,
                  showCheckmark: false,
                  selectedColor: context.colors.primary,
                  labelStyle: TextStyle(color: _status == v ? Colors.white : null, fontWeight: FontWeight.w600),
                  onSelected: (_) {
                    setState(() => _status = v);
                    _loader.currentState?.reload();
                  },
                ),
              ),
          ]),
        ),
        Expanded(
          child: Loader<List<Map<String, dynamic>>>(
            key: _loader,
            load: () async => ((await api.get('/agents', {'status': _status == 'any' ? null : _status}) as Map)['items'] as List? ?? const []).cast<Map<String, dynamic>>(),
            builder: (context, items, reload) {
              if (items.isEmpty) return ListView(children: const [SizedBox(height: 60), EmptyView(icon: Icons.smart_toy_outlined, title: 'No agents here', message: 'Build agents on the website — then test and publish them from your phone.')]);
              return ListView.separated(
                padding: const EdgeInsets.fromLTRB(16, 6, 16, 40),
                itemCount: items.length,
                separatorBuilder: (_, _) => const SizedBox(height: 10),
                itemBuilder: (_, i) => Reveal(index: i, child: _AgentTile(items[i], onChanged: reload)),
              );
            },
          ),
        ),
      ]),
    );
  }
}

IconData _typeIcon(String? t) => switch (t) { 'flow' => Icons.account_tree_rounded, 'incoming' => Icons.call_received_rounded, _ => Icons.smart_toy_rounded };

class _AgentTile extends StatelessWidget {
  const _AgentTile(this.a, {required this.onChanged});
  final Map<String, dynamic> a;
  final VoidCallback onChanged;
  @override
  Widget build(BuildContext context) {
    final st = (a['stats'] as Map?)?.cast<String, dynamic>() ?? const {};
    return VpCard(
      onTap: () async {
        await Navigator.of(context).push(MaterialPageRoute(builder: (_) => AgentDetailScreen(id: a['id'] as String)));
        onChanged();
      },
      padding: const EdgeInsets.all(14),
      child: Row(children: [
        Container(
          width: 48,
          height: 48,
          decoration: BoxDecoration(gradient: VpColors.heroGradient, borderRadius: BorderRadius.circular(15)),
          child: Icon(_typeIcon(a['agentType'] as String?), color: Colors.white),
        ),
        const SizedBox(width: 12),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text('${a['name']}', maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 15)),
            const SizedBox(height: 2),
            Text('${humanize(a['direction'] as String?)} · ${a['language'] ?? ''} · ${fmtInt(asNum(st['total']) ?? 0)} calls', maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 12.5, color: VpColors.ink500)),
          ]),
        ),
        Column(crossAxisAlignment: CrossAxisAlignment.end, children: [
          StatusPill(a['status'] as String?),
          if (a['hasUnpublishedChanges'] == true) const Padding(padding: EdgeInsets.only(top: 4), child: Text('Unpublished edits', style: TextStyle(fontSize: 10.5, color: VpColors.amber, fontWeight: FontWeight.w600))),
        ]),
      ]),
    );
  }
}

class AgentDetailScreen extends StatefulWidget {
  const AgentDetailScreen({super.key, required this.id});
  final String id;
  @override
  State<AgentDetailScreen> createState() => _AgentDetailScreenState();
}

class _AgentDetailScreenState extends State<AgentDetailScreen> {
  final _loader = GlobalKey<LoaderState<Map<String, dynamic>>>();
  bool _publishing = false;

  Future<void> _publish() async {
    setState(() => _publishing = true);
    try {
      final r = await context.read<Session>().api.post('/agents/${widget.id}/publish', {'notes': 'Published from mobile'}) as Map;
      HapticFeedback.mediumImpact();
      if (mounted) context.toast('Published version ${r['version']}');
      _loader.currentState?.reload();
    } on ApiException catch (e) {
      final d = e.details;
      if (mounted) context.toast(d is List && d.isNotEmpty ? '${e.message}\n${d.map((x) => x is Map ? x['message'] ?? x : x).join('\n')}' : e.message, error: true);
    } finally {
      if (mounted) setState(() => _publishing = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = context.read<Session>();
    return Scaffold(
      appBar: AppBar(title: const Text('Agent')),
      body: Loader<Map<String, dynamic>>(
        key: _loader,
        load: () async => (await s.api.get('/agents/${widget.id}') as Map).cast<String, dynamic>(),
        builder: (context, a, reload) {
          final cfg = (a['config'] as Map?)?.cast<String, dynamic>() ?? const {};
          final ks = ((a['knowledgeSources'] as List?) ?? const []).cast<Map<String, dynamic>>();
          final greeting = cfg['greeting'] ?? cfg['firstMessage'];
          final voice = (cfg['voice'] as Map?)?['name'] ?? (cfg['voice'] as Map?)?['voiceId'];
          return ListView(padding: const EdgeInsets.fromLTRB(16, 4, 16, 40), children: [
            VpCard(
              gradient: VpColors.heroGradient,
              padding: const EdgeInsets.all(18),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Row(children: [
                  Container(
                    width: 56,
                    height: 56,
                    decoration: BoxDecoration(color: Colors.white.withValues(alpha: 0.16), borderRadius: BorderRadius.circular(18)),
                    child: Icon(_typeIcon(a['agentType'] as String?), color: Colors.white, size: 28),
                  ),
                  const SizedBox(width: 14),
                  Expanded(
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Text('${a['name']}', style: const TextStyle(color: Colors.white, fontSize: 19, fontWeight: FontWeight.w800)),
                      const SizedBox(height: 2),
                      Text('${humanize(a['agentType'] as String?)} agent · ${humanize(a['direction'] as String?)}', style: TextStyle(color: Colors.white.withValues(alpha: 0.75))),
                    ]),
                  ),
                  const Waveform(bars: 6, height: 20, color: Colors.white),
                ]),
                if ((a['description'] as String?)?.isNotEmpty == true) ...[const SizedBox(height: 12), Text('${a['description']}', style: TextStyle(color: Colors.white.withValues(alpha: 0.85), height: 1.4))],
                const SizedBox(height: 14),
                Row(children: [
                  _chip(a['status'] == 'published' ? 'Live v${a['publishedVersion']}' : humanize(a['status'] as String?)),
                  const SizedBox(width: 6),
                  if (a['hasUnpublishedChanges'] == true) _chip('Unpublished edits'),
                ]),
              ]),
            ),
            const SizedBox(height: 14),
            Row(children: [
              Expanded(
                child: FilledButton.icon(
                  onPressed: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => AgentTestChat(agent: a))),
                  icon: const Icon(Icons.chat_bubble_rounded, size: 20),
                  label: const Text('Test chat'),
                ),
              ),
              if (s.can('agents.manage') && (a['status'] != 'published' || a['hasUnpublishedChanges'] == true)) ...[
                const SizedBox(width: 10),
                Expanded(
                  child: FilledButton.tonalIcon(
                    onPressed: _publishing ? null : _publish,
                    style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(54)),
                    icon: _publishing ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)) : const Icon(Icons.rocket_launch_rounded, size: 20),
                    label: const Text('Publish'),
                  ),
                ),
              ],
            ]),
            SectionTitle('Configuration'),
            VpCard(
              child: Column(children: [
                InfoRow('Language', '${a['language'] ?? '—'}', icon: Icons.translate_rounded),
                InfoRow('Timezone', '${a['timezone'] ?? '—'}', icon: Icons.public_rounded),
                if (voice != null) InfoRow('Voice', '$voice', icon: Icons.record_voice_over_rounded),
                InfoRow('AI model', a['llmAvailable'] == true ? 'Connected' : 'Not configured', icon: Icons.memory_rounded),
                InfoRow('Updated', fmtRelative(a['updatedAt']), icon: Icons.update_rounded),
              ]),
            ),
            if (greeting is String && greeting.isNotEmpty) ...[
              SectionTitle('Opening line'),
              VpCard(child: Text('“$greeting”', style: const TextStyle(fontStyle: FontStyle.italic, height: 1.45))),
            ],
            SectionTitle('Knowledge sources'),
            if (ks.isEmpty)
              const VpCard(child: Text('No documents attached.', style: TextStyle(color: VpColors.ink400)))
            else
              VpCard(
                padding: const EdgeInsets.symmetric(vertical: 4),
                child: Column(children: [
                  for (final k in ks)
                    ListTile(
                      leading: const IconBadge(Icons.description_rounded, color: Color(0xFF0E7490), size: 38),
                      title: Text('${k['name']}', maxLines: 1, overflow: TextOverflow.ellipsis),
                      subtitle: Text(humanize(k['type'] as String?)),
                      trailing: StatusPill(k['status'] as String?),
                    ),
                ]),
              ),
          ]);
        },
      ),
    );
  }

  Widget _chip(String t) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
        decoration: BoxDecoration(color: Colors.white.withValues(alpha: 0.16), borderRadius: BorderRadius.circular(99)),
        child: Text(t, style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w600, fontSize: 12)),
      );
}

/// Text simulation of the agent — same runtime (prompt, flow, safety, knowledge) as live calls.
class AgentTestChat extends StatefulWidget {
  const AgentTestChat({super.key, required this.agent});
  final Map<String, dynamic> agent;
  @override
  State<AgentTestChat> createState() => _AgentTestChatState();
}

class _AgentTestChatState extends State<AgentTestChat> {
  final _turns = <Map<String, dynamic>>[];
  final _text = TextEditingController();
  final _scroll = ScrollController();
  dynamic _flowState;
  bool _thinking = false;
  bool get _stateful => widget.agent['agentType'] == 'flow';

  @override
  void initState() {
    super.initState();
    _start();
  }

  @override
  void dispose() {
    _text.dispose();
    _scroll.dispose();
    super.dispose();
  }

  bool get _ended =>
      _turns.any((t) => ['end', 'dnc', 'escalate', 'book_appointment', 'callback'].contains(t['action'])) || (_flowState is Map && (_flowState as Map)['status'] != null && (_flowState as Map)['status'] != 'running');

  Future<void> _call(List<Map<String, String>> messages) async {
    setState(() => _thinking = true);
    _down();
    try {
      final r = (await context.read<Session>().api.post('/agents/${widget.agent['id']}/test', {'messages': messages, if (_stateful && _flowState != null) 'flowState': _flowState}) as Map).cast<String, dynamic>();
      if (r['flowState'] != null) _flowState = r['flowState'];
      setState(() => _turns.add({'role': 'assistant', 'content': '${r['reply'] ?? ''}', 'action': r['action'], 'sources': r['sources']}));
    } catch (e) {
      if (mounted) context.toast(errorText(e), error: true);
    } finally {
      if (mounted) setState(() => _thinking = false);
      _down();
    }
  }

  void _start() {
    setState(() {
      _turns.clear();
      _flowState = null;
    });
    _call([
      {'role': 'user', 'content': '__start__'}
    ]);
  }

  void _send() {
    final t = _text.text.trim();
    if (t.isEmpty || _thinking) return;
    _text.clear();
    setState(() => _turns.add({'role': 'user', 'content': t}));
    final msgs = _turns.map((m) => {'role': '${m['role']}', 'content': '${m['content']}'}).toList();
    _call(msgs.length > 40 ? msgs.sublist(msgs.length - 40) : msgs);
  }

  void _down() => WidgetsBinding.instance.addPostFrameCallback((_) {
        if (_scroll.hasClients) _scroll.animateTo(_scroll.position.maxScrollExtent, duration: const Duration(milliseconds: 300), curve: Curves.easeOut);
      });

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text('${widget.agent['name']}', style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700)),
          const Text('Test conversation · no credits used', style: TextStyle(fontSize: 11.5, color: VpColors.ink400, fontWeight: FontWeight.w500)),
        ]),
        actions: [IconButton(onPressed: _thinking ? null : _start, icon: const Icon(Icons.restart_alt_rounded), tooltip: 'Restart')],
      ),
      body: Column(children: [
        Expanded(
          child: ListView(controller: _scroll, padding: const EdgeInsets.all(14), children: [
            for (final t in _turns) Reveal(child: _bubble(t)),
            if (_thinking)
              const Align(
                alignment: Alignment.centerLeft,
                child: Padding(padding: EdgeInsets.all(10), child: Waveform(bars: 7, height: 16, color: VpColors.brand400)),
              ),
            if (_ended && !_thinking)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 12),
                child: Center(
                  child: ActionChip(avatar: const Icon(Icons.restart_alt_rounded, size: 18), label: const Text('Conversation ended — start over'), onPressed: _start),
                ),
              ),
          ]),
        ),
        SafeArea(
          top: false,
          child: Padding(
            padding: const EdgeInsets.fromLTRB(12, 6, 8, 8),
            child: Row(children: [
              Expanded(
                child: TextField(
                  controller: _text,
                  enabled: !_ended,
                  minLines: 1,
                  maxLines: 4,
                  textCapitalization: TextCapitalization.sentences,
                  onSubmitted: (_) => _send(),
                  decoration: InputDecoration(
                    hintText: 'Reply as the caller…',
                    border: OutlineInputBorder(borderRadius: BorderRadius.circular(24)),
                    enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(24), borderSide: BorderSide(color: context.colors.outline)),
                    contentPadding: const EdgeInsets.symmetric(horizontal: 18, vertical: 12),
                  ),
                ),
              ),
              const SizedBox(width: 8),
              IconButton.filled(onPressed: _ended || _thinking ? null : _send, icon: const Icon(Icons.send_rounded), iconSize: 22, style: IconButton.styleFrom(minimumSize: const Size(48, 48))),
            ]),
          ),
        ),
      ]),
    );
  }

  Widget _bubble(Map<String, dynamic> t) {
    final agent = t['role'] == 'assistant';
    final sources = ((t['sources'] as List?) ?? const []).whereType<Map>().toList();
    return Align(
      alignment: agent ? Alignment.centerLeft : Alignment.centerRight,
      child: Container(
        constraints: BoxConstraints(maxWidth: MediaQuery.of(context).size.width * 0.8),
        margin: const EdgeInsets.only(bottom: 8),
        padding: const EdgeInsets.fromLTRB(13, 10, 13, 10),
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
          Text('${t['content']}', style: TextStyle(height: 1.4, color: agent ? context.colors.onSurface : Colors.white)),
          if (t['action'] != null && t['action'] != 'continue') ...[const SizedBox(height: 6), StatusPill('info', label: 'Action: ${humanize('${t['action']}')}')],
          if (sources.isNotEmpty) ...[
            const SizedBox(height: 6),
            Text('📚 ${sources.map((s) => s['sourceName'] ?? s['name']).toSet().join(', ')}', style: const TextStyle(fontSize: 11, color: VpColors.ink500)),
          ],
        ]),
      ),
    );
  }
}
