import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/api.dart';
import '../../core/format.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/common.dart';
import '../../widgets/loaders.dart';
import '../calls/calls_screen.dart';
import '../messaging/messaging_screen.dart';

const leadStages = ['new', 'contacted', 'qualified', 'appointment', 'converted', 'lost'];

Future<void> openContact(BuildContext context, String id) => Navigator.of(context).push(MaterialPageRoute(builder: (_) => ContactDetailScreen(id: id)));

String contactName(Map<String, dynamic> c) => fullName(c, fallback: (c['phoneE164'] ?? c['phone'] ?? 'Unknown') as String);

class ContactsScreen extends StatefulWidget {
  const ContactsScreen({super.key});
  @override
  State<ContactsScreen> createState() => _ContactsScreenState();
}

class _ContactsScreenState extends State<ContactsScreen> {
  final _list = GlobalKey<PagedListState<Map<String, dynamic>>>();

  @override
  Widget build(BuildContext context) {
    final s = context.read<Session>();
    return Scaffold(
      appBar: AppBar(title: const Text('Contacts')),
      floatingActionButton: s.can('contacts.manage')
          ? FloatingActionButton.extended(
              onPressed: () async {
                final created = await showContactForm(context);
                if (created != null) _list.currentState?.refresh();
              },
              icon: const Icon(Icons.person_add_alt_1_rounded),
              label: const Text('Add contact'),
            )
          : null,
      body: PagedList<Map<String, dynamic>>(
        key: _list,
        searchHint: 'Search name, phone, email, company',
        filters: const [
          (value: null, label: 'All'),
          (value: 't:hot', label: '🔥 Hot'),
          (value: 't:warm', label: 'Warm'),
          (value: 'c:granted', label: 'Consented'),
          (value: 'a:true', label: 'Archived'),
        ],
        fetch: (page, q, f) async {
          final query = <String, dynamic>{'page': page, 'pageSize': 30, 'q': q, 'sort': 'created'};
          if (f != null) {
            final [k, v] = f.split(':');
            query[switch (k) { 't' => 'temperature', 'c' => 'consent', _ => 'archived' }] = v;
          }
          return Paged.from(await s.api.get('/contacts', query) as Map<String, dynamic>, (j) => j);
        },
        empty: const EmptyView(icon: Icons.groups_rounded, title: 'No contacts yet', message: 'Add contacts here or import a CSV on the website.'),
        itemBuilder: (_, c, _, refresh) => ContactTile(c, onChanged: refresh),
      ),
    );
  }
}

class ContactTile extends StatelessWidget {
  const ContactTile(this.c, {super.key, this.onChanged});
  final Map<String, dynamic> c;
  final VoidCallback? onChanged;
  @override
  Widget build(BuildContext context) {
    final name = contactName(c);
    return VpCard(
      onTap: () async {
        await openContact(context, c['id'] as String);
        onChanged?.call();
      },
      padding: const EdgeInsets.all(14),
      child: Row(children: [
        Avatar(name),
        const SizedBox(width: 12),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(name, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 15)),
            const SizedBox(height: 2),
            Text([c['company'], c['phoneE164'] ?? c['phone']].whereType<String>().join(' · '), maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 12.5, color: VpColors.ink500)),
          ]),
        ),
        Column(crossAxisAlignment: CrossAxisAlignment.end, children: [
          if (c['suppressed'] == true) const StatusPill('dnc', label: 'DNC') else StatusPill(c['leadStage'] as String?),
          if (c['leadScore'] != null) ...[
            const SizedBox(height: 5),
            Row(mainAxisSize: MainAxisSize.min, children: [
              Icon(Icons.local_fire_department_rounded, size: 14, color: toneFor(c['leadTemperature'] as String?).fg),
              Text(' ${c['leadScore']}', style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w700)),
            ]),
          ],
        ]),
      ]),
    );
  }
}

/// Create or edit a contact in a bottom sheet. Returns the saved contact.
Future<Map<String, dynamic>?> showContactForm(BuildContext context, {Map<String, dynamic>? existing}) => showModalBottomSheet<Map<String, dynamic>>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => _ContactForm(existing: existing),
    );

class _ContactForm extends StatefulWidget {
  const _ContactForm({this.existing});
  final Map<String, dynamic>? existing;
  @override
  State<_ContactForm> createState() => _ContactFormState();
}

class _ContactFormState extends State<_ContactForm> {
  final _form = GlobalKey<FormState>();
  late final _first = TextEditingController(text: widget.existing?['firstName'] as String?);
  late final _last = TextEditingController(text: widget.existing?['lastName'] as String?);
  late final _phone = TextEditingController(text: widget.existing?['phoneE164'] as String?);
  late final _email = TextEditingController(text: widget.existing?['email'] as String?);
  late final _company = TextEditingController(text: widget.existing?['company'] as String?);
  late String _consent = widget.existing?['consentStatus'] as String? ?? 'unknown';
  bool _busy = false;

