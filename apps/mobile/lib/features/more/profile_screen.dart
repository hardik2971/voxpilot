import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../core/api.dart';
import '../../core/app_version.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../main.dart';
import '../../widgets/common.dart';

Future<void> confirmSignOut(BuildContext context) async {
  final ok = await showDialog<bool>(
    context: context,
    builder: (d) => AlertDialog(
      title: const Text('Sign out?'),
      content: const Text('You’ll need to sign in again to use VoxPilot on this device.'),
      actions: [TextButton(onPressed: () => Navigator.pop(d, false), child: const Text('Cancel')), TextButton(onPressed: () => Navigator.pop(d, true), child: const Text('Sign out'))],
    ),
  );
  if (ok == true && context.mounted) {
    Navigator.of(context).popUntil((r) => r.isFirst);
    await context.read<Session>().logout();
  }
}

Future<void> showWorkspaceSwitcher(BuildContext context) => showModalBottomSheet(
      context: context,
      builder: (ctx) {
        final s = ctx.read<Session>();
        return SafeArea(
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            Text('Switch workspace', style: ctx.text.titleMedium),
            const SizedBox(height: 8),
            for (final m in s.memberships)
              ListTile(
                leading: Avatar(m.name, size: 38),
                title: Text(m.name, style: const TextStyle(fontWeight: FontWeight.w600)),
                subtitle: Text(m.role.replaceAll('_', ' ')),
                trailing: m.tenantId == s.tenant?.id ? const Icon(Icons.check_circle_rounded, color: VpColors.brand600) : null,
                onTap: () async {
                  Navigator.pop(ctx);
                  if (m.tenantId == s.tenant?.id) return;
                  try {
                    Navigator.of(context).popUntil((r) => r.isFirst);
                    await s.switchTenant(m.tenantId);
                  } catch (e) {
                    if (context.mounted) context.toast(errorText(e), error: true);
                  }
                },
              ),
            const SizedBox(height: 12),
          ]),
        );
      },
    );

