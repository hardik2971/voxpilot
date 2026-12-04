import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';

import '../widgets/common.dart';
import 'session.dart';
import 'theme.dart';

/// Opens a page of the VoxPilot web app (e.g. `/app/flows`) in the browser.
/// The browser keeps its own sign-in, so the user may be asked to sign in there once.
Future<void> openOnWeb(BuildContext context, String path) async {
  final base = context.read<Session>().api.baseUrl.replaceAll(RegExp(r'/+$'), '');
  final ok = await launchUrl(Uri.parse('$base$path'), mode: LaunchMode.externalApplication);
  if (!ok && context.mounted) context.toast('Couldn’t open the browser', error: true);
}

/// Full-page explainer for tools that only work well on a larger screen, with an "Open on website" button.
class WebOnlyScreen extends StatelessWidget {
  const WebOnlyScreen({super.key, required this.title, required this.icon, required this.color, required this.message, required this.path, this.points = const []});
  final String title;
  final IconData icon;
  final Color color;
  final String message;
  final String path;
  final List<String> points;

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: Text(title)),
        body: ListView(padding: const EdgeInsets.fromLTRB(20, 24, 20, 40), children: [
          Center(child: IconBadge(icon, color: color, size: 84)),
          const SizedBox(height: 20),
          Text(title, textAlign: TextAlign.center, style: context.text.titleLarge?.copyWith(fontWeight: FontWeight.w800)),
          const SizedBox(height: 8),
          Text(message, textAlign: TextAlign.center, style: context.text.bodyMedium?.copyWith(color: VpColors.ink500, height: 1.45)),
          if (points.isNotEmpty) ...[
            const SizedBox(height: 22),
            VpCard(
              child: Column(children: [
                for (final p in points)
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 6),
                    child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Icon(Icons.check_circle_rounded, size: 18, color: color),
                      const SizedBox(width: 10),
                      Expanded(child: Text(p)),
                    ]),
                  ),
              ]),
            ),
          ],
          const SizedBox(height: 24),
          FilledButton.icon(
            onPressed: () => openOnWeb(context, path),
            icon: const Icon(Icons.open_in_new_rounded),
            label: const Text('Open on website'),
            style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(52)),
          ),
          const SizedBox(height: 10),
          const Text('Opens in your browser. Sign in there with the same account if asked.', textAlign: TextAlign.center, style: TextStyle(color: VpColors.ink400, fontSize: 12)),
        ]),
      );
}
