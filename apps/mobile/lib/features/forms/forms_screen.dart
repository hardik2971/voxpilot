import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../core/api.dart';
import '../../core/format.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/common.dart';
import '../../widgets/loaders.dart';

const _formColor = Color(0xFF0891B2);

/// Forms your agents fill in during calls (and widget chats), with their submissions.
class FormsScreen extends StatelessWidget {
  const FormsScreen({super.key});
  @override
  Widget build(BuildContext context) {
    final api = context.read<Session>().api;
    return Scaffold(
      appBar: AppBar(title: const Text('Forms')),
      body: Loader<List<Map<String, dynamic>>>(
        load: () async => ((await api.get('/forms') as Map)['items'] as List? ?? const []).cast<Map>().map((m) => m.cast<String, dynamic>()).toList(),
        builder: (context, items, reload) {
          if (items.isEmpty) {
            return ListView(children: const [
              SizedBox(height: 60),
              EmptyView(icon: Icons.assignment_rounded, title: 'No forms yet', message: 'Create a form on the website, then attach it to an agent so callers’ answers are captured here.'),
            ]);
          }
          return ListView.separated(
            padding: const EdgeInsets.fromLTRB(16, 4, 16, 40),
            itemCount: items.length,
            separatorBuilder: (_, _) => const SizedBox(height: 10),
            itemBuilder: (_, i) {
              final f = items[i];
              final fresh = asNum(f['newCount']) ?? 0;
              return Reveal(
                index: i,
                child: VpCard(
                  onTap: () async {
                    await Navigator.of(context).push(MaterialPageRoute(builder: (_) => FormSubmissionsScreen(form: f)));
                    reload();
                  },
                  padding: const EdgeInsets.all(14),
                  child: Row(children: [
                    const IconBadge(Icons.assignment_rounded, color: _formColor, size: 44),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        Text('${f['name']}', maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 15)),
                        const SizedBox(height: 2),
                        Text(
                          '${((f['fields'] as List?) ?? const []).length} fields · ${fmtInt(asNum(f['submissionCount']) ?? 0)} submissions · ${fmtInt(asNum(f['submissions30d']) ?? 0)} in 30d',
                          style: const TextStyle(fontSize: 12, color: VpColors.ink500),
                        ),
                        if (f['lastSubmissionAt'] != null) Text('Last ${fmtRelative(f['lastSubmissionAt'])}', style: const TextStyle(fontSize: 11.5, color: VpColors.ink400)),
                      ]),
                    ),
                    if (fresh > 0) StatusPill('new', label: '${fmtInt(fresh)} new') else StatusPill(f['isActive'] == true ? 'active' : 'archived', label: f['isActive'] == true ? 'Active' : 'Off'),
                  ]),
                ),
              );
            },
          );
        },
      ),
    );
  }
}

class FormSubmissionsScreen extends StatelessWidget {
  const FormSubmissionsScreen({super.key, required this.form});
  final Map<String, dynamic> form;
  @override
  Widget build(BuildContext context) {
    final api = context.read<Session>().api;
    final fields = ((form['fields'] as List?) ?? const []).cast<Map>().map((m) => m.cast<String, dynamic>()).toList();
    return Scaffold(
      appBar: AppBar(title: Text('${form['name']}')),
      body: PagedList<Map<String, dynamic>>(
        filters: const [(value: null, label: 'All'), (value: 'new', label: 'New'), (value: 'reviewed', label: 'Reviewed'), (value: 'archived', label: 'Archived')],
        fetch: (page, _, f) async => Paged.from(await api.get('/forms/${form['id']}/submissions', {'page': page, 'pageSize': 25, 'status': f}) as Map<String, dynamic>, (j) => j),
        empty: const EmptyView(icon: Icons.inbox_rounded, title: 'No submissions', message: 'Answers collected by your agents will appear here.'),
        itemBuilder: (context, s, _, refresh) {
          final data = (s['data'] as Map?)?.cast<String, dynamic>() ?? const {};
          final contact = (s['contact'] as Map?)?.cast<String, dynamic>();
          final preview = [
            for (final f in fields.take(3))
              if ('${data[f['key']] ?? ''}'.isNotEmpty) '${f['label']}: ${_value(data[f['key']])}',
          ].join(' · ');
          return VpCard(
            onTap: () async {
              final changed = await Navigator.of(context).push<bool>(MaterialPageRoute(builder: (_) => SubmissionDetailScreen(id: s['id'] as String)));
              if (changed == true) refresh();
            },
            padding: const EdgeInsets.all(14),
            child: Row(children: [
              Avatar(contact != null ? fullName(contact) : humanize(s['source'] as String?), size: 40),
              const SizedBox(width: 12),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(contact != null ? fullName(contact) : 'Via ${humanize(s['source'] as String?)}', style: const TextStyle(fontWeight: FontWeight.w700)),
                  if (preview.isNotEmpty) Text(preview, maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 12.5, color: VpColors.ink500)),
                  Text(fmtRelative(s['createdAt']), style: const TextStyle(fontSize: 11.5, color: VpColors.ink400)),
                ]),
              ),
              StatusPill(s['status'] as String?),
            ]),
          );
        },
      ),
    );
  }
}

