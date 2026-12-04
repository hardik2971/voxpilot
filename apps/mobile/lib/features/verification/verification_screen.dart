import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/api.dart';
import '../../core/format.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/common.dart';
import '../../widgets/pick_file.dart';

const _businessTypes = [
  ('sole_proprietor', 'Sole proprietor'),
  ('partnership', 'Partnership'),
  ('llc', 'LLC / private limited'),
  ('corporation', 'Corporation'),
  ('non_profit', 'Non-profit'),
  ('government', 'Government'),
];
const _docKinds = [
  ('business_registration', 'Business registration'),
  ('proof_of_address', 'Proof of address'),
  ('tax_certificate', 'Tax certificate'),
  ('id_document', 'ID document'),
  ('other', 'Other'),
];
String _docLabel(String? k) => _docKinds.firstWhere((d) => d.$1 == k, orElse: () => ('', humanize(k))).$2;

/// Business verification (KYC): details, supporting documents, submit for review.
class VerificationScreen extends StatefulWidget {
  const VerificationScreen({super.key});
  @override
  State<VerificationScreen> createState() => _VerificationScreenState();
}

class _VerificationScreenState extends State<VerificationScreen> {
  Map<String, dynamic>? _data;
  Object? _error;
  bool _busy = false;

  final _c = <String, TextEditingController>{
    for (final k in ['businessName', 'registrationNumber', 'taxId', 'website', 'line1', 'line2', 'city', 'region', 'postalCode', 'country', 'contactName', 'contactEmail', 'contactPhone']) k: TextEditingController(),
  };
  String? _businessType;

