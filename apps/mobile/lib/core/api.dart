import 'dart:async';
import 'dart:convert';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:http/http.dart' as http;

/// Default server: the hosted web app (Firebase Hosting proxies /api to the VoxPilot server).
/// Override at build time: flutter run --dart-define=API_BASE_URL=http://10.0.2.2:4000
const kDefaultBaseUrl = String.fromEnvironment('API_BASE_URL', defaultValue: 'https://voxpilot-infidec.web.app');

class ApiException implements Exception {
  ApiException(this.status, this.code, this.message, [this.details]);
  final int status;
  final String code;
  final String message;
  final Object? details;
  bool get isNetwork => status == 0;
  @override
  String toString() => message;
}

/// One page of a paginated list endpoint: { items, total, page, pageSize, pageCount }.
class Paged<T> {
  Paged(this.items, this.total, this.page, this.pageCount);
  final List<T> items;
  final int total;
  final int page;
  final int pageCount;
  bool get hasMore => page < pageCount;

  static Paged<T> from<T>(Map<String, dynamic> j, T Function(Map<String, dynamic>) map) {
    final items = (j['items'] as List? ?? const []).cast<Map<String, dynamic>>().map(map).toList();
    final total = (j['total'] as num?)?.toInt() ?? items.length;
    final page = (j['page'] as num?)?.toInt() ?? 1;
    final pageCount = (j['pageCount'] as num?)?.toInt() ?? 1;
    return Paged(items, total, page, pageCount);
  }
}

/// HTTP client for the VoxPilot REST API (/api/v1).
///
/// Access tokens are short-lived JWTs sent as `Authorization: Bearer`. The refresh token is the
/// HttpOnly cookie the server sets on login (`vp_rt`, or `__session` behind Firebase Hosting);
/// the app keeps it in the platform keystore and replays it on /auth/refresh, with the
/// `x-requested-with: voxpilot` header the server requires for cookie-authenticated calls.
class ApiClient {
  ApiClient({String? baseUrl}) : baseUrl = baseUrl ?? kDefaultBaseUrl;

  String baseUrl;
  String? accessToken;
  String? _refreshCookie; // "name=value"
  Future<Map<String, dynamic>?>? _refreshing;
  void Function()? onSessionExpired;
  void Function(Map<String, dynamic> session)? onSessionRefreshed;

  final _http = http.Client();
  static const _storage = FlutterSecureStorage();
  static const _kCookie = 'vp_refresh_cookie';
  static const _kBase = 'vp_base_url';
  static const _timeout = Duration(seconds: 30);

  Uri uri(String path, [Map<String, dynamic>? query]) {
    final q = <String, String>{};
    query?.forEach((k, v) {
      if (v == null) return;
      if (v is String && v.isEmpty) return;
      q[k] = v is List ? v.join(',') : '$v';
    });
    final root = baseUrl.endsWith('/') ? baseUrl.substring(0, baseUrl.length - 1) : baseUrl;
    return Uri.parse('$root/api/v1$path').replace(queryParameters: q.isEmpty ? null : q);
  }

  Future<void> loadStored() async {
    _refreshCookie = await _storage.read(key: _kCookie);
    final b = await _storage.read(key: _kBase);
    if (b != null && b.isNotEmpty) baseUrl = b;
  }

  Future<void> setBaseUrl(String url) async {
    baseUrl = url.trim();
    await _storage.write(key: _kBase, value: baseUrl);
  }

  bool get hasRefreshCookie => _refreshCookie != null;

  Future<void> clearSession() async {
    accessToken = null;
    _refreshCookie = null;
    await _storage.delete(key: _kCookie);
  }

  Map<String, String> _headers({bool json = false, bool withCookie = false}) => {
        'accept': 'application/json',
        'x-requested-with': 'voxpilot',
        'x-client': 'voxpilot-mobile',
        if (json) 'content-type': 'application/json',
        if (accessToken != null) 'authorization': 'Bearer $accessToken',
        if (withCookie && _refreshCookie != null) 'cookie': _refreshCookie!,
      };

  Future<void> _captureCookie(http.Response r) async {
    final raw = r.headers['set-cookie'];
    if (raw == null) return;
    final m = RegExp(r'(__session|vp_rt)=([^;,\s]*)').firstMatch(raw);
    if (m == null) return;
    if (m.group(2)!.isEmpty) {
      _refreshCookie = null;
      await _storage.delete(key: _kCookie);
    } else {
      _refreshCookie = '${m.group(1)}=${m.group(2)}';
      await _storage.write(key: _kCookie, value: _refreshCookie);
    }
  }

  Future<dynamic> get(String path, [Map<String, dynamic>? query]) => _send('GET', path, query: query);
  Future<dynamic> post(String path, [Object? body]) => _send('POST', path, body: body);
  Future<dynamic> patch(String path, [Object? body]) => _send('PATCH', path, body: body);
  Future<dynamic> put(String path, [Object? body]) => _send('PUT', path, body: body);
  Future<dynamic> delete(String path) => _send('DELETE', path);

