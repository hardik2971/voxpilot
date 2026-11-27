import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'api.dart';

class VpUser {
  VpUser(this.j);
  final Map<String, dynamic> j;
  String get id => j['id'] as String;
  String get email => j['email'] as String? ?? '';
  String get name => (j['name'] as String?)?.trim().isNotEmpty == true ? j['name'] as String : email.split('@').first;
  bool get emailVerified => j['emailVerified'] == true;
  String? get platformRole => j['platformRole'] as String?;
  String get initials {
    final parts = name.trim().split(RegExp(r'\s+')).where((p) => p.isNotEmpty).toList();
    if (parts.isEmpty) return '?';
    return (parts.first[0] + (parts.length > 1 ? parts.last[0] : '')).toUpperCase();
  }
}

class VpTenant {
  VpTenant(this.j);
  final Map<String, dynamic> j;
  String get id => j['id'] as String;
  String get name => j['name'] as String? ?? 'Workspace';
  String get role => j['role'] as String? ?? 'member';
  String get roleName => j['roleName'] as String? ?? role;
  String get status => j['status'] as String? ?? 'active';
  Set<String> get permissions => ((j['permissions'] as List?) ?? const []).map((e) => '$e').toSet();
}

class Membership {
  Membership(this.j);
  final Map<String, dynamic> j;
  String get tenantId => (j['tenantId'] ?? j['id']) as String;
  String get name => j['name'] as String? ?? 'Workspace';
  String get role => j['role'] as String? ?? '';
}

enum AuthStage { booting, onboarding, signedOut, signedIn }

/// App-wide session state: who is signed in, which workspace, and what they may do.
class Session extends ChangeNotifier {
  Session(this.api) {
    api.onSessionExpired = () {
      if (stage == AuthStage.signedIn) {
        _clear();
        expiredMessage = 'Your session expired. Please sign in again.';
        notifyListeners();
      }
    };
    api.onSessionRefreshed = (s) {
      _apply(s);
      notifyListeners();
    };
  }

  final ApiClient api;
  AuthStage stage = AuthStage.booting;
  VpUser? user;
  VpTenant? tenant;
  List<Membership> memberships = const [];
  String? expiredMessage;

  static const _kOnboarded = 'vp_onboarded_v1';

  bool can(String permission) {
    final t = tenant;
    if (t == null) return false;
    if (t.role == 'owner') return true;
    return t.permissions.contains(permission);
  }

  void _apply(Map<String, dynamic> s) {
    if (s['user'] is Map) user = VpUser((s['user'] as Map).cast<String, dynamic>());
    tenant = s['tenant'] is Map ? VpTenant((s['tenant'] as Map).cast<String, dynamic>()) : null;
    memberships = ((s['memberships'] as List?) ?? const []).whereType<Map>().map((m) => Membership(m.cast<String, dynamic>())).toList();
  }

  void _clear() {
    user = null;
    tenant = null;
    memberships = const [];
    stage = AuthStage.signedOut;
    api.clearSession();
  }

  /// Called by the splash screen: restore a saved session if there is one.
  Future<void> boot() async {
    await api.loadStored();
    final prefs = await SharedPreferences.getInstance();
    final onboarded = prefs.getBool(_kOnboarded) ?? false;
    if (api.hasRefreshCookie) {
      try {
        final s = await api.refresh();
        if (s != null) {
          _apply(s);
          _next = AuthStage.signedIn;
          return;
        }
      } on ApiException {
        // offline or server down: fall through to sign-in; the saved cookie is kept for next launch
      }
    }
    _next = onboarded ? AuthStage.signedOut : AuthStage.onboarding;
  }

  AuthStage _next = AuthStage.signedOut;

  /// The splash animation has finished: move on to wherever boot() decided.
  void splashDone() {
    stage = _next;
    notifyListeners();
  }

  Future<void> finishOnboarding() async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool(_kOnboarded, true);
    stage = AuthStage.signedOut;
    notifyListeners();
  }

  Future<void> login(String email, String password) async {
    final s = await api.authCall('/auth/login', {'email': email.trim(), 'password': password});
    if (s['accessToken'] == null) {
      throw ApiException(400, 'unsupported', 'This sign-in step isn’t supported in the app yet. Please sign in on the website.');
    }
    _apply(s);
    if (user?.platformRole != null && tenant == null) {
      await api.clearSession();
      user = null;
      throw ApiException(403, 'platform_admin', 'The mobile app is for workspace users. Platform admins can use the web admin console.');
    }
    expiredMessage = null;
    stage = AuthStage.signedIn;
    notifyListeners();
  }

  Future<void> switchTenant(String tenantId) async {
    final s = await api.post('/auth/switch-tenant', {'tenantId': tenantId}) as Map<String, dynamic>;
    if (s['accessToken'] is String) api.accessToken = s['accessToken'] as String;
    _apply(s);
    notifyListeners();
  }

  Future<void> reloadMe() async {
    try {
      final s = await api.get('/auth/me');
      if (s is Map<String, dynamic>) {
        _apply({...s, if (s['user'] == null) 'user': user?.j});
        notifyListeners();
      }
    } catch (_) {}
  }

  Future<void> logout() async {
    try {
      await api.authCall('/auth/logout');
    } catch (_) {}
    _clear();
    notifyListeners();
  }
}
