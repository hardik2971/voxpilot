import 'package:flutter/widgets.dart';
import 'package:package_info_plus/package_info_plus.dart';

/// The installed app's version as built from `pubspec.yaml` (`version: 1.0.3+4` → "1.0.3 (4)").
/// Read from the platform, so screens never need a hard-coded version string.
final Future<String> appVersion = PackageInfo.fromPlatform().then((i) => i.buildNumber.isEmpty ? i.version : '${i.version} (${i.buildNumber})');

/// Shows [appVersion] through [builder]; renders nothing until the version is known.
class AppVersion extends StatelessWidget {
  const AppVersion({super.key, required this.builder});
  final Widget Function(BuildContext context, String version) builder;

  @override
  Widget build(BuildContext context) => FutureBuilder<String>(
        future: appVersion,
        builder: (context, snap) => snap.hasData ? builder(context, snap.data!) : const SizedBox.shrink(),
      );
}