  /// Multipart upload of one file (field `file`) plus optional text fields. Retries once after a token refresh.
  Future<dynamic> upload(String path, {required List<int> bytes, required String filename, Map<String, String> fields = const {}, bool retried = false}) async {
    http.Response r;
    try {
      final req = http.MultipartRequest('POST', uri(path))
        ..headers.addAll(_headers())
        ..fields.addAll(fields)
        ..files.add(http.MultipartFile.fromBytes('file', bytes, filename: filename));
      r = await http.Response.fromStream(await _http.send(req).timeout(const Duration(seconds: 120)));
    } on TimeoutException {
      throw ApiException(0, 'timeout', 'The upload took too long. Check your connection and try again.');
    } catch (e) {
      if (e is ApiException) rethrow;
      throw ApiException(0, 'network', 'Can’t reach VoxPilot. Check your internet connection.');
    }
    if (r.statusCode == 401 && !retried && _refreshCookie != null) {
      final s = await refresh();
      if (s != null) return upload(path, bytes: bytes, filename: filename, fields: fields, retried: true);
      onSessionExpired?.call();
    }
    return _decode(r);
  }

  /// POST that returns raw bytes (e.g. synthesized audio). Returns null for 204 No Content.
  Future<({List<int> bytes, String mimeType})?> postBytes(String path, Object body, {bool retried = false}) async {
    final r = await _raw('POST', uri(path), body: body);
    if (r.statusCode == 401 && !retried && _refreshCookie != null) {
      final s = await refresh();
      if (s != null) return postBytes(path, body, retried: true);
      onSessionExpired?.call();
    }
    if (r.statusCode == 204) return null;
    if (r.statusCode >= 200 && r.statusCode < 300) return (bytes: r.bodyBytes, mimeType: r.headers['content-type'] ?? 'audio/mpeg');
    _decode(r); // throws the server's error
    return null;
  }

  /// Auth endpoints that set or use the refresh cookie.
  Future<Map<String, dynamic>> authCall(String path, [Object? body]) async {
    final r = await _raw('POST', uri(path), body: body ?? const {}, withCookie: true);
    await _captureCookie(r);
    final data = _decode(r);
    accessToken = data is Map<String, dynamic> ? data['accessToken'] as String? ?? accessToken : accessToken;
    return (data as Map).cast<String, dynamic>();
  }

  Future<Map<String, dynamic>?> refresh() {
    if (_refreshCookie == null) return Future.value(null);
    return _refreshing ??= () async {
      try {
        final s = await authCall('/auth/refresh');
        onSessionRefreshed?.call(s);
        return s;
      } on ApiException catch (e) {
        if (e.status == 401 || e.status == 403) {
          await clearSession();
          return null;
        }
        rethrow;
      } finally {
        _refreshing = null;
      }
    }();
  }

  Future<dynamic> _send(String method, String path, {Map<String, dynamic>? query, Object? body, bool retried = false}) async {
    final r = await _raw(method, uri(path, query), body: body);
    if (r.statusCode == 401 && !retried && _refreshCookie != null) {
      final s = await refresh();
      if (s != null) return _send(method, path, query: query, body: body, retried: true);
      onSessionExpired?.call();
    }
    return _decode(r);
  }

  Future<http.Response> _raw(String method, Uri u, {Object? body, bool withCookie = false}) async {
    try {
      final req = http.Request(method, u)..headers.addAll(_headers(json: body != null, withCookie: withCookie));
      if (body != null) req.body = jsonEncode(body);
      final streamed = await _http.send(req).timeout(_timeout);
      return await http.Response.fromStream(streamed);
    } on TimeoutException {
      throw ApiException(0, 'timeout', 'The server took too long to respond. Check your connection and try again.');
    } catch (e) {
      if (e is ApiException) rethrow;
      throw ApiException(0, 'network', 'Can’t reach VoxPilot. Check your internet connection.');
    }
  }

  dynamic _decode(http.Response r) {
    dynamic data;
    if (r.body.isNotEmpty) {
      try {
        data = jsonDecode(utf8.decode(r.bodyBytes));
      } catch (_) {
        data = null;
      }
    }
    if (r.statusCode >= 200 && r.statusCode < 300) return data;
    final err = data is Map ? data['error'] : null;
    if (err is Map) {
      throw ApiException(r.statusCode, '${err['code'] ?? 'error'}', '${err['message'] ?? 'Something went wrong'}', err['details']);
    }
    if (r.statusCode == 502 || r.statusCode == 503) {
      throw ApiException(r.statusCode, 'unavailable', 'VoxPilot is temporarily unavailable. Please try again shortly.');
    }
    throw ApiException(r.statusCode, 'http_${r.statusCode}', 'Request failed (${r.statusCode}).');
  }
}
