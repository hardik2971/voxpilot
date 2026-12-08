import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/api.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/common.dart';
import '../onboarding/illustrations.dart';

class LoginScreen extends StatefulWidget {
  const LoginScreen({super.key});
  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> with TickerProviderStateMixin {
  final _form = GlobalKey<FormState>();
  final _email = TextEditingController();
  final _password = TextEditingController();
  bool _obscure = true;
  bool _busy = false;
  String? _error;
  late final _intro = AnimationController(vsync: this, duration: const Duration(milliseconds: 900))..forward();
  late final _wave = AnimationController(vsync: this, duration: const Duration(seconds: 3))..repeat();
  /// Demo logins the server publishes when DEMO_MODE is on (workspace logins only; the app has no Super Admin area).
  List<({String email, String password})> _demos = const [];

  @override
  void initState() {
    super.initState();
    _loadDemos();
  }

  Future<void> _loadDemos() async {
    try {
      final cfg = await context.read<Session>().api.get('/public/config');
      final list = (cfg is Map ? cfg['demoAccounts'] : null) as List? ?? const [];
      final demos = [
        for (final d in list)
          if (d is Map && d['role'] == 'owner' && d['email'] is String && d['password'] is String) (email: d['email'] as String, password: d['password'] as String),
      ];
      if (mounted) setState(() => _demos = demos);
    } catch (_) {
      // No demo logins when the server is unreachable or demo mode is off.
    }
  }

  void _fillDemo(({String email, String password}) d) {
    HapticFeedback.selectionClick();
    setState(() {
      _email.text = d.email;
      _password.text = d.password;
      _error = null;
    });
  }

  @override
  void dispose() {
    _email.dispose();
    _password.dispose();
    _intro.dispose();
    _wave.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    FocusScope.of(context).unfocus();
    if (!(_form.currentState?.validate() ?? false)) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await context.read<Session>().login(_email.text, _password.text);
      HapticFeedback.lightImpact();
    } on ApiException catch (e) {
      HapticFeedback.heavyImpact();
      setState(() => _error = e.status == 429 ? 'Too many attempts. Please wait a few minutes and try again.' : e.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _web(String path) async {
    final api = context.read<Session>().api;
    await launchUrl(Uri.parse('${api.baseUrl}$path'), mode: LaunchMode.externalApplication);
  }

  void _forgot() {
    final ctrl = TextEditingController(text: _email.text);
    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      builder: (ctx) => _ForgotSheet(controller: ctrl),
    );
  }

  void _server() {
    final api = context.read<Session>().api;
    final ctrl = TextEditingController(text: api.baseUrl);
    showDialog(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Server address'),
        content: TextField(controller: ctrl, keyboardType: TextInputType.url, decoration: const InputDecoration(hintText: 'https://your-voxpilot-site')),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Cancel')),
          TextButton(
            onPressed: () async {
              await api.setBaseUrl(ctrl.text.isEmpty ? kDefaultBaseUrl : ctrl.text);
              if (ctx.mounted) Navigator.pop(ctx);
            },
            child: const Text('Save'),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final expired = context.select<Session, String?>((s) => s.expiredMessage);
    final a = CurvedAnimation(parent: _intro, curve: Curves.easeOutCubic);
    final topH = MediaQuery.of(context).size.height * 0.34;
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: SystemUiOverlayStyle.light,
      child: Scaffold(
        backgroundColor: Colors.white,
        body: SingleChildScrollView(
          child: Column(children: [
            // ---- hero
            Container(
              height: topH + 40,
              width: double.infinity,
              decoration: const BoxDecoration(gradient: VpColors.nightGradient),
              child: Stack(children: [
                Positioned(
                  top: -60,
                  right: -60,
                  child: Container(
                    width: 240,
                    height: 240,
                    decoration: BoxDecoration(shape: BoxShape.circle, gradient: RadialGradient(colors: [VpColors.brand500.withValues(alpha: 0.5), Colors.transparent])),
                  ),
                ),
                Positioned(
                  left: 0,
                  right: 0,
                  bottom: 56,
                  child: AnimatedBuilder(
                    animation: _wave,
                    builder: (_, _) => Opacity(opacity: 0.35, child: Center(child: Waveform(bars: 34, height: 46, barWidth: 3.5, color: VpColors.brand300))),
                  ),
                ),
                SafeArea(
                  child: Padding(
                    padding: const EdgeInsets.fromLTRB(24, 20, 24, 0),
                    child: FadeTransition(
                      opacity: a,
                      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        GestureDetector(onLongPress: _server, child: const LogoMark(size: 56)),
                        const SizedBox(height: 18),
                        Text('Welcome back', style: Theme.of(context).textTheme.headlineMedium?.copyWith(color: Colors.white, fontSize: 30)),
                        const SizedBox(height: 6),
                        Text('Sign in to manage your AI agents, calls and leads.', style: TextStyle(color: Colors.white.withValues(alpha: 0.72), fontSize: 14.5)),
                      ]),
                    ),
                  ),
                ),
              ]),
            ),
            // ---- form card
            Transform.translate(
              offset: const Offset(0, -36),
              child: AnimatedBuilder(
                animation: a,
                builder: (_, child) => Opacity(opacity: a.value, child: Transform.translate(offset: Offset(0, 30 * (1 - a.value)), child: child)),
                child: Container(
                  padding: const EdgeInsets.fromLTRB(24, 28, 24, 12),
                  decoration: const BoxDecoration(color: Colors.white, borderRadius: BorderRadius.vertical(top: Radius.circular(32))),
                  child: Form(
                    key: _form,
                    child: AutofillGroup(
                      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                        if (expired != null && _error == null) _Banner(expired, tone: VpColors.amber),
                        if (_error != null) _Banner(_error!, tone: VpColors.red),
                        const _Label('Work email'),
                        TextFormField(
                          controller: _email,
                          keyboardType: TextInputType.emailAddress,
                          autofillHints: const [AutofillHints.email, AutofillHints.username],
                          textInputAction: TextInputAction.next,
                          decoration: const InputDecoration(hintText: 'you@example.com', prefixIcon: Icon(Icons.mail_outline_rounded)),
                          validator: (v) => (v == null || !RegExp(r'^[^@\s]+@[^@\s]+\.[^@\s]+$').hasMatch(v.trim())) ? 'Enter a valid email address' : null,
                        ),
                        const SizedBox(height: 16),
                        Row(children: [
                          const Expanded(child: _Label('Password')),
                          GestureDetector(onTap: _forgot, child: const Padding(padding: EdgeInsets.only(bottom: 8), child: Text('Forgot password?', style: TextStyle(color: VpColors.brand700, fontWeight: FontWeight.w600, fontSize: 13)))),
                        ]),
                        TextFormField(
                          controller: _password,
                          obscureText: _obscure,
                          autofillHints: const [AutofillHints.password],
                          textInputAction: TextInputAction.done,
                          onFieldSubmitted: (_) => _submit(),
                          decoration: InputDecoration(
                            hintText: '••••••••',
                            prefixIcon: const Icon(Icons.lock_outline_rounded),
                            suffixIcon: IconButton(
                              onPressed: () => setState(() => _obscure = !_obscure),
                              icon: Icon(_obscure ? Icons.visibility_outlined : Icons.visibility_off_outlined),
                              tooltip: _obscure ? 'Show password' : 'Hide password',
                            ),
                          ),
                          validator: (v) => (v == null || v.isEmpty) ? 'Enter your password' : null,
                        ),
                        const SizedBox(height: 24),
                        DecoratedBox(
                          decoration: BoxDecoration(
                            borderRadius: BorderRadius.circular(14),
                            boxShadow: [BoxShadow(color: VpColors.brand600.withValues(alpha: 0.35), blurRadius: 20, offset: const Offset(0, 8))],
                          ),
                          child: FilledButton(
                            onPressed: _busy ? null : _submit,
                            child: AnimatedSwitcher(
                              duration: const Duration(milliseconds: 200),
                              child: _busy
                                  ? const SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.4, color: Colors.white))
                                  : const Text('Sign in'),
                            ),
                          ),
                        ),
                        if (_demos.isNotEmpty) ...[
                          const SizedBox(height: 22),
                          Row(children: [
                            const Expanded(child: Divider()),
                            Padding(padding: const EdgeInsets.symmetric(horizontal: 12), child: Text('DEMO ACCOUNT', style: TextStyle(color: VpColors.ink400, fontSize: 11.5, fontWeight: FontWeight.w700, letterSpacing: 1.2))),
                            const Expanded(child: Divider()),
                          ]),
                          const SizedBox(height: 12),
                          for (final d in _demos) _DemoCard(email: d.email, onTap: _busy ? null : () => _fillDemo(d)),
                        ],
                        const SizedBox(height: 22),
                        Row(children: [
                          const Expanded(child: Divider()),
                          Padding(padding: const EdgeInsets.symmetric(horizontal: 12), child: Text('New to VoxPilot?', style: TextStyle(color: VpColors.ink400, fontSize: 12.5))),
                          const Expanded(child: Divider()),
                        ]),
                        const SizedBox(height: 14),
                        OutlinedButton.icon(
                          onPressed: () => _web('/register'),
                          icon: const Icon(Icons.open_in_new_rounded, size: 18),
                          label: const Text('Create a free account'),
                          style: OutlinedButton.styleFrom(minimumSize: const Size.fromHeight(50), foregroundColor: VpColors.ink800),
                        ),
                        const SizedBox(height: 20),
                        Row(mainAxisAlignment: MainAxisAlignment.center, children: [
                          const Icon(Icons.shield_outlined, size: 15, color: VpColors.ink400),
                          const SizedBox(width: 6),
                          Text('Encrypted sign-in · GDPR & TCPA-ready', style: TextStyle(color: VpColors.ink400, fontSize: 12)),
                        ]),
                      ]),
                    ),
                  ),
                ),
              ),
            ),
          ]),
        ),
      ),
    );
  }
}

