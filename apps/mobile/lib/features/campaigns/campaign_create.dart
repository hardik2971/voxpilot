import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../core/api.dart';
import '../../core/format.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/common.dart';
import '../../widgets/loaders.dart';

const _goals = [
  ('lead_qualification', 'Lead qualification'),
  ('appointment_setting', 'Appointment setting'),
  ('sales', 'Sales outreach'),
  ('survey', 'Survey & feedback'),
  ('support', 'Customer support'),
  ('reminder', 'Reminders & confirmations'),
];
const _stages = [('new', 'New'), ('contacted', 'Contacted'), ('qualified', 'Qualified'), ('appointment', 'Appointment'), ('converted', 'Converted'), ('lost', 'Lost')];
const _days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

List<Map<String, dynamic>> _list(Object? r) => r is Map ? ((r['items'] as List?) ?? const []).cast<Map>().map((m) => m.cast<String, dynamic>()).toList() : const [];

/// Simple outbound campaign: agent, caller ID, recipients and calling hours. Returns the new campaign id.
class CampaignCreateScreen extends StatelessWidget {
  const CampaignCreateScreen({super.key});
  @override
  Widget build(BuildContext context) {
    final api = context.read<Session>().api;
    return Scaffold(
      appBar: AppBar(title: const Text('New campaign')),
      body: Loader<_Options>(
        load: () async {
          final r = await Future.wait([
            api.get('/agents'),
            api.get('/phone-numbers').catchError((_) => null),
            api.get('/contacts/tags').catchError((_) => null),
            api.get('/tenants/current').catchError((_) => null),
          ]);
          return _Options(
            agents: _list(r[0]),
            numbers: _list(r[1]).where((n) => n['status'] == null || n['status'] == 'active').toList(),
            tags: _list(r[2]),
            timezone: (r[3] is Map ? (r[3] as Map)['timezone'] as String? : null) ?? 'UTC',
          );
        },
        builder: (context, o, _) => _Form(o),
      ),
    );
  }
}

class _Options {
  _Options({required this.agents, required this.numbers, required this.tags, required this.timezone});
  final List<Map<String, dynamic>> agents;
  final List<Map<String, dynamic>> numbers;
  final List<Map<String, dynamic>> tags;
  final String timezone;
}

class _Form extends StatefulWidget {
  const _Form(this.o);
  final _Options o;
  @override
  State<_Form> createState() => _FormState();
}

