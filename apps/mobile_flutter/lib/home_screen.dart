import 'dart:async';

import 'package:material_ui/material_ui.dart';

import 'api.dart';
import 'attendance.dart';
import 'camera.dart';
import 'face_enroll_screen.dart';
import 'location.dart';
import 'theme.dart';
import 'tracker.dart';

class HomeScreen extends StatefulWidget {
  const HomeScreen({
    super.key,
    required this.api,
    required this.location,
    required this.camera,
    required this.onSignOut,
  });

  final AuthApi api;
  final LocationSource location;
  final SelfieCamera camera;
  final Future<void> Function() onSignOut;

  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> with WidgetsBindingObserver {
  late final Tracker _tracker = Tracker(
    widget.api,
    widget.location,
    onStatus: _apply,
    onProblem: (p) {
      if (mounted && p != _problem) setState(() => _problem = p);
    },
  );
  Map<String, dynamic>? _assignment;
  Map<String, dynamic>? _status;
  String? _error;
  String? _problem;
  bool _busy = false;
  bool _needsSettings = false;
  AttendanceAttempt? _attempt;
  Timer? _poll;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _load();
    _poll = Timer.periodic(const Duration(seconds: 15), (_) => _refreshStatus());
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _poll?.cancel();
    _tracker.stop();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) _load();
  }

  Future<void> _load() async {
    try {
      final a = await widget.api.get('/me/assignment');
      if (!mounted) return;
      setState(() {
        _assignment = a;
        _error = null;
      });
      final open = a['openSession'] as Map<String, dynamic>?;
      if (open != null) {
        _apply(open);
        await _resume(open);
      } else {
        _tracker.stop();
        setState(() => _status = null);
      }
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    }
  }

  Future<void> _refreshStatus() async {
    if (_status == null || _busy) return;
    try {
      final res = await widget.api.get('/tracking/sessions/current');
      if (!mounted || _busy) return;
      final status = res['status'] as Map<String, dynamic>?;
      if (status == null) {
        await _load();
      } else {
        _apply(status);
      }
    } on ApiException {
      // Keep showing the last known status.
    }
  }

  void _apply(Map<String, dynamic> status) {
    if (!mounted) return;
    if ((status['tracking'] as Map)['shouldTrack'] != true) _tracker.stop();
    setState(() => _status = status);
  }

  /// The app was reopened during a shift: carry on sending if the phone still allows it.
  Future<void> _resume(Map<String, dynamic> status) async {
    if ((status['tracking'] as Map)['shouldTrack'] != true) return;
    final access = await widget.location.access();
    if (!mounted) return;
    if (access.granted && access.services) {
      _tracker.start(status);
    } else {
      setState(() {
        _problem = 'Location is off for iamin365, so your shift is not being tracked.';
        _needsSettings = true;
      });
    }
  }

  Future<void> _startShift(Map<String, dynamic> shift) async {
    setState(() {
      _busy = true;
      _error = null;
      _needsSettings = false;
    });
    try {
      final a = _assignment!;
      final face = a['faceEnrollment'] as Map?;
      if (face?['required'] == true && face?['enrolled'] != true) {
        final saved = await Navigator.of(context).push<bool>(
          MaterialPageRoute(
            builder: (_) => FaceEnrollScreen(api: widget.api, camera: widget.camera),
          ),
        );
        if (saved != true || !mounted) return;
        await _load();
        if (!mounted) return;
      }
      if (a['noticeAcknowledged'] != true && !await _acceptNotice()) return;
      if (!await _explainLocation()) return;

      final rules = a['locationRules'] as Map?;
      final access = await widget.location.access(ask: true);
      final missing = !access.services
          ? 'Turn on Location Services, then try again.'
          : !access.granted
          ? 'Allow location for iamin365 to start your shift.'
          : rules?['requirePrecise'] == true && !access.precise
          ? 'Turn on Precise Location for iamin365 to start your shift.'
          : rules?['requireBackground'] == true && !access.always
          ? 'Your company requires location access set to “Always” for iamin365.'
          : null;
      if (missing != null) {
        _needsSettings = true;
        throw ApiException(missing);
      }

      final deviceId = await widget.api.deviceId();
      var status = await widget.api.post('/tracking/sessions', {'shiftId': shift['id'], 'deviceId': deviceId});
      status = await widget.api.post('/tracking/sessions/${(status['session'] as Map)['id']}/permissions', {
        'foreground': 'granted',
        'background': access.always ? 'granted' : 'denied',
        'locationServicesEnabled': true,
        'precise': access.precise,
        'clientTime': DateTime.now().toUtc().toIso8601String(),
        'deviceId': deviceId,
      });
      if (!mounted) return;
      _apply(status);
      if ((status['tracking'] as Map)['shouldTrack'] == true) _tracker.start(status);
    } on ApiException catch (e) {
      // The shift may have started even if a later step failed.
      await _load();
      if (mounted) setState(() => _error = e.message);
    } catch (_) {
      if (mounted) setState(() => _error = 'Could not start your shift. Please try again.');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<bool> _acceptNotice() async {
    final notice = await widget.api.get('/me/privacy-notice');
    if (!mounted) return false;
    final ok = await _confirm('Location and photo notice', notice['text'] as String, 'I have read this');
    if (ok) await widget.api.post('/me/privacy-notice/ack', {'version': notice['version']});
    return ok;
  }

  Future<bool> _explainLocation() => _confirm(
    'Before you start your shift',
    'Location is collected only after you start a shift, and stops when you end it or the shift window closes.\n\n'
        'Your employer sees your status and the location history of this shift.\n\n'
        'Keep iamin365 open or in the background. Do not swipe it away, or updates stop.',
    'Continue',
  );

  Future<void> _markAttendance({bool retake = false}) async {
    final status = _status!;
    final sessionId = (status['session'] as Map)['id'] as String;
    var attempt = retake || _attempt?.sessionId != sessionId ? null : _attempt;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      if (attempt == null) {
        // The instruction changes from shift to shift, so an old photo cannot be passed off as today's.
        final challenge = (status['attendanceChallenge'] as Map?)?['en'] as String?;
        final photo = await widget.camera.take(
          context,
          title: 'Attendance photo',
          hint: challenge ?? 'Look straight at the camera',
        );
        if (photo == null) return;
        attempt = _attempt = AttendanceAttempt(sessionId, photo, 'att-${Tracker.uuid()}');
      }
      await attempt.submit(
        widget.api,
        widget.location,
        maxAccuracyM: (status['tracking'] as Map)['maxAccuracyM'] as num,
        eventId: Tracker.uuid(),
      );
      _attempt = null;
      await _load();
    } on ApiException catch (e) {
      if (const ['PHOTO_INVALID', 'PHOTO_TOO_LARGE', 'DUPLICATE_SUBMISSION'].contains(e.code)) _attempt = null;
      await _load();
      if (mounted) setState(() => _error = e.message);
    } catch (_) {
      if (mounted) setState(() => _error = 'Attendance was not sent. Please try again.');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _endShift() async {
    if (!await _confirm('End your shift?', 'Take an end-of-shift photo. Location tracking then stops.', 'Continue')) {
      return;
    }
    if (!mounted) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final id = (_status!['session'] as Map)['id'];
      String? photoId;
      final photo = await widget.camera.take(context, title: 'End-of-shift photo', hint: 'Look straight at the camera');
      if (photo != null) {
        try {
          final slot = await widget.api.post('/tracking/sessions/$id/end-photo', {
            'contentType': 'image/jpeg',
            'sizeBytes': photo.length,
          });
          await widget.api.uploadPhoto(slot['upload'] as Map<String, dynamic>, photo);
          photoId = slot['photoId'] as String;
        } on ApiException catch (e) {
          if (!await _confirm('Photo not sent', '${e.message} End your shift without it?', 'End without photo')) return;
        }
      } else if (!await _confirm(
        'End without a photo?',
        'Your employer may see that it is missing.',
        'End without photo',
      )) {
        return;
      }
      await widget.api.post('/tracking/sessions/$id/end', {'photoId': ?photoId});
      _tracker.stop();
      _attempt = null;
      if (mounted) {
        setState(() {
          _status = null;
          _problem = null;
        });
      }
      await _load();
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _signOut() async {
    if (_status != null &&
        !await _confirm('Sign out?', 'Your shift stays open, but this phone stops sending its location.', 'Sign out')) {
      return;
    }
    _tracker.stop();
    await widget.onSignOut();
  }

  Future<bool> _confirm(String title, String message, String action) async {
    if (!mounted) return false;
    final ok = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(title),
        content: SingleChildScrollView(child: Text(message)),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Not now')),
          TextButton(key: const Key('confirm'), onPressed: () => Navigator.pop(context, true), child: Text(action)),
        ],
      ),
    );
    return ok ?? false;
  }

  String _greeting() {
    final h = DateTime.now().hour;
    return h < 5
        ? 'Working late'
        : h < 12
        ? 'Good morning'
        : h < 17
        ? 'Good afternoon'
        : 'Good evening';
  }

  String _time(Object? iso) => TimeOfDay.fromDateTime(DateTime.parse(iso as String).toLocal()).format(context);

  @override
  Widget build(BuildContext context) {
    final a = _assignment;
    final employee = a?['employee'] as Map?;
    return Scaffold(
      body: RefreshIndicator(
        onRefresh: _load,
        child: ListView(
          padding: EdgeInsets.zero,
          physics: const AlwaysScrollableScrollPhysics(),
          children: [
            Container(
              color: Brand.navy,
              padding: EdgeInsets.fromLTRB(20, MediaQuery.paddingOf(context).top + 16, 12, 24),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          _greeting(),
                          style: const TextStyle(color: Brand.onNavyMuted, fontSize: 15, fontWeight: FontWeight.w500),
                        ),
                        Text(
                          (employee?['fullName'] as String?)?.split(' ').first ?? '',
                          style: const TextStyle(color: Colors.white, fontSize: 30, fontWeight: FontWeight.w800),
                        ),
                        if (employee?['designation'] != null)
                          Text(
                            employee!['designation'] as String,
                            style: const TextStyle(color: Brand.onNavyMuted, fontSize: 13),
                          ),
                      ],
                    ),
                  ),
                  IconButton(
                    tooltip: 'Sign out',
                    onPressed: _busy ? null : _signOut,
                    icon: const Icon(Icons.logout, color: Colors.white),
                  ),
                ],
              ),
            ),
            Padding(
              padding: const EdgeInsets.all(20),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  if (_error != null) _banner(_error!),
                  if (_problem != null) _banner(_problem!),
                  if (_needsSettings)
                    TextButton(onPressed: widget.location.openSettings, child: const Text('Open Settings')),
                  if (a == null && _error == null) const Center(child: CircularProgressIndicator()),
                  if (a == null && _error != null) TextButton(onPressed: _load, child: const Text('Try again')),
                  if (a != null) ...(_status != null ? _live(_status!) : _idle(a)),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  List<Widget> _idle(Map<String, dynamic> a) {
    final shifts = (a['shifts'] as List).cast<Map<String, dynamic>>().where((s) => s['isActive'] == true).toList();
    final startable = shifts
        .where((s) => s['current'] != null && (s['current'] as Map)['completed'] != true)
        .firstOrNull;
    final completed = shifts.any((s) => (s['current'] as Map?)?['completed'] == true);
    final next = shifts.map((s) => s['next'] as Map?).nonNulls.toList()
      ..sort((x, y) => (x['windowOpensAt'] as String).compareTo(y['windowOpensAt'] as String));
    final workplace = (startable?['workplace'] ?? a['workplace']) as Map?;

    return [
      if (startable != null) ...[
        _card(
          startable['name'] as String,
          '${_time((startable['current'] as Map)['startsAt'])} – ${_time((startable['current'] as Map)['endsAt'])}',
        ),
        const SizedBox(height: 16),
        FilledButton(
          key: const Key('startShift'),
          onPressed: _busy ? null : () => _startShift(startable),
          child: Text(_busy ? 'Starting…' : 'Start shift'),
        ),
      ] else
        _card(
          completed ? 'Shift completed' : 'No shift to start now',
          next.isEmpty
              ? 'No upcoming shift.'
              : 'Next shift opens ${MaterialLocalizations.of(context).formatMediumDate(DateTime.parse(next.first['windowOpensAt'] as String).toLocal())}, ${_time(next.first['windowOpensAt'])}.',
        ),
      if (workplace != null) ...[const SizedBox(height: 16), _card('Where you work', workplace['name'] as String)],
    ];
  }

  List<Widget> _live(Map<String, dynamic> status) {
    final session = status['session'] as Map;
    final guidance = status['guidance'] as Map;
    final distance = session['lastDistanceM'] as num?;
    return [
      _card('${session['shiftName']} · ${session['stateLabel']}', 'Started ${_time(session['startedAt'])}'),
      const SizedBox(height: 16),
      _card(guidance['title'] as String, guidance['message'] as String),
      const SizedBox(height: 16),
      _card(
        (status['workplace'] as Map)['name'] as String,
        distance == null ? 'Waiting for your location…' : '${distance.round()} m from the workplace centre',
      ),
      if (status['attendance'] case final Map attendance) ...[
        const SizedBox(height: 16),
        _card('Attendance recorded', 'At ${_time(attendance['recordedAt'])}'),
      ] else if (status['attendanceAvailable'] == true) ...[
        const SizedBox(height: 16),
        FilledButton(
          key: const Key('attendance'),
          onPressed: _busy ? null : _markAttendance,
          child: Text(
            _busy
                ? 'Please wait…'
                : _attempt == null
                ? 'Mark attendance'
                : 'Send attendance again',
          ),
        ),
        if (_attempt != null)
          TextButton(onPressed: _busy ? null : () => _markAttendance(retake: true), child: const Text('Retake photo')),
      ],
      const SizedBox(height: 16),
      FilledButton(
        key: const Key('endShift'),
        onPressed: _busy ? null : _endShift,
        child: Text(_busy ? 'Please wait…' : 'End shift'),
      ),
    ];
  }

  Widget _card(String title, String body) => Container(
    padding: const EdgeInsets.all(16),
    decoration: BoxDecoration(
      color: Colors.white,
      borderRadius: BorderRadius.circular(14),
      border: Border.all(color: Brand.border),
    ),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          title,
          style: const TextStyle(color: Brand.text, fontSize: 17, fontWeight: FontWeight.w700),
        ),
        const SizedBox(height: 4),
        Text(body, style: const TextStyle(color: Brand.textMuted, fontSize: 15, height: 1.45)),
      ],
    ),
  );

  Widget _banner(String message) => Semantics(
    liveRegion: true,
    child: Container(
      margin: const EdgeInsets.only(bottom: 12),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(color: Brand.dangerSoft, borderRadius: BorderRadius.circular(10)),
      child: Text(message, style: const TextStyle(color: Brand.danger, fontSize: 13)),
    ),
  );
}
