import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../core/api.dart';
import '../../core/format.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/common.dart';
import '../../widgets/loaders.dart';

Future<void> openConversation(BuildContext context, String contactId, String name) =>
    Navigator.of(context).push(MaterialPageRoute(builder: (_) => ChatScreen(contactId: contactId, name: name)));

class MessagingScreen extends StatefulWidget {
  const MessagingScreen({super.key});
  @override
  State<MessagingScreen> createState() => _MessagingScreenState();
}

class _MessagingScreenState extends State<MessagingScreen> {
  String _q = '';
  Timer? _debounce;
  final _loader = GlobalKey<LoaderState<List<Map<String, dynamic>>>>();

  @override
  void dispose() {
    _debounce?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final api = context.read<Session>().api;
    return Scaffold(
      appBar: AppBar(title: const Text('WhatsApp')),
      body: Column(children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 4, 16, 8),
          child: TextField(
            decoration: const InputDecoration(hintText: 'Search conversations', prefixIcon: Icon(Icons.search_rounded), contentPadding: EdgeInsets.symmetric(vertical: 12)),
            onChanged: (v) {
              _debounce?.cancel();
              _debounce = Timer(const Duration(milliseconds: 350), () {
                _q = v.trim();
                _loader.currentState?.reload();
              });
            },
          ),
        ),
        Expanded(
          child: Loader<List<Map<String, dynamic>>>(
            key: _loader,
            load: () async => ((await api.get('/whatsapp/conversations', {'q': _q}) as Map)['items'] as List? ?? const []).cast<Map<String, dynamic>>(),
            builder: (context, items, reload) {
              if (items.isEmpty) {
                return ListView(children: const [SizedBox(height: 60), EmptyView(icon: Icons.forum_rounded, title: 'No conversations yet', message: 'WhatsApp follow-ups and replies from your contacts appear here.')]);
              }
              return ListView.separated(
                padding: const EdgeInsets.fromLTRB(8, 0, 8, 40),
                itemCount: items.length,
                separatorBuilder: (_, _) => const Divider(indent: 76),
                itemBuilder: (_, i) {
                  final c = items[i];
                  final name = fullName(c, fallback: c['phone'] as String? ?? 'Contact');
                  final unread = (asNum(c['unread']) ?? 0).toInt();
                  return ListTile(
                    contentPadding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                    onTap: () async {
                      await openConversation(context, c['contactId'] as String, name);
                      reload();
                    },
                    leading: Stack(children: [
                      Avatar(name, size: 50),
                      if (c['windowOpen'] == true)
                        Positioned(right: 0, bottom: 0, child: Container(width: 13, height: 13, decoration: BoxDecoration(color: VpColors.green, shape: BoxShape.circle, border: Border.all(color: context.colors.surface, width: 2)))),
                    ]),
                    title: Text(name, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontWeight: unread > 0 ? FontWeight.w800 : FontWeight.w600)),
                    subtitle: Row(children: [
                      if (c['direction'] == 'outbound') Padding(padding: const EdgeInsets.only(right: 4), child: _Ticks(status: c['status'] as String?)),
                      Expanded(child: Text('${c['body'] ?? 'Template message'}', maxLines: 1, overflow: TextOverflow.ellipsis)),
                    ]),
                    trailing: Column(mainAxisAlignment: MainAxisAlignment.center, crossAxisAlignment: CrossAxisAlignment.end, children: [
                      Text(fmtRelative(c['lastMessageAt']), style: TextStyle(fontSize: 11.5, color: unread > 0 ? VpColors.green : VpColors.ink400, fontWeight: FontWeight.w600)),
                      const SizedBox(height: 4),
                      if (unread > 0)
                        Container(
                          padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
                          decoration: BoxDecoration(color: VpColors.green, borderRadius: BorderRadius.circular(99)),
                          child: Text('$unread', style: const TextStyle(color: Colors.white, fontSize: 11, fontWeight: FontWeight.w700)),
                        ),
                    ]),
                  );
                },
              );
            },
          ),
        ),
      ]),
    );
  }
}

