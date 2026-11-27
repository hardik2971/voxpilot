import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'core/api.dart';
import 'core/session.dart';
import 'core/theme.dart';
import 'features/auth/login_screen.dart';
import 'features/onboarding/onboarding_screen.dart';
import 'features/onboarding/splash_screen.dart';
import 'features/shell/home_shell.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  GoogleFonts.config.allowRuntimeFetching = true;
  SystemChrome.setEnabledSystemUIMode(SystemUiMode.edgeToEdge);
  SystemChrome.setSystemUIOverlayStyle(const SystemUiOverlayStyle(statusBarColor: Colors.transparent, systemNavigationBarColor: Colors.transparent));
  final prefs = await SharedPreferences.getInstance();
  final themePref = ThemePref(prefs);
  runApp(MultiProvider(
    providers: [
      ChangeNotifierProvider(create: (_) => Session(ApiClient())),
      ChangeNotifierProvider.value(value: themePref),
    ],
    child: const VoxPilotApp(),
  ));
}

class ThemePref extends ChangeNotifier {
  ThemePref(this._prefs) : mode = ThemeMode.values[(_prefs.getInt('vp_theme') ?? 0).clamp(0, 2)];
  final SharedPreferences _prefs;
  ThemeMode mode;
  void set(ThemeMode m) {
    mode = m;
    _prefs.setInt('vp_theme', m.index);
    notifyListeners();
  }
}

class VoxPilotApp extends StatelessWidget {
  const VoxPilotApp({super.key});

  @override
  Widget build(BuildContext context) {
    final stage = context.select<Session, AuthStage>((s) => s.stage);
    final tenantId = context.select<Session, String?>((s) => s.tenant?.id);
    final mode = context.watch<ThemePref>().mode;

    Widget home;
    switch (stage) {
      case AuthStage.booting:
        home = const SplashScreen(key: ValueKey('splash'));
      case AuthStage.onboarding:
        home = const OnboardingScreen(key: ValueKey('onboarding'));
      case AuthStage.signedOut:
        home = Theme(data: VpTheme.light(), child: const LoginScreen(key: ValueKey('login')));
      case AuthStage.signedIn:
        // Re-key on workspace switch so every screen reloads for the new tenant.
        home = tenantId == null ? const NoWorkspaceScreen(key: ValueKey('none')) : HomeShell(key: ValueKey('shell-$tenantId'));
    }

    return MaterialApp(
      title: 'VoxPilot',
      debugShowCheckedModeBanner: false,
      theme: VpTheme.light(),
      darkTheme: VpTheme.dark(),
      themeMode: mode,
      home: AnimatedSwitcher(
        duration: const Duration(milliseconds: 600),
        switchInCurve: Curves.easeOutCubic,
        switchOutCurve: Curves.easeInCubic,
        transitionBuilder: (child, a) => FadeTransition(
          opacity: a,
          child: ScaleTransition(scale: Tween(begin: 0.98, end: 1.0).animate(a), child: child),
        ),
        child: home,
      ),
    );
  }
}

class NoWorkspaceScreen extends StatelessWidget {
  const NoWorkspaceScreen({super.key});
  @override
  Widget build(BuildContext context) => Scaffold(
        body: SafeArea(
          child: Padding(
            padding: const EdgeInsets.all(28),
            child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
              const Icon(Icons.apartment_rounded, size: 56, color: VpColors.brand600),
              const SizedBox(height: 16),
              Text('No workspace yet', style: Theme.of(context).textTheme.titleLarge),
              const SizedBox(height: 8),
              const Text('Your account isn’t part of a workspace. Create one on the website or ask a teammate to invite you.', textAlign: TextAlign.center),
              const SizedBox(height: 24),
              OutlinedButton(onPressed: () => context.read<Session>().logout(), child: const Text('Sign out')),
            ]),
          ),
        ),
      );
}
