import 'dart:async';
import 'dart:math';

import 'api.dart';
import 'location.dart';

/// Sends location readings while a shift is open. Unsent readings are kept in memory only:
/// there is no offline queue on disk yet.
class Tracker {
  Tracker(this.api, this.location, {required this.onStatus, required this.onProblem});

  final AuthApi api;
  final LocationSource location;
  final void Function(Map<String, dynamic> status) onStatus;
  final void Function(String? problem) onProblem;

  String? _sessionId;
  StreamSubscription<Fix>? _watch;
  Timer? _heartbeat;
  Duration _interval = const Duration(seconds: 30);
  DateTime? _lastSent;
  bool _sending = false;
  final _queue = <Map<String, Object>>[];

  String? get sessionId => _sessionId;

  void start(Map<String, dynamic> status) {
    final id = (status['session'] as Map)['id'] as String;
    if (_sessionId == id) return;
    stop();
    _sessionId = id;
    _interval = Duration(seconds: (status['tracking'] as Map)['updateIntervalSec'] as int);
    _watch = location.watch().listen(_add, onError: (Object _) => onProblem('The phone stopped giving its location.'));
    // A phone that does not move may deliver nothing new: ask, so the server does not think tracking stopped.
    _heartbeat = Timer.periodic(_interval, (_) async {
      if (_due) {
        try {
          _add(await location.current());
        } catch (_) {
          onProblem('Could not read the phone’s location.');
        }
      }
    });
  }

  void stop() {
    _watch?.cancel();
    _heartbeat?.cancel();
    _watch = null;
    _heartbeat = null;
    _sessionId = null;
    _lastSent = null;
    _queue.clear();
  }

  bool get _due => _lastSent == null || DateTime.now().difference(_lastSent!) >= _interval;

  void _add(Fix fix) {
    // The server refuses readings without a usable accuracy.
    if (_sessionId == null || !_due || fix.accuracy <= 0 || fix.accuracy > 5000) return;
    _lastSent = DateTime.now();
    _queue.add({
      'clientEventId': _uuid(),
      'latitude': fix.latitude,
      'longitude': fix.longitude,
      'accuracyM': fix.accuracy,
      'clientTime': fix.time.toUtc().toIso8601String(),
      'isMocked': fix.isMocked,
    });
    if (_queue.length > 500) _queue.removeAt(0);
    _send();
  }

  Future<void> _send() async {
    final session = _sessionId;
    if (_sending || session == null || _queue.isEmpty) return;
    _sending = true;
    final batch = List.of(_queue);
    try {
      final res = await api.post('/tracking/locations', {
        'sessionId': session,
        'source': 'FOREGROUND',
        'readings': batch,
      });
      if (_sessionId != session) return;
      _queue.removeWhere(batch.contains);
      onProblem(null);
      onStatus(res['status'] as Map<String, dynamic>);
    } on ApiException catch (e) {
      if (_sessionId == session) onProblem('Location not sent yet. ${e.message}');
    } finally {
      _sending = false;
    }
  }

  static String _uuid() {
    final random = Random.secure();
    final b = List.generate(16, (_) => random.nextInt(256));
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    final h = b.map((v) => v.toRadixString(16).padLeft(2, '0')).join();
    return '${h.substring(0, 8)}-${h.substring(8, 12)}-${h.substring(12, 16)}-${h.substring(16, 20)}-${h.substring(20)}';
  }
}