class _Ticks extends StatelessWidget {
  const _Ticks({this.status});
  final String? status;
  @override
  Widget build(BuildContext context) => switch (status) {
        'read' => const Icon(Icons.done_all_rounded, size: 16, color: VpColors.blue),
        'delivered' => const Icon(Icons.done_all_rounded, size: 16, color: VpColors.ink400),
        'sent' => const Icon(Icons.done_rounded, size: 16, color: VpColors.ink400),
        'failed' => const Icon(Icons.error_outline_rounded, size: 16, color: VpColors.red),
        _ => const Icon(Icons.schedule_rounded, size: 14, color: VpColors.ink400),
      };
}

class ChatScreen extends StatefulWidget {
  const ChatScreen({super.key, required this.contactId, required this.name});
  final String contactId;
  final String name;
  @override
  State<ChatScreen> createState() => _ChatScreenState();
}

class _ChatScreenState extends State<ChatScreen> {
  final _text = TextEditingController();
  final _scroll = ScrollController();
  Map<String, dynamic>? _data;
  Object? _error;
  bool _sending = false;
  Timer? _poll;

  @override
  void initState() {
    super.initState();
    _load(markRead: true);
    _poll = Timer.periodic(const Duration(seconds: 8), (_) => _load());
  }

  @override
  void dispose() {
    _poll?.cancel();
    _text.dispose();
    _scroll.dispose();
    super.dispose();
  }

  Future<void> _load({bool markRead = false}) async {
    final api = context.read<Session>().api;
    try {
      final d = (await api.get('/whatsapp/conversations/${widget.contactId}') as Map).cast<String, dynamic>();
      if (!mounted) return;
      final grew = ((d['messages'] as List?)?.length ?? 0) != ((_data?['messages'] as List?)?.length ?? 0);
      setState(() {
        _data = d;
        _error = null;
      });
      if (grew) WidgetsBinding.instance.addPostFrameCallback((_) => _toBottom());
      if (markRead || (asNum(d['unread']) ?? 0) > 0) api.post('/whatsapp/conversations/${widget.contactId}/read').catchError((_) => null);
    } catch (e) {
      if (mounted && _data == null) setState(() => _error = e);
    }
  }

  void _toBottom() {
    if (_scroll.hasClients) _scroll.animateTo(_scroll.position.maxScrollExtent, duration: const Duration(milliseconds: 300), curve: Curves.easeOut);
  }