  Future<void> _save() async {
    if (!_form.currentState!.validate()) return;
    setState(() => _busy = true);
    final body = {
      'firstName': _first.text.trim(),
      'lastName': _last.text.trim(),
      'phone': _phone.text.trim(),
      'email': _email.text.trim().isEmpty ? null : _email.text.trim(),
      'company': _company.text.trim().isEmpty ? null : _company.text.trim(),
      'consentStatus': _consent,
      if (_consent == 'granted' && widget.existing?['consentStatus'] != 'granted') ...{'consentSource': 'manual', 'consentPurpose': 'marketing_calls'},
    };
    try {
      final api = context.read<Session>().api;
      final r = widget.existing == null ? await api.post('/contacts', body) : await api.patch('/contacts/${widget.existing!['id']}', body);
      if (mounted) {
        context.toast(widget.existing == null ? 'Contact added' : 'Contact saved');
        Navigator.pop(context, (r as Map).cast<String, dynamic>());
      }
    } on ApiException catch (e) {
      if (mounted) context.toast(e.message, error: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Padding(
        padding: EdgeInsets.fromLTRB(20, 0, 20, 20 + MediaQuery.of(context).viewInsets.bottom),
        child: Form(
          key: _form,
          child: SingleChildScrollView(
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, mainAxisSize: MainAxisSize.min, children: [
              Text(widget.existing == null ? 'New contact' : 'Edit contact', style: context.text.titleLarge),
              const SizedBox(height: 16),
              Row(children: [
                Expanded(child: TextFormField(controller: _first, textCapitalization: TextCapitalization.words, decoration: const InputDecoration(labelText: 'First name'))),
                const SizedBox(width: 10),
                Expanded(child: TextFormField(controller: _last, textCapitalization: TextCapitalization.words, decoration: const InputDecoration(labelText: 'Last name'))),
              ]),
              const SizedBox(height: 12),
              TextFormField(
                controller: _phone,
                keyboardType: TextInputType.phone,
                decoration: const InputDecoration(labelText: 'Phone (with country code)', hintText: '+14155550123', prefixIcon: Icon(Icons.phone_rounded)),
                validator: (v) => (v == null || v.replaceAll(RegExp(r'\D'), '').length < 7) ? 'Enter a valid phone number' : null,
              ),
              const SizedBox(height: 12),
              TextFormField(controller: _email, keyboardType: TextInputType.emailAddress, decoration: const InputDecoration(labelText: 'Email', prefixIcon: Icon(Icons.mail_outline_rounded))),
              const SizedBox(height: 12),
              TextFormField(controller: _company, decoration: const InputDecoration(labelText: 'Company', prefixIcon: Icon(Icons.business_rounded))),
              const SizedBox(height: 14),
              const Text('Calling consent', style: TextStyle(fontWeight: FontWeight.w600)),
              const SizedBox(height: 8),
              SegmentedButton<String>(
                segments: const [
                  ButtonSegment(value: 'granted', label: Text('Granted')),
                  ButtonSegment(value: 'unknown', label: Text('Unknown')),
                  ButtonSegment(value: 'denied', label: Text('Denied')),
                ],
                selected: {_consent == 'revoked' ? 'denied' : _consent},
                onSelectionChanged: (v) => setState(() => _consent = v.first),
              ),
              const SizedBox(height: 20),
              FilledButton(onPressed: _busy ? null : _save, child: _busy ? const SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.4, color: Colors.white)) : const Text('Save contact')),
            ]),
          ),
        ),
      );
}

// ------------------------------------------------------------------ Detail
class ContactDetailScreen extends StatefulWidget {
  const ContactDetailScreen({super.key, required this.id});
  final String id;
  @override
  State<ContactDetailScreen> createState() => _ContactDetailScreenState();
}

class _ContactDetailScreenState extends State<ContactDetailScreen> {
  final _loader = GlobalKey<LoaderState<Map<String, dynamic>>>();