class _DemoCard extends StatelessWidget {
  const _DemoCard({required this.email, required this.onTap});
  final String email;
  final VoidCallback? onTap;
  @override
  Widget build(BuildContext context) => Material(
        color: VpColors.brand50,
        borderRadius: BorderRadius.circular(16),
        child: InkWell(
          onTap: onTap,
          borderRadius: BorderRadius.circular(16),
          child: Container(
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(borderRadius: BorderRadius.circular(16), border: Border.all(color: VpColors.brand100)),
            child: Row(children: [
              Container(
                width: 40,
                height: 40,
                decoration: BoxDecoration(gradient: VpColors.heroGradient, borderRadius: BorderRadius.circular(12)),
                child: const Icon(Icons.business_rounded, color: Colors.white, size: 20),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  const Text('Workspace owner', style: TextStyle(fontWeight: FontWeight.w700, fontSize: 14, color: VpColors.ink900)),
                  const SizedBox(height: 2),
                  Text(email, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 12, color: VpColors.ink500)),
                ]),
              ),
              const Text('Tap to fill', style: TextStyle(color: VpColors.brand700, fontWeight: FontWeight.w600, fontSize: 12.5)),
            ]),
          ),
        ),
      );
}

class _Label extends StatelessWidget {
  const _Label(this.text);
  final String text;
  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.only(bottom: 8, left: 2),
        child: Text(text, style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 13.5, color: VpColors.ink800)),
      );
}