class ProfileScreen extends StatelessWidget {
  const ProfileScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final s = context.watch<Session>();
    final theme = context.watch<ThemePref>();
    return Scaffold(
      appBar: AppBar(title: const Text('Profile & settings')),
      body: ListView(padding: const EdgeInsets.fromLTRB(16, 4, 16, 40), children: [
        Center(
          child: Column(children: [
            Avatar(s.user?.name ?? '?', size: 84),
            const SizedBox(height: 12),
            Text(s.user?.name ?? '', style: context.text.titleLarge),
            Text(s.user?.email ?? '', style: const TextStyle(color: VpColors.ink500)),
            if (s.user?.emailVerified == false) ...[
              const SizedBox(height: 10),
              TextButton.icon(
                onPressed: () async {
                  try {
                    await s.api.post('/auth/resend-verification');
                    if (context.mounted) context.toast('Verification email sent');
                  } catch (e) {
                    if (context.mounted) context.toast(errorText(e), error: true);
                  }
                },
                icon: const Icon(Icons.mark_email_unread_outlined, color: VpColors.amber),
                label: const Text('Verify your email — resend link'),
              ),
            ],
          ]),
        ),
        SectionTitle('Account'),
        VpCard(
          padding: const EdgeInsets.symmetric(vertical: 4),
          child: Column(children: [
            ListTile(leading: const Icon(Icons.badge_outlined), title: const Text('Edit name'), trailing: const Icon(Icons.chevron_right_rounded), onTap: () => _editName(context)),
            const Divider(indent: 56),
            ListTile(leading: const Icon(Icons.lock_outline_rounded), title: const Text('Change password'), trailing: const Icon(Icons.chevron_right_rounded), onTap: () => _changePassword(context)),
            const Divider(indent: 56),
            ListTile(
              leading: const Icon(Icons.devices_other_rounded),
              title: const Text('Sign out of all devices'),
              onTap: () async {
                try {
                  await s.api.post('/auth/logout-all');
                } catch (_) {}
                if (context.mounted) {
                  Navigator.of(context).popUntil((r) => r.isFirst);
                  await context.read<Session>().logout();
                }
              },
            ),
          ]),
        ),
        SectionTitle('Workspace'),
        VpCard(
          padding: const EdgeInsets.symmetric(vertical: 4),
          child: Column(children: [
            ListTile(
              leading: const Icon(Icons.apartment_rounded),
              title: Text(s.tenant?.name ?? ''),
              subtitle: Text('Role: ${s.tenant?.roleName.replaceAll('_', ' ')}'),
              trailing: s.memberships.length > 1 ? const Text('Switch', style: TextStyle(color: VpColors.brand600, fontWeight: FontWeight.w600)) : null,
              onTap: s.memberships.length > 1 ? () => showWorkspaceSwitcher(context) : null,
            ),
          ]),
        ),
        SectionTitle('Appearance'),
        SegmentedButton<ThemeMode>(
          segments: const [
            ButtonSegment(value: ThemeMode.system, label: Text('System'), icon: Icon(Icons.brightness_auto_rounded)),
            ButtonSegment(value: ThemeMode.light, label: Text('Light'), icon: Icon(Icons.light_mode_rounded)),
            ButtonSegment(value: ThemeMode.dark, label: Text('Dark'), icon: Icon(Icons.dark_mode_rounded)),
          ],
          selected: {theme.mode},
          onSelectionChanged: (v) => theme.set(v.first),
        ),
        SectionTitle('About'),
        VpCard(
          child: Column(children: [
            InfoRow('Server', s.api.baseUrl, icon: Icons.dns_outlined),
            AppVersion(builder: (_, v) => InfoRow('Version', v, icon: Icons.info_outline_rounded)),
          ]),
        ),
        const SizedBox(height: 24),
        FilledButton.icon(
          onPressed: () => confirmSignOut(context),
          style: FilledButton.styleFrom(backgroundColor: VpColors.red),
          icon: const Icon(Icons.logout_rounded),
          label: const Text('Sign out'),
        ),
      ]),
    );
  }

  Future<void> _editName(BuildContext context) async {
    final s = context.read<Session>();
    final ctrl = TextEditingController(text: s.user?.name);
    final ok = await showDialog<bool>(
      context: context,
      builder: (d) => AlertDialog(
        title: const Text('Your name'),
        content: TextField(controller: ctrl, autofocus: true, textCapitalization: TextCapitalization.words),
        actions: [TextButton(onPressed: () => Navigator.pop(d, false), child: const Text('Cancel')), TextButton(onPressed: () => Navigator.pop(d, true), child: const Text('Save'))],
      ),
    );
    if (ok != true || ctrl.text.trim().length < 2) return;
    try {
      await s.api.patch('/auth/profile', {'name': ctrl.text.trim()});
      await s.reloadMe();
      if (context.mounted) context.toast('Name updated');
    } catch (e) {
      if (context.mounted) context.toast(errorText(e), error: true);
    }
  }

  Future<void> _changePassword(BuildContext context) async {
    final cur = TextEditingController(), next = TextEditingController();
    await showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      builder: (ctx) => Padding(
        padding: EdgeInsets.fromLTRB(20, 0, 20, 20 + MediaQuery.of(ctx).viewInsets.bottom),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text('Change password', style: ctx.text.titleLarge),
          const SizedBox(height: 14),
          TextField(controller: cur, obscureText: true, decoration: const InputDecoration(labelText: 'Current password')),
          const SizedBox(height: 12),
          TextField(controller: next, obscureText: true, decoration: const InputDecoration(labelText: 'New password', helperText: 'At least 10 characters with letters and numbers')),
          const SizedBox(height: 18),
          FilledButton(
            onPressed: () async {
              try {
                await ctx.read<Session>().api.post('/auth/change-password', {'currentPassword': cur.text, 'newPassword': next.text});
                if (ctx.mounted) {
                  Navigator.pop(ctx);
                  context.toast('Password changed');
                }
              } on ApiException catch (e) {
                if (ctx.mounted) ctx.toast(e.message, error: true);
              }
            },
            child: const Text('Update password'),
          ),
        ]),
      ),
    );
  }
}