  Future<void> _act(Future<void> Function() f, String ok) async {
    try {
      await f();
      if (mounted) context.toast(ok);
      _loader.currentState?.reload();
    } catch (e) {
      if (mounted) context.toast(errorText(e), error: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = context.read<Session>();
    return Scaffold(
      appBar: AppBar(title: const Text('Contact')),
      body: Loader<Map<String, dynamic>>(
        key: _loader,
        load: () async => (await s.api.get('/contacts/${widget.id}') as Map).cast<String, dynamic>(),
        builder: (context, c, reload) {
          final name = contactName(c);
          final phone = c['phoneE164'] as String?;
          final calls = ((c['calls'] as List?) ?? const []).cast<Map<String, dynamic>>();
          final appts = ((c['appointments'] as List?) ?? const []).cast<Map<String, dynamic>>();
          final tasks = ((c['tasks'] as List?) ?? const []).cast<Map<String, dynamic>>();
          final manage = s.can('contacts.manage');
          return ListView(padding: const EdgeInsets.fromLTRB(16, 4, 16, 40), children: [
            VpCard(
              padding: const EdgeInsets.all(18),
              child: Column(children: [
                Avatar(name, size: 72),
                const SizedBox(height: 12),
                Text(name, style: context.text.titleLarge),
                if (c['company'] != null) Text('${c['company']}', style: const TextStyle(color: VpColors.ink500)),
                const SizedBox(height: 10),
                Wrap(spacing: 6, runSpacing: 6, alignment: WrapAlignment.center, children: [
                  StatusPill(c['leadStage'] as String?),
                  if (c['leadTemperature'] != null) StatusPill(c['leadTemperature'] as String, label: '${humanize(c['leadTemperature'] as String)} · ${c['leadScore'] ?? '—'}'),
                  if (c['suppression'] != null) const StatusPill('dnc', label: 'Do not call'),
                  StatusPill(c['consentStatus'] == 'granted' ? 'verified' : (c['consentStatus'] == 'unknown' ? 'pending' : 'rejected'), label: 'Consent: ${humanize(c['consentStatus'] as String?)}'),
                ]),
                const SizedBox(height: 16),
                Row(mainAxisAlignment: MainAxisAlignment.spaceEvenly, children: [
                  _action(Icons.call_rounded, 'Call', phone == null ? null : () => launchUrl(Uri.parse('tel:$phone'))),
                  _action(Icons.chat_rounded, 'WhatsApp', s.can('messaging.view') ? () => openConversation(context, widget.id, name) : null),
                  _action(Icons.mail_rounded, 'Email', c['email'] == null ? null : () => launchUrl(Uri.parse('mailto:${c['email']}'))),
                  _action(Icons.edit_rounded, 'Edit', manage
                      ? () async {
                          if (await showContactForm(context, existing: c) != null) reload();
                        }
                      : null),
                ]),
              ]),
            ),
            if (s.can('leads.manage')) ...[
              SectionTitle('Pipeline stage'),
              SizedBox(
                height: 40,
                child: ListView(scrollDirection: Axis.horizontal, children: [
                  for (final st in leadStages)
                    Padding(
                      padding: const EdgeInsets.only(right: 8),
                      child: ChoiceChip(
                        label: Text(humanize(st)),
                        selected: c['leadStage'] == st,
                        showCheckmark: false,
                        selectedColor: context.colors.primary,
                        labelStyle: TextStyle(color: c['leadStage'] == st ? Colors.white : null, fontWeight: FontWeight.w600),
                        onSelected: (_) => _act(() => s.api.post('/leads/${widget.id}/stage', {'stage': st}), 'Moved to ${humanize(st)}'),
                      ),
                    ),
                ]),
              ),
            ],
            SectionTitle('Details'),
            VpCard(
              child: Column(children: [
                InfoRow('Phone', phone ?? '—', icon: Icons.phone_rounded),
                InfoRow('Email', '${c['email'] ?? '—'}', icon: Icons.mail_outline_rounded),
                InfoRow('Timezone', '${c['timezone'] ?? '—'}', icon: Icons.public_rounded),
                InfoRow('Last called', fmtRelative(c['lastCalledAt']), icon: Icons.history_rounded),
                if (((c['tags'] as List?) ?? const []).isNotEmpty) InfoRow('Tags', ((c['tags'] as List).join(', ')), icon: Icons.sell_outlined),
                InfoRow('Added', fmtDate(c['createdAt']), icon: Icons.event_rounded),
              ]),
            ),
            SectionTitle('Notes', action: manage ? 'Edit' : null, onAction: () => _editNotes(c)),
            VpCard(child: Text((c['notes'] as String?)?.isNotEmpty == true ? c['notes'] as String : 'No notes yet.', style: TextStyle(color: (c['notes'] as String?)?.isNotEmpty == true ? null : VpColors.ink400, height: 1.45))),
            if (tasks.isNotEmpty) ...[
              SectionTitle('Tasks'),
              VpCard(
                padding: const EdgeInsets.symmetric(vertical: 4),
                child: Column(children: [
                  for (final t in tasks)
                    CheckboxListTile(
                      value: t['status'] == 'done',
                      title: Text('${t['title']}', style: TextStyle(decoration: t['status'] == 'done' ? TextDecoration.lineThrough : null)),
                      subtitle: t['dueAt'] == null ? null : Text('Due ${fmtDateTime(t['dueAt'])}'),
                      controlAffinity: ListTileControlAffinity.leading,
                      onChanged: s.can('leads.manage') ? (v) => _act(() => s.api.patch('/tasks/${t['id']}', {'status': v == true ? 'done' : 'open'}), v == true ? 'Task done' : 'Task reopened') : null,
                    ),
                ]),
              ),
            ],
            if (appts.isNotEmpty) ...[
              SectionTitle('Appointments'),
              VpCard(
                padding: const EdgeInsets.symmetric(vertical: 4),
                child: Column(children: [
                  for (final a in appts)
                    ListTile(
                      leading: const IconBadge(Icons.event_available_rounded, color: VpColors.blue, size: 38),
                      title: Text('${a['title']}', style: const TextStyle(fontWeight: FontWeight.w600)),
                      subtitle: Text(fmtDateTime(a['startsAt'])),
                      trailing: StatusPill(a['status'] as String?),
                    ),
                ]),
              ),
            ],
            SectionTitle('Call history'),
            if (calls.isEmpty)
              const VpCard(child: Text('No calls yet.', style: TextStyle(color: VpColors.ink400)))
            else
              VpCard(
                padding: const EdgeInsets.symmetric(vertical: 4),
                child: Column(children: [
                  for (final cl in calls)
                    ListTile(
                      onTap: () => openCall(context, cl['id'] as String),
                      leading: IconBadge(cl['direction'] == 'inbound' ? Icons.call_received_rounded : Icons.call_made_rounded, size: 38),
                      title: Text(dispositionLabel(cl['disposition'] as String? ?? cl['status'] as String?), style: const TextStyle(fontWeight: FontWeight.w600)),
                      subtitle: Text('${cl['campaignName'] ?? 'Direct'} · ${fmtRelative(cl['createdAt'])}', maxLines: 1, overflow: TextOverflow.ellipsis),
                      trailing: Text(fmtDuration(asNum(cl['durationSec'])), style: const TextStyle(fontWeight: FontWeight.w600)),
                    ),
                ]),
              ),
            if (manage && c['suppression'] == null && phone != null) ...[
              const SizedBox(height: 24),
              OutlinedButton.icon(
                style: OutlinedButton.styleFrom(foregroundColor: VpColors.red, side: BorderSide(color: VpColors.red.withValues(alpha: 0.4))),
                onPressed: () async {
                  final ok = await showDialog<bool>(
                    context: context,
                    builder: (d) => AlertDialog(
                      title: const Text('Add to Do-Not-Call list?'),
                      content: const Text('This number will never be called again and is removed from pending campaigns.'),
                      actions: [TextButton(onPressed: () => Navigator.pop(d, false), child: const Text('Cancel')), TextButton(onPressed: () => Navigator.pop(d, true), child: const Text('Add to DNC'))],
                    ),
                  );
                  if (ok == true) _act(() => s.api.post('/suppression', {'phone': phone, 'reason': 'Requested via mobile app'}), 'Added to Do-Not-Call list');
                },
                icon: const Icon(Icons.block_rounded),
                label: const Text('Add to Do-Not-Call list'),
              ),
            ],
          ]);
        },
      ),
    );
  }

  Widget _action(IconData icon, String label, VoidCallback? onTap) => Opacity(
        opacity: onTap == null ? 0.4 : 1,
        child: InkWell(
          onTap: onTap,
          borderRadius: BorderRadius.circular(14),
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
            child: Column(children: [
              IconBadge(icon, size: 46),
              const SizedBox(height: 6),
              Text(label, style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600)),
            ]),
          ),
        ),
      );

  Future<void> _editNotes(Map<String, dynamic> c) async {
    final ctrl = TextEditingController(text: c['notes'] as String?);
    final saved = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      builder: (ctx) => Padding(
        padding: EdgeInsets.fromLTRB(20, 0, 20, 20 + MediaQuery.of(ctx).viewInsets.bottom),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text('Notes', style: ctx.text.titleLarge),
          const SizedBox(height: 12),
          TextField(controller: ctrl, maxLines: 7, minLines: 4, maxLength: 5000, autofocus: true, decoration: const InputDecoration(hintText: 'Add context for your team…')),
          const SizedBox(height: 8),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Save notes')),
        ]),
      ),
    );
    if (saved == true) _act(() => context.read<Session>().api.patch('/contacts/${widget.id}', {'notes': ctrl.text}), 'Notes saved');
  }
}