class _Banner extends StatelessWidget {
  const _Banner(this.text, {required this.tone});
  final String text;
  final Color tone;
  @override
  Widget build(BuildContext context) => Container(
        margin: const EdgeInsets.only(bottom: 18),
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(color: tone.withValues(alpha: 0.08), borderRadius: BorderRadius.circular(14), border: Border.all(color: tone.withValues(alpha: 0.3))),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Icon(Icons.info_outline_rounded, color: tone, size: 20),
          const SizedBox(width: 10),
          Expanded(child: Text(text, style: TextStyle(color: Color.lerp(tone, VpColors.ink900, 0.45), fontSize: 13.5, height: 1.35))),
        ]),
      );
}

class _ForgotSheet extends StatefulWidget {
  const _ForgotSheet({required this.controller});
  final TextEditingController controller;
  @override
  State<_ForgotSheet> createState() => _ForgotSheetState();
}

class _ForgotSheetState extends State<_ForgotSheet> {
  bool _busy = false;
  bool _sent = false;

  Future<void> _send() async {
    if (!widget.controller.text.contains('@')) return;
    setState(() => _busy = true);
    try {
      await context.read<Session>().api.post('/auth/forgot-password', {'email': widget.controller.text.trim()});
      setState(() => _sent = true);
    } catch (e) {
      if (mounted) context.toast(errorText(e), error: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Padding(
        padding: EdgeInsets.fromLTRB(24, 0, 24, 24 + MediaQuery.of(context).viewInsets.bottom),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          IconBadge(_sent ? Icons.mark_email_read_rounded : Icons.key_rounded, size: 52),
          const SizedBox(height: 14),
          Text(_sent ? 'Check your inbox' : 'Reset your password', style: context.text.titleLarge),
          const SizedBox(height: 6),
          Text(
            _sent ? 'If an account exists for ${widget.controller.text.trim()}, we’ve sent a link to reset the password.' : 'Enter your email and we’ll send you a reset link.',
            style: const TextStyle(color: VpColors.ink500, height: 1.4),
          ),
          const SizedBox(height: 18),
          if (!_sent) ...[
            TextField(controller: widget.controller, keyboardType: TextInputType.emailAddress, autofocus: true, decoration: const InputDecoration(hintText: 'you@example.com', prefixIcon: Icon(Icons.mail_outline_rounded))),
            const SizedBox(height: 16),
            FilledButton(onPressed: _busy ? null : _send, child: _busy ? const SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.4, color: Colors.white)) : const Text('Send reset link')),
          ] else
            FilledButton(onPressed: () => Navigator.pop(context), child: const Text('Done')),
        ]),
      );
}
