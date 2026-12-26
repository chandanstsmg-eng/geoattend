import 'dart:convert';
import 'dart:io';
import 'dart:math';
import 'dart:typed_data';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:http/http.dart' as http;

/// Set with --dart-define=API_URL=... The default only reaches a Mac's API from the iOS simulator.
const apiUrl = String.fromEnvironment('API_URL', defaultValue: 'http://localhost:4400');

class ApiException implements Exception {
  ApiException(this.message, {this.status = 0, this.code, this.details});
  final String message;
  final int status;
  final String? code;
  final Object? details;
}

class Challenge {
  Challenge(this.token, this.destination, this.length);
  final String token;
  final String destination;
  final int length;
}

/// Sign-in, the stored session and signed-in requests.
class AuthApi {
  AuthApi({http.Client? client, FlutterSecureStorage? storage})
    : _http = client ?? http.Client(),
      _storage = storage ?? const FlutterSecureStorage();

  final http.Client _http;
  final FlutterSecureStorage _storage;

  /// Called when the session can no longer be refreshed.
  void Function()? onSessionLost;
  Future<void>? _refreshing;

  Future<String?> savedName() => _storage.read(key: 'userName');

  Future<String> deviceId() => _deviceId();

  static bool get isSimulator => Platform.environment.containsKey('SIMULATOR_UDID');

  Future<Map<String, dynamic>> get(String path) => _authorised('GET', path);

  Future<Map<String, dynamic>> post(String path, [Map<String, Object?>? body]) => _authorised('POST', path, body);

  /// Sends a photo to the private upload slot the server reserved for it.
  Future<void> uploadPhoto(Map<String, dynamic> ticket, Uint8List bytes) async {
    final http.Response res;
    try {
      final request = http.Request('PUT', Uri.parse(apiUrl).resolve(ticket['url'] as String))
        ..headers.addAll((ticket['headers'] as Map).cast<String, String>())
        ..bodyBytes = bytes;
      res = await http.Response.fromStream(await _http.send(request).timeout(const Duration(seconds: 60)));
    } catch (_) {
      throw ApiException('The photo upload did not complete. Check your connection.');
    }
    // 409 ALREADY_UPLOADED: an earlier try stored it and only the answer was lost.
    if (res.statusCode == 409 && res.body.contains('ALREADY_UPLOADED')) return;
    if (res.statusCode < 200 || res.statusCode >= 300) {
      throw ApiException('The photo upload failed (${res.statusCode}).', status: res.statusCode);
    }
  }

  Future<Map<String, dynamic>> _authorised(String method, String path, [Map<String, Object?>? body]) async {
    final token = await _storage.read(key: 'accessToken');
    try {
      return await _send(method, path, body, token);
    } on ApiException catch (e) {
      if (e.status != 401) rethrow;
    }
    // Another call may have refreshed while this one was in flight.
    if (await _storage.read(key: 'accessToken') == token) await _refresh();
    return _send(method, path, body, await _storage.read(key: 'accessToken'));
  }

  /// Refresh tokens rotate and re-using an old one revokes them all, so concurrent callers share one refresh.
  Future<void> _refresh() => _refreshing ??= _doRefresh().whenComplete(() => _refreshing = null);

  Future<void> _doRefresh() async {
    final token = await _storage.read(key: 'refreshToken');
    // Saved before sending: a retry after a lost answer repeats the id, and the server answers it again.
    var request = (await _storage.read(key: 'refreshRequest'))?.split(' ');
    if (request == null || request.first != token) {
      request = [token ?? '', _randomHex()];
      await _storage.write(key: 'refreshRequest', value: request.join(' '));
    }
    try {
      if (token == null) throw ApiException('Please sign in again.', status: 401);
      final data = await _post('/auth/refresh', {'refreshToken': token, 'requestId': request.last});
      await _storage.write(key: 'accessToken', value: data['accessToken'] as String);
      await _storage.write(key: 'refreshToken', value: data['refreshToken'] as String);
      await _storage.delete(key: 'refreshRequest');
    } on ApiException catch (e) {
      if (e.status == 400 || e.status == 401 || e.status == 403) {
        await _clear();
        onSessionLost?.call();
      }
      rethrow;
    }
  }