String _value(Object? v) => switch (v) {
      null => '—',
      bool b => b ? 'Yes' : 'No',
      List l => l.join(', '),
      _ => '$v',
    };

class SubmissionDetailScreen extends StatefulWidget {
  const SubmissionDetailScreen({super.key, required this.id});
  final String id;
  @override
  State<SubmissionDetailScreen> createState() => _SubmissionDetailScreenState();
}

class _SubmissionDetailScreenState extends State<SubmissionDetailScreen> {
  bool _changed = false;

  Future<void> _setStatus(String status, Future<void> Function() reload) async {
    try {
      await context.read<Session>().api.patch('/form-submissions/${widget.id}', {'status': status});
      _changed = true;
      if (mounted) context.toast('Marked as ${humanize(status).toLowerCase()}');
      await reload();
    } on ApiException catch (e) {
      if (mounted) context.toast(e.message, error: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = context.read<Session>();
    return PopScope<bool>(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) Navigator.pop(context, _changed);
      },
      child: Scaffold(
        appBar: AppBar(title: const Text('Submission')),
        body: Loader<Map<String, dynamic>>(
          load: () async => (await s.api.get('/form-submissions/${widget.id}') as Map).cast<String, dynamic>(),
          builder: (context, d, reload) {
            final data = (d['data'] as Map?)?.cast<String, dynamic>() ?? const {};
            final form = (d['form'] as Map?)?.cast<String, dynamic>() ?? const {};
            final fields = ((form['fields'] as List?) ?? const []).cast<Map>().map((m) => m.cast<String, dynamic>()).toList();
            final known = fields.map((f) => f['key']).toSet();
            final contact = (d['contact'] as Map?)?.cast<String, dynamic>();
            final status = d['status'] as String?;
            return ListView(padding: const EdgeInsets.fromLTRB(16, 4, 16, 40), children: [
              VpCard(
                child: Row(children: [
                  const IconBadge(Icons.assignment_turned_in_rounded, color: _formColor, size: 46),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Text('${form['name'] ?? 'Form'}', style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 16)),
                      Text('${fmtDateTime(d['createdAt'])} · via ${humanize(d['source'] as String?)}', style: const TextStyle(fontSize: 12, color: VpColors.ink500)),
                    ]),
                  ),
                  StatusPill(status),
                ]),
              ),
              const SectionTitle('Answers'),
              VpCard(
                child: Column(children: [
                  for (final f in fields) InfoRow('${f['label']}', _value(data[f['key']])),
                  for (final e in data.entries.where((e) => !known.contains(e.key))) InfoRow(humanize(e.key), _value(e.value)),
                  if (data.isEmpty) const Text('No answers recorded.', style: TextStyle(color: VpColors.ink500)),
                ]),
              ),
              if (contact != null || d['agent'] != null || d['call'] != null) ...[
                const SectionTitle('Details'),
                VpCard(
                  child: Column(children: [
                    if (contact != null) InfoRow('Contact', fullName(contact), icon: Icons.person_outline_rounded),
                    if (contact?['phone'] != null) InfoRow('Phone', '${contact!['phone']}', icon: Icons.phone_outlined),
                    if (contact?['email'] != null) InfoRow('Email', '${contact!['email']}', icon: Icons.mail_outline_rounded),
                    if (d['agent'] != null) InfoRow('Agent', '${(d['agent'] as Map)['name']}', icon: Icons.smart_toy_outlined),
                    if (d['call'] != null) InfoRow('Call', '${humanize((d['call'] as Map)['direction'] as String?)} · ${humanize((d['call'] as Map)['status'] as String?)}', icon: Icons.call_outlined),
                    if (d['routedTo'] != null) InfoRow('Routed to', '${d['routedTo']}', icon: Icons.alt_route_rounded),
                  ]),
                ),
              ],
              if (s.can('forms.manage')) ...[
                const SizedBox(height: 18),
                Row(children: [
                  if (status != 'reviewed')
                    Expanded(child: FilledButton.icon(onPressed: () => _setStatus('reviewed', reload), icon: const Icon(Icons.done_all_rounded), label: const Text('Mark reviewed'))),
                  if (status != 'reviewed' && status != 'archived') const SizedBox(width: 10),
                  if (status != 'archived')
                    Expanded(child: OutlinedButton.icon(onPressed: () => _setStatus('archived', reload), icon: const Icon(Icons.archive_outlined), label: const Text('Archive'))),
                  if (status == 'archived')
                    Expanded(child: OutlinedButton.icon(onPressed: () => _setStatus('new', reload), icon: const Icon(Icons.unarchive_outlined), label: const Text('Restore'))),
                ]),
              ],
            ]);
          },
        ),
      ),
    );
  }
}
