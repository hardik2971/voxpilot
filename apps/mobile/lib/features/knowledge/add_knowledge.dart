import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/common.dart';
import '../../widgets/pick_file.dart';

/// Asks what to add, then uploads a file or opens the matching form. Returns true when a source was added.
Future<bool> addKnowledge(BuildContext context) async {
  final kind = await showModalBottomSheet<String>(
    context: context,
    showDragHandle: true,
    builder: (ctx) => SafeArea(
      child: Column(mainAxisSize: MainAxisSize.min, children: [
        const Padding(padding: EdgeInsets.fromLTRB(20, 0, 20, 8), child: Align(alignment: Alignment.centerLeft, child: Text('Add knowledge', style: TextStyle(fontWeight: FontWeight.w800, fontSize: 17)))),
        _option(ctx, 'file', Icons.upload_file_rounded, 'Upload a document', 'PDF, Word (.docx), TXT or Markdown, up to 10 MB'),
        _option(ctx, 'url', Icons.public_rounded, 'Single web page', 'Read one page, e.g. your pricing or FAQ'),
        _option(ctx, 'website', Icons.account_tree_rounded, 'Whole website', 'Crawl the pages of a site'),
        _option(ctx, 'text', Icons.edit_note_rounded, 'Write text', 'Type or paste answers directly'),
        const SizedBox(height: 8),
      ]),
    ),
  );
  if (kind == null || !context.mounted) return false;
  final api = context.read<Session>().api;

  if (kind == 'file') {
    final f = await pickUploadFile(context, extensions: const ['pdf', 'docx', 'txt', 'md', 'markdown'], allowCamera: false);
    if (f == null || !context.mounted) return false;
    try {
      await api.upload('/knowledge/sources', bytes: f.bytes, filename: f.name);
      if (context.mounted) context.toast('Uploaded. Processing ${f.name}…');
      return true;
    } catch (e) {
      if (context.mounted) context.toast(errorText(e), error: true);
      return false;
    }
  }
  final added = await Navigator.of(context).push<bool>(MaterialPageRoute(fullscreenDialog: true, builder: (_) => _KnowledgeForm(kind: kind)));
  return added == true;
}

Widget _option(BuildContext ctx, String value, IconData icon, String title, String sub) => ListTile(
      leading: IconBadge(icon, color: const Color(0xFF0E7490), size: 40),
      title: Text(title, style: const TextStyle(fontWeight: FontWeight.w600)),
      subtitle: Text(sub),
      onTap: () => Navigator.pop(ctx, value),
    );

class _KnowledgeForm extends StatefulWidget {
  const _KnowledgeForm({required this.kind});
  final String kind; // url | website | text
  @override
  State<_KnowledgeForm> createState() => _KnowledgeFormState();
}

class _KnowledgeFormState extends State<_KnowledgeForm> {
  final _name = TextEditingController();
  final _url = TextEditingController();
  final _content = TextEditingController();
  final _maxPages = TextEditingController(text: '50');
  final _maxDepth = TextEditingController(text: '3');
  bool _authorized = false;
  bool _sitemap = true;
  bool _busy = false;

  @override
  void dispose() {
    for (final c in [_name, _url, _content, _maxPages, _maxDepth]) {
      c.dispose();
    }
    super.dispose();
  }

  String get _title => switch (widget.kind) { 'url' => 'Add a web page', 'website' => 'Add a website', _ => 'Write text' };

  Future<void> _save() async {
    final name = _name.text.trim();
    final url = _url.text.trim();
    if (widget.kind == 'text') {
      if (name.length < 2) return context.toast('Give it a name', error: true);
      if (_content.text.trim().length < 20) return context.toast('Add at least 20 characters', error: true);
    } else {
      if (!RegExp(r'^https?://', caseSensitive: false).hasMatch(url)) return context.toast('Enter a full address starting with https://', error: true);
      if (!_authorized) return context.toast('Confirm you’re allowed to use this content', error: true);
    }
    final body = switch (widget.kind) {
      'url' => {'type': 'url', 'url': url, if (name.isNotEmpty) 'name': name, 'authorized': true},
      'website' => {
          'type': 'website',
          'startUrl': url,
          if (name.isNotEmpty) 'name': name,
          'maxPages': (int.tryParse(_maxPages.text) ?? 50).clamp(1, 500),
          'maxDepth': (int.tryParse(_maxDepth.text) ?? 3).clamp(0, 10),
          'useSitemap': _sitemap,
          'authorized': true,
        },
      _ => {'type': 'text', 'name': name, 'content': _content.text.trim()},
    };
    setState(() => _busy = true);
    try {
      await context.read<Session>().api.post('/knowledge/sources', body);
      if (!mounted) return;
      context.toast(widget.kind == 'website' ? 'Crawl started. Pages will appear as they’re read.' : 'Added. Processing now…');
      Navigator.pop(context, true);
    } catch (e) {
      if (mounted) context.toast(errorText(e), error: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: Text(_title)),
        body: ListView(padding: const EdgeInsets.fromLTRB(16, 8, 16, 40), children: [
          if (widget.kind != 'text') ...[
            TextField(
              controller: _url,
              keyboardType: TextInputType.url,
              autofocus: true,
              decoration: InputDecoration(labelText: widget.kind == 'website' ? 'Start URL *' : 'Page URL *', hintText: 'https://www.example.com/', prefixIcon: const Icon(Icons.public_rounded)),
            ),
            const SizedBox(height: 12),
          ],
          TextField(controller: _name, autofocus: widget.kind == 'text', decoration: InputDecoration(labelText: widget.kind == 'text' ? 'Name *' : 'Display name', hintText: widget.kind == 'text' ? 'e.g. Opening hours & policies' : 'Defaults to the address')),
          const SizedBox(height: 12),
          if (widget.kind == 'text')
            TextField(controller: _content, minLines: 10, maxLines: 20, decoration: const InputDecoration(labelText: 'Content *', alignLabelWithHint: true, hintText: 'Questions callers ask and the answers your agent should give…')),
          if (widget.kind == 'website') ...[
            Row(children: [
              Expanded(child: TextField(controller: _maxPages, keyboardType: TextInputType.number, decoration: const InputDecoration(labelText: 'Max pages', helperText: 'Up to 500'))),
              const SizedBox(width: 10),
              Expanded(child: TextField(controller: _maxDepth, keyboardType: TextInputType.number, decoration: const InputDecoration(labelText: 'Max link depth', helperText: '0 = start page only'))),
            ]),
            SwitchListTile(contentPadding: EdgeInsets.zero, value: _sitemap, onChanged: (v) => setState(() => _sitemap = v), title: const Text('Use sitemap.xml'), subtitle: const Text('Also find pages listed in the sitemap')),
            const Text('Only this site is crawled and robots.txt is respected. Path filters and scheduled re-crawls can be set on the website.', style: TextStyle(color: VpColors.ink500, fontSize: 12)),
          ],
          if (widget.kind != 'text')
            CheckboxListTile(
              contentPadding: EdgeInsets.zero,
              controlAffinity: ListTileControlAffinity.leading,
              value: _authorized,
              onChanged: (v) => setState(() => _authorized = v ?? false),
              title: const Text('I’m authorized to use this website’s content for my AI agents.'),
            ),
          const SizedBox(height: 16),
          FilledButton(
            onPressed: _busy ? null : _save,
            style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(52)),
            child: _busy ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2.2, color: Colors.white)) : Text(widget.kind == 'website' ? 'Start crawl' : 'Add to knowledge'),
          ),
        ]),
      );
}