  Future<void> _clear() async {
    for (final key in ['accessToken', 'refreshToken', 'refreshRequest', 'userName']) {
      await _storage.delete(key: key);
    }
  }

  /// Returns a [Challenge] when the company also asks for a code, otherwise null (signed in).
  Future<Challenge?> signIn(String email, String password) async {
    final data = await _post('/auth/login', {
      'email': email.trim(),
      'password': password,
      'client': 'mobile',
      'deviceId': await _deviceId(),
      // The server allows one approved phone per employee and needs to know what is asking.
      'platform': isSimulator ? 'simulator' : Platform.operatingSystem,
    });
    if (data['otpRequired'] == true) {
      final c = data['challenge'] as Map<String, dynamic>;
      return Challenge(c['challengeToken'] as String, c['destination'] as String, c['codeLength'] as int? ?? 6);
    }
    await _save(data);
    return null;
  }

  Future<void> verifyCode(Challenge challenge, String code) async =>
      _save(await _post('/auth/login/verify-otp', {'challengeToken': challenge.token, 'code': code.trim()}));

  Future<void> signOut() async {
    final refreshToken = await _storage.read(key: 'refreshToken');
    if (refreshToken != null) {
      try {
        await _post('/auth/logout', {'refreshToken': refreshToken});
      } on ApiException {
        // Signed out on this phone even if the server cannot be told.
      }
    }
    await _clear();
  }

  Future<void> _save(Map<String, dynamic> data) async {
    await _storage.write(key: 'accessToken', value: data['accessToken'] as String);
    await _storage.write(key: 'refreshToken', value: data['refreshToken'] as String);
    await _storage.write(key: 'userName', value: (data['user'] as Map<String, dynamic>)['fullName'] as String);
  }

  Future<String> _deviceId() async {
    var id = await _storage.read(key: 'deviceId');
    if (id == null) {
      id = _randomHex();
      await _storage.write(key: 'deviceId', value: id);
    }
    return id;
  }

  String _randomHex() {
    final random = Random.secure();
    return List.generate(16, (_) => random.nextInt(256).toRadixString(16).padLeft(2, '0')).join();
  }

  Future<Map<String, dynamic>> _post(String path, Map<String, Object?> body) => _send('POST', path, body, null);

  Future<Map<String, dynamic>> _send(String method, String path, Map<String, Object?>? body, String? token) async {
    final http.Response res;
    try {
      final request = http.Request(method, Uri.parse('$apiUrl/api/v1$path'))..headers['Accept'] = 'application/json';
      if (token != null) request.headers['Authorization'] = 'Bearer $token';
      if (body != null) {
        request.headers['Content-Type'] = 'application/json';
        request.body = jsonEncode(body);
      }
      res = await http.Response.fromStream(await _http.send(request).timeout(const Duration(seconds: 20)));
    } catch (_) {
      throw ApiException('Cannot reach the iamin365 server. Check your connection.\n(Server: $apiUrl)');
    }
    Object? data;
    try {
      data = res.body.isEmpty ? <String, dynamic>{} : jsonDecode(res.body);
    } on FormatException {
      data = null;
    }
    if (res.statusCode >= 200 && res.statusCode < 300 && data is Map<String, dynamic>) return data;
    final error = data is Map ? data['error'] : null;
    throw ApiException(
      error is Map && error['message'] is String
          ? error['message'] as String
          : 'Request failed (${res.statusCode}). Please try again.',
      status: res.statusCode,
      code: error is Map ? error['code'] as String? : null,
    );
  }
}