  Future<void> _send() async {
    final body = _text.text.trim();
    if (body.isEmpty) return;
    setState(() => _sending = true);
    try {
      await context.read<Session>().api.post('/messages', {'contactId': widget.contactId, 'body': body});
      _text.clear();
      await _load();
    } on ApiException catch (e) {
      if (mounted) context.toast(e.message, error: true);
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final d = _data;
    final msgs = ((d?['messages'] as List?) ?? const []).cast<Map<String, dynamic>>();
    final window = (d?['window'] as Map?)?.cast<String, dynamic>() ?? const {};
    final blocked = d?['blocked'] as String?;
    final canSend = context.read<Session>().can('messaging.send');
    final open = window['open'] == true;
    return Scaffold(
      appBar: AppBar(
        titleSpacing: 0,
        title: Row(children: [
          Avatar(widget.name, size: 36),
          const SizedBox(width: 10),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(widget.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700)),
              Text(open ? 'Reply window open' : 'Template messages only', style: TextStyle(fontSize: 11.5, color: open ? VpColors.green : VpColors.ink400, fontWeight: FontWeight.w500)),
            ]),
          ),
        ]),
      ),
      body: d == null
          ? (_error != null ? ErrorView(error: _error!, onRetry: _load) : const Center(child: CircularProgressIndicator()))
          : Column(children: [
              Expanded(
                child: Container(
                  color: context.isDark ? VpColors.ink950 : const Color(0xFFF3F1F9),
                  child: msgs.isEmpty
                      ? const EmptyView(icon: Icons.chat_bubble_outline_rounded, title: 'No messages yet')
                      : ListView.builder(
                          controller: _scroll,
                          padding: const EdgeInsets.fromLTRB(12, 12, 12, 12),
                          itemCount: msgs.length,
                          itemBuilder: (_, i) => _bubble(msgs[i], i == 0 || fmtDate(msgs[i - 1]['createdAt']) != fmtDate(msgs[i]['createdAt'])),
                        ),
                ),
              ),
              if (blocked != null || !canSend || !open)
                Container(
                  width: double.infinity,
                  padding: const EdgeInsets.fromLTRB(16, 10, 16, 10),
                  color: VpColors.amber.withValues(alpha: 0.12),
                  child: Text(
                    blocked ?? (!canSend ? 'Your role can’t send messages.' : 'The 24-hour reply window is closed. Send an approved template from the website to restart the conversation.'),
                    style: const TextStyle(fontSize: 12.5, color: Color(0xFF92400E)),
                  ),
                ),
              if (blocked == null && canSend && open)
                SafeArea(
                  top: false,
                  child: Padding(
                    padding: const EdgeInsets.fromLTRB(12, 8, 8, 8),
                    child: Row(children: [
                      Expanded(
                        child: TextField(
                          controller: _text,
                          minLines: 1,
                          maxLines: 5,
                          maxLength: 4096,
                          textCapitalization: TextCapitalization.sentences,
                          decoration: InputDecoration(
                            hintText: 'Message',
                            counterText: '',
                            border: OutlineInputBorder(borderRadius: BorderRadius.circular(24), borderSide: BorderSide(color: context.colors.outline)),
                            enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(24), borderSide: BorderSide(color: context.colors.outline)),
                            contentPadding: const EdgeInsets.symmetric(horizontal: 18, vertical: 12),
                          ),
                        ),
                      ),
                      const SizedBox(width: 8),
                      Material(
                        color: VpColors.brand600,
                        shape: const CircleBorder(),
                        child: InkWell(
                          customBorder: const CircleBorder(),
                          onTap: _sending ? null : _send,
                          child: SizedBox(
                            width: 48,
                            height: 48,
                            child: _sending
                                ? const Padding(padding: EdgeInsets.all(14), child: CircularProgressIndicator(strokeWidth: 2.4, color: Colors.white))
                                : const Icon(Icons.send_rounded, color: Colors.white, size: 22),
                          ),
                        ),
                      ),
                    ]),
                  ),
                ),
            ]),
    );
  }

  Widget _bubble(Map<String, dynamic> m, bool dayHeader) {
    final out = m['direction'] == 'outbound';
    return Column(children: [
      if (dayHeader)
        Container(
          margin: const EdgeInsets.symmetric(vertical: 10),
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
          decoration: BoxDecoration(color: context.colors.surface, borderRadius: BorderRadius.circular(8)),
          child: Text(fmtDate(m['createdAt']), style: const TextStyle(fontSize: 11.5, color: VpColors.ink500, fontWeight: FontWeight.w600)),
        ),
      Align(
        alignment: out ? Alignment.centerRight : Alignment.centerLeft,
        child: Container(
          constraints: BoxConstraints(maxWidth: MediaQuery.of(context).size.width * 0.78),
          margin: const EdgeInsets.only(bottom: 6),
          padding: const EdgeInsets.fromLTRB(12, 8, 10, 6),
          decoration: BoxDecoration(
            color: out ? (context.isDark ? VpColors.brand800 : const Color(0xFFE9E3FF)) : context.colors.surface,
            borderRadius: BorderRadius.only(
              topLeft: const Radius.circular(16),
              topRight: const Radius.circular(16),
              bottomLeft: Radius.circular(out ? 16 : 4),
              bottomRight: Radius.circular(out ? 4 : 16),
            ),
          ),
          child: Column(crossAxisAlignment: CrossAxisAlignment.end, children: [
            Text('${m['body'] ?? '📄 Template message'}', style: const TextStyle(height: 1.35)),
            const SizedBox(height: 2),
            Row(mainAxisSize: MainAxisSize.min, children: [
              Text(TimeOfDay.fromDateTime(parseDate(m['createdAt']) ?? DateTime.now()).format(context), style: const TextStyle(fontSize: 10.5, color: VpColors.ink400)),
              if (out) ...[const SizedBox(width: 3), _Ticks(status: m['status'] as String?)],
            ]),
          ]),
        ),
      ),
    ]);
  }
}