  ApiClient get _api => context.read<Session>().api;
  bool get _manage => context.read<Session>().can('compliance.manage');

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    for (final c in _c.values) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _load() async {
    try {
      _apply((await _api.get('/kyc') as Map).cast<String, dynamic>());
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  void _apply(Map<String, dynamic> d) {
    final s = (d['submission'] as Map?)?.cast<String, dynamic>();
    final a = (s?['address'] as Map?)?.cast<String, dynamic>() ?? const {};
    final ct = (s?['contact'] as Map?)?.cast<String, dynamic>() ?? const {};
    _c['businessName']!.text = '${s?['businessName'] ?? ''}';
    _c['registrationNumber']!.text = '${s?['registrationNumber'] ?? ''}';
    _c['taxId']!.text = '${s?['taxId'] ?? ''}';
    _c['website']!.text = '${s?['website'] ?? ''}';
    for (final k in ['line1', 'line2', 'city', 'region', 'postalCode']) {
      _c[k]!.text = '${a[k] ?? ''}';
    }
    _c['country']!.text = '${(a['country'] as String?)?.isNotEmpty == true ? a['country'] : d['tenantCountry'] ?? ''}';
    _c['contactName']!.text = '${ct['name'] ?? ''}';
    _c['contactEmail']!.text = '${ct['email'] ?? ''}';
    _c['contactPhone']!.text = '${ct['phone'] ?? ''}';
    final bt = s?['businessType'] as String?;
    _businessType = _businessTypes.any((t) => t.$1 == bt) ? bt : null;
    if (mounted) {
      setState(() {
        _data = d;
        _error = null;
      });
    }
  }

  Map<String, dynamic> _draft() => {
        'businessName': _c['businessName']!.text.trim(),
        if (_businessType != null) 'businessType': _businessType,
        'registrationNumber': _c['registrationNumber']!.text.trim(),
        'taxId': _c['taxId']!.text.trim(),
        'website': _c['website']!.text.trim(),
        'address': {
          for (final k in ['line1', 'line2', 'city', 'region', 'postalCode']) k: _c[k]!.text.trim(),
          if (_c['country']!.text.trim().length == 2) 'country': _c['country']!.text.trim().toUpperCase(),
        },
        'contact': {
          'name': _c['contactName']!.text.trim(),
          if (_c['contactEmail']!.text.trim().isNotEmpty) 'email': _c['contactEmail']!.text.trim(),
          'phone': _c['contactPhone']!.text.trim(),
        },
      };

  Future<void> _run(Future<dynamic> Function() action, String ok) async {
    setState(() => _busy = true);
    try {
      final r = await action();
      if (r is Map) _apply(r.cast<String, dynamic>());
      if (mounted) context.toast(ok);
    } catch (e) {
      if (mounted) context.toast(errorText(e), error: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _save() => _run(() => _api.put('/kyc', _draft()), 'Details saved');

  Future<void> _submit() async {
    final go = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Submit for review?'),
        content: const Text('Your details and documents will be sent to the VoxPilot team. You’ll get a notification when the review is done.'),
        actions: [TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')), FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Submit'))],
      ),
    );
    if (go != true) return;
    await _run(() async {
      await _api.put('/kyc', _draft());
      return _api.post('/kyc/submit');
    }, 'Submitted for review');
  }

  Future<void> _addDocument() async {
    final kind = await showModalBottomSheet<String>(
      context: context,
      showDragHandle: true,
      builder: (ctx) => SafeArea(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          const Padding(padding: EdgeInsets.fromLTRB(20, 0, 20, 8), child: Align(alignment: Alignment.centerLeft, child: Text('What kind of document?', style: TextStyle(fontWeight: FontWeight.w700, fontSize: 16)))),
          for (final (v, l) in _docKinds) ListTile(leading: const Icon(Icons.description_outlined), title: Text(l), onTap: () => Navigator.pop(ctx, v)),
          const SizedBox(height: 8),
        ]),
      ),
    );
    if (kind == null || !mounted) return;
    final f = await pickUploadFile(context, extensions: const ['pdf', 'png', 'jpg', 'jpeg']);
    if (f == null || !mounted) return;
    await _run(() => _api.upload('/kyc/documents', bytes: f.bytes, filename: f.name, fields: {'type': kind}), 'Document uploaded');
  }

  Future<void> _deleteDocument(Map<String, dynamic> d) async {
    final go = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Remove document?'),
        content: Text('${d['name']}'),
        actions: [TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')), FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Remove'))],
      ),
    );
    if (go == true) await _run(() => _api.delete('/kyc/documents/${d['id']}'), 'Document removed');
  }

  @override
  Widget build(BuildContext context) {
    final d = _data;
    return Scaffold(
      appBar: AppBar(title: const Text('Business verification')),
      body: _error != null
          ? ErrorView(error: _error!, onRetry: _load)
          : d == null
              ? const ListSkeleton()
              : RefreshIndicator(onRefresh: _load, child: _body(d)),
    );
  }

  Widget _body(Map<String, dynamic> d) {
    final s = (d['submission'] as Map?)?.cast<String, dynamic>();
    final status = (s?['status'] as String?) ?? 'none';
    final approved = d['status'] == 'approved';
    final canEdit = d['canEdit'] == true && _manage;
    final docs = ((s?['documents'] as List?) ?? const []).cast<Map>().map((m) => m.cast<String, dynamic>()).toList();
    final notes = '${s?['reviewNotes'] ?? ''}'.trim();

    final (IconData icon, Color color, String title, String sub) = switch (status) {
      'approved' => (Icons.verified_rounded, VpColors.green, 'Verified', 'Your business is verified. Regulated phone numbers are unlocked.'),
      'submitted' => (Icons.hourglass_top_rounded, VpColors.amber, 'Submitted', 'Waiting for review. You can still edit until the review starts.'),
      'in_review' => (Icons.manage_search_rounded, VpColors.blue, 'In review', 'The VoxPilot team is checking your details.'),
      'rejected' => (Icons.error_outline_rounded, VpColors.red, 'Changes needed', 'Update your details or documents and submit again.'),
      _ => (Icons.shield_outlined, VpColors.brand600, approved ? 'Verified · updating' : 'Not verified yet', 'Some countries require business verification before you can buy phone numbers.'),
    };

    return ListView(padding: const EdgeInsets.fromLTRB(16, 4, 16, 40), children: [
      VpCard(
        child: Row(children: [
          IconBadge(icon, color: color, size: 52),
          const SizedBox(width: 14),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(title, style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 17)),
              const SizedBox(height: 2),
              Text(sub, style: const TextStyle(color: VpColors.ink500, fontSize: 12.5)),
              if (s?['submittedAt'] != null) Text('Submitted ${fmtRelative(s!['submittedAt'])}', style: const TextStyle(color: VpColors.ink400, fontSize: 11.5)),
            ]),
          ),
        ]),
      ),
      if (notes.isNotEmpty) ...[
        const SizedBox(height: 10),
        VpCard(
          color: context.isDark ? null : VpColors.amberSoft,
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            const Text('Reviewer notes', style: TextStyle(fontWeight: FontWeight.w700, color: Color(0xFF92400E))),
            const SizedBox(height: 4),
            Text(notes),
          ]),
        ),
      ],
      if (!_manage)
        const Padding(padding: EdgeInsets.fromLTRB(4, 14, 4, 0), child: Text('Only workspace owners and admins can change verification details.', style: TextStyle(color: VpColors.ink500, fontSize: 12.5))),
      if (!canEdit && _manage && status == 'approved') ...[
        const SizedBox(height: 12),
        OutlinedButton.icon(
          onPressed: _busy ? null : () => _run(() => _api.post('/kyc/reopen'), 'You can now update your details'),
          icon: const Icon(Icons.edit_rounded),
          label: const Text('Update my details'),
        ),
      ],

      const SectionTitle('Business details'),
      VpCard(
        child: Column(children: [
          _field('businessName', 'Legal business name *', canEdit),
          Padding(
            padding: const EdgeInsets.only(bottom: 12),
            child: DropdownButtonFormField<String>(
              initialValue: _businessType,
              decoration: const InputDecoration(labelText: 'Business type *'),
              items: [for (final (v, l) in _businessTypes) DropdownMenuItem(value: v, child: Text(l))],
              onChanged: canEdit ? (v) => setState(() => _businessType = v) : null,
            ),
          ),
          _field('registrationNumber', 'Registration number *', canEdit),
          _field('taxId', 'Tax ID / GST / VAT', canEdit),
          _field('website', 'Website', canEdit, keyboard: TextInputType.url, last: true),
        ]),
      ),
      const SectionTitle('Registered address'),
      VpCard(
        child: Column(children: [
          _field('line1', 'Address line 1 *', canEdit),
          _field('line2', 'Address line 2', canEdit),
          Row(children: [Expanded(child: _field('city', 'City *', canEdit)), const SizedBox(width: 10), Expanded(child: _field('region', 'State / region', canEdit))]),
          Row(children: [
            Expanded(child: _field('postalCode', 'Postal code', canEdit, last: true)),
            const SizedBox(width: 10),
            Expanded(child: _field('country', 'Country code *', canEdit, hint: 'e.g. IN, US', caps: true, last: true)),
          ]),
        ]),
      ),
      const SectionTitle('Contact person'),
      VpCard(
        child: Column(children: [
          _field('contactName', 'Full name *', canEdit),
          _field('contactEmail', 'Email *', canEdit, keyboard: TextInputType.emailAddress),
          _field('contactPhone', 'Phone', canEdit, keyboard: TextInputType.phone, last: true),
        ]),
      ),
      if (canEdit) ...[
        const SizedBox(height: 12),
        OutlinedButton.icon(onPressed: _busy ? null : _save, icon: const Icon(Icons.save_outlined), label: const Text('Save details')),
      ],

      SectionTitle('Documents (${docs.length})'),
      VpCard(
        padding: const EdgeInsets.symmetric(vertical: 4),
        child: Column(children: [
          if (docs.isEmpty)
            const Padding(
              padding: EdgeInsets.all(16),
              child: Text('Add your business registration certificate and, if you have them, proof of address or a tax certificate. PDF, PNG or JPG, up to 10 MB each.', style: TextStyle(color: VpColors.ink500, fontSize: 12.5)),
            ),
          for (final doc in docs)
            ListTile(
              leading: IconBadge('${doc['mimeType']}'.startsWith('image/') ? Icons.image_rounded : Icons.picture_as_pdf_rounded, size: 40),
              title: Text('${doc['name']}', maxLines: 1, overflow: TextOverflow.ellipsis),
              subtitle: Text('${_docLabel(doc['type'] as String?)} · ${fmtRelative(doc['uploadedAt'])}'),
              onTap: doc['url'] == null ? null : () => launchUrl(Uri.parse('${doc['url']}'), mode: LaunchMode.externalApplication),
              trailing: canEdit ? IconButton(tooltip: 'Remove', icon: const Icon(Icons.delete_outline_rounded), onPressed: _busy ? null : () => _deleteDocument(doc)) : null,
            ),
        ]),
      ),
      if (canEdit) ...[
        const SizedBox(height: 12),
        OutlinedButton.icon(onPressed: _busy ? null : _addDocument, icon: const Icon(Icons.add_a_photo_outlined), label: const Text('Add document')),
      ],
      if (canEdit && status != 'submitted') ...[
        const SizedBox(height: 22),
        FilledButton.icon(
          onPressed: _busy ? null : _submit,
          icon: _busy ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2.2, color: Colors.white)) : const Icon(Icons.send_rounded),
          label: Text(status == 'rejected' ? 'Submit again' : 'Submit for review'),
          style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(52)),
        ),
      ],
    ]);
  }

  Widget _field(String key, String label, bool enabled, {TextInputType? keyboard, String? hint, bool caps = false, bool last = false}) => Padding(
        padding: EdgeInsets.only(bottom: last ? 0 : 12),
        child: TextField(
          controller: _c[key],
          enabled: enabled,
          keyboardType: keyboard,
          maxLength: caps ? 2 : null,
          textCapitalization: caps ? TextCapitalization.characters : TextCapitalization.none,
          decoration: InputDecoration(labelText: label, hintText: hint, counterText: ''),
        ),
      );
}