class _FormState extends State<_Form> {
  final _name = TextEditingController();
  String _goal = 'lead_qualification';
  String? _agentId;
  String? _numberId;
  String _audience = 'all'; // all | tags | stages
  final _tags = <String>{};
  final _stagesSel = <String>{'new'};
  final _weekdays = <int>{1, 2, 3, 4, 5};
  TimeOfDay _from = const TimeOfDay(hour: 9, minute: 0);
  TimeOfDay _to = const TimeOfDay(hour: 18, minute: 0);
  int _concurrent = 3;
  bool _record = true;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    final published = widget.o.agents.where((a) => a['status'] == 'published' && a['direction'] != 'inbound').toList();
    _agentId = (published.isNotEmpty ? published.first : (widget.o.agents.isNotEmpty ? widget.o.agents.first : null))?['id'] as String?;
    if (widget.o.numbers.isNotEmpty) _numberId = widget.o.numbers.first['id'] as String?;
  }

  @override
  void dispose() {
    _name.dispose();
    super.dispose();
  }

  String _hhmm(TimeOfDay t) => '${t.hour.toString().padLeft(2, '0')}:${t.minute.toString().padLeft(2, '0')}';

  Future<void> _create({required bool start}) async {
    if (_name.text.trim().length < 2) return context.toast('Name your campaign', error: true);
    if (_agentId == null) return context.toast('Select an agent', error: true);
    if (_weekdays.isEmpty) return context.toast('Pick at least one calling day', error: true);
    if (_audience == 'tags' && _tags.isEmpty) return context.toast('Pick at least one tag', error: true);
    if (_audience == 'stages' && _stagesSel.isEmpty) return context.toast('Pick at least one lead stage', error: true);
    if (_hhmm(_from).compareTo(_hhmm(_to)) >= 0) return context.toast('The calling window must end after it starts', error: true);

    final api = context.read<Session>().api;
    setState(() => _busy = true);
    try {
      final c = (await api.post('/campaigns', {
        'name': _name.text.trim(),
        'goal': _goal,
        'type': 'outbound',
        'agentId': _agentId,
        'phoneNumberId': _numberId,
        'timezone': widget.o.timezone,
        'schedule': {'weekdays': (_weekdays.toList()..sort()), 'windowStart': _hhmm(_from), 'windowEnd': _hhmm(_to)},
        'maxConcurrent': _concurrent,
        'recordingEnabled': _record,
        'contactFilter': {
          'all': _audience == 'all',
          'tags': _audience == 'tags' ? _tags.toList() : <String>[],
          'leadStages': _audience == 'stages' ? _stagesSel.toList() : <String>[],
        },
      }) as Map)
          .cast<String, dynamic>();
      final id = c['id'] as String;
      var msg = 'Campaign created';
      if (start) {
        try {
          await api.post('/campaigns/$id/start');
          msg = 'Campaign started';
        } on ApiException catch (e) {
          msg = 'Campaign saved as a draft. Couldn’t start: ${e.message}';
        }
      }
      if (!mounted) return;
      context.toast(msg, error: msg.contains('Couldn’t'));
      Navigator.pop(context, id);
    } catch (e) {
      if (mounted) context.toast(errorText(e), error: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final o = widget.o;
    if (o.agents.isEmpty) {
      return const EmptyView(icon: Icons.smart_toy_outlined, title: 'No agents yet', message: 'Create and publish an agent first, then come back to start a campaign.');
    }
    return ListView(padding: const EdgeInsets.fromLTRB(16, 4, 16, 40), children: [
      TextField(controller: _name, autofocus: true, textCapitalization: TextCapitalization.sentences, decoration: const InputDecoration(labelText: 'Campaign name *', hintText: 'e.g. March solar leads follow-up')),
      const SizedBox(height: 12),
      DropdownButtonFormField<String>(
        initialValue: _goal,
        decoration: const InputDecoration(labelText: 'Goal'),
        items: [for (final (v, l) in _goals) DropdownMenuItem(value: v, child: Text(l))],
        onChanged: (v) => setState(() => _goal = v ?? _goal),
      ),
      const SizedBox(height: 12),
      DropdownButtonFormField<String>(
        initialValue: _agentId,
        isExpanded: true,
        decoration: const InputDecoration(labelText: 'AI agent *'),
        items: [
          for (final a in o.agents)
            DropdownMenuItem(value: a['id'] as String, child: Text('${a['name']}${a['status'] == 'published' ? '' : ' (not published)'}', overflow: TextOverflow.ellipsis)),
        ],
        onChanged: (v) => setState(() => _agentId = v),
      ),
      const SizedBox(height: 12),
      DropdownButtonFormField<String?>(
        initialValue: _numberId,
        isExpanded: true,
        decoration: const InputDecoration(labelText: 'Call from'),
        items: [
          const DropdownMenuItem<String?>(value: null, child: Text('Platform default number')),
          for (final n in o.numbers) DropdownMenuItem<String?>(value: n['id'] as String, child: Text('${n['numberE164']}${n['friendlyName'] != null ? ' · ${n['friendlyName']}' : ''}', overflow: TextOverflow.ellipsis)),
        ],
        onChanged: (v) => setState(() => _numberId = v),
      ),

      const SectionTitle('Who to call'),
      SegmentedButton<String>(
        segments: const [ButtonSegment(value: 'all', label: Text('All contacts')), ButtonSegment(value: 'tags', label: Text('By tag')), ButtonSegment(value: 'stages', label: Text('By stage'))],
        selected: {_audience},
        onSelectionChanged: (s) => setState(() => _audience = s.first),
      ),
      const SizedBox(height: 10),
      if (_audience == 'all') const Text('Every contact who hasn’t opted out. Do-Not-Call and suppressed numbers are always skipped.', style: TextStyle(color: VpColors.ink500, fontSize: 12.5)),
      if (_audience == 'tags')
        o.tags.isEmpty
            ? const Text('Your contacts have no tags yet.', style: TextStyle(color: VpColors.ink500, fontSize: 12.5))
            : Wrap(spacing: 8, runSpacing: 8, children: [
                for (final t in o.tags)
                  FilterChip(
                    label: Text('${t['tag']} (${fmtInt(asNum(t['n']))})'),
                    selected: _tags.contains(t['tag']),
                    onSelected: (on) => setState(() => on ? _tags.add('${t['tag']}') : _tags.remove(t['tag'])),
                  ),
              ]),
      if (_audience == 'stages')
        Wrap(spacing: 8, runSpacing: 8, children: [
          for (final (v, l) in _stages) FilterChip(label: Text(l), selected: _stagesSel.contains(v), onSelected: (on) => setState(() => on ? _stagesSel.add(v) : _stagesSel.remove(v))),
        ]),

      SectionTitle('Calling hours · ${o.timezone}'),
      Wrap(spacing: 6, runSpacing: 6, children: [
        for (var d = 1; d <= 7; d++)
          FilterChip(
            label: Text(_days[d % 7]),
            showCheckmark: false,
            selected: _weekdays.contains(d % 7),
            onSelected: (on) => setState(() => on ? _weekdays.add(d % 7) : _weekdays.remove(d % 7)),
          ),
      ]),
      const SizedBox(height: 10),
      Row(children: [
        Expanded(child: _timeButton('From', _from, (t) => _from = t)),
        const SizedBox(width: 10),
        Expanded(child: _timeButton('Until', _to, (t) => _to = t)),
      ]),
      const SizedBox(height: 6),
      const Text('Each contact’s own permitted local hours also apply.', style: TextStyle(color: VpColors.ink500, fontSize: 12)),

      const SectionTitle('Options'),
      VpCard(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
        child: Column(children: [
          Row(children: [
            const Expanded(child: Text('Calls at the same time', style: TextStyle(fontWeight: FontWeight.w600))),
            IconButton(onPressed: _concurrent > 1 ? () => setState(() => _concurrent--) : null, icon: const Icon(Icons.remove_circle_outline_rounded)),
            Text('$_concurrent', style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 16)),
            IconButton(onPressed: _concurrent < 20 ? () => setState(() => _concurrent++) : null, icon: const Icon(Icons.add_circle_outline_rounded)),
          ]),
          SwitchListTile(contentPadding: EdgeInsets.zero, value: _record, onChanged: (v) => setState(() => _record = v), title: const Text('Record calls', style: TextStyle(fontWeight: FontWeight.w600))),
        ]),
      ),
      const Padding(
        padding: EdgeInsets.fromLTRB(4, 8, 4, 0),
        child: Text('Retries: up to 3 attempts for no-answer, busy or failed calls. Change retries, end date and call length on the website.', style: TextStyle(color: VpColors.ink500, fontSize: 12)),
      ),
      const SizedBox(height: 22),
      FilledButton.icon(
        onPressed: _busy ? null : () => _create(start: true),
        icon: _busy ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2.2, color: Colors.white)) : const Icon(Icons.play_arrow_rounded),
        label: const Text('Create and start'),
        style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(52)),
      ),
      const SizedBox(height: 10),
      OutlinedButton(onPressed: _busy ? null : () => _create(start: false), style: OutlinedButton.styleFrom(minimumSize: const Size.fromHeight(48)), child: const Text('Save as draft')),
    ]);
  }

  Widget _timeButton(String label, TimeOfDay value, void Function(TimeOfDay) set) => OutlinedButton(
        onPressed: () async {
          final t = await showTimePicker(context: context, initialTime: value);
          if (t != null) setState(() => set(t));
        },
        style: OutlinedButton.styleFrom(minimumSize: const Size.fromHeight(52)),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Text(label, style: const TextStyle(fontSize: 11.5, color: VpColors.ink500)),
          Text(_hhmm(value), style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 16)),
        ]),
      );
}
