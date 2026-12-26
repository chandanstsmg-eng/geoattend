import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:iamin365_flutter/api.dart';
import 'package:iamin365_flutter/camera.dart';
import 'package:image/image.dart' as img;
import 'package:iamin365_flutter/location.dart';
import 'package:iamin365_flutter/main.dart';
import 'package:material_ui/material_ui.dart';

import 'fakes.dart';

class FakeCamera extends SelfieCamera {
  final hints = <String>[];

  @override
  Future<Uint8List?> take(BuildContext context, {required String title, required String hint}) async {
    hints.add(hint);
    return Uint8List.fromList([1, 2, 3]);
  }
}

class FakeLocation extends LocationSource {
  FakeLocation({this.granted = true});
  final bool granted;
  final fixes = StreamController<Fix>.broadcast();

  @override
  Future<LocationAccess> access({bool ask = false}) async =>
      LocationAccess(services: true, granted: granted, always: false, precise: granted);
  @override
  Stream<Fix> watch() => fixes.stream;
  @override
  Future<Fix> current() async => Fix(1, 1, 5, DateTime.now());
}

const session = {
  'session': {
    'id': 'x',
    'shiftName': 'Day shift',
    'stateLabel': 'On shift',
    'startedAt': '2026-01-01T03:00:00Z',
    'lastDistanceM': null,
  },
  'guidance': {'title': 'Go to your workplace', 'message': 'Attendance unlocks inside the area.'},
  'workplace': {'name': 'Demo Workplace'},
  'tracking': {'shouldTrack': true, 'updateIntervalSec': 30},
  'attendanceAvailable': false,
};

void main() {
  final requests = <String>[];
  final bodies = <String, Map<String, dynamic>>{};
  var camera = FakeCamera();
  // What the fake server answers; a test changes these before opening the app.
  var assignmentNow = <String, Object?>{...assignment};
  var sessionNow = <String, Object?>{...session};
  var refuseAttendance = 0;

  setUp(() {
    bodies.clear();
    camera = FakeCamera();
    assignmentNow = {...assignment};
    sessionNow = {...session};
    refuseAttendance = 0;
  });

  Future<void> open(WidgetTester tester, LocationSource location, {bool expired = false}) async {
    requests.clear();
    FlutterSecureStorage.setMockInitialValues({'accessToken': 'old', 'refreshToken': 'r1', 'userName': 'Asha'});
    final client = MockClient((r) async {
      final path = r.url.path.replaceFirst('/api/v1', '');
      requests.add(path);
      if (r.method == 'POST' && r.body.isNotEmpty) bodies[path] = jsonDecode(r.body) as Map<String, dynamic>;
      if (path == '/auth/refresh') {
        return expired
            ? http.Response('{"error":{"message":"Expired"}}', 401)
            : http.Response('{"accessToken":"new","refreshToken":"r2"}', 200);
      }
      if (r.headers['Authorization'] == 'Bearer old') return http.Response('{}', 401);
      if (path == '/me/assignment') return http.Response(jsonEncode(assignmentNow), 200);
      if (path == '/tracking/locations') return http.Response(jsonEncode({'status': sessionNow}), 200);
      if (path.endsWith('/photos') || path.endsWith('/intents') || path.endsWith('/end-photo')) {
        return http.Response('{"photoId":"p1","upload":{"url":"/upload","headers":{}}}', 201);
      }
      if (path == '/faces/me/enroll') return http.Response('{"enrolled":true}', 200);
      if (path == '/attendance' && refuseAttendance-- > 0) {
        return http.Response('{"error":{"message":"GPS accuracy too low."}}', 422);
      }
      return http.Response(jsonEncode(sessionNow), 200);
    });
    await tester.pumpWidget(
      App(
        api: AuthApi(client: client),
        location: location,
        camera: camera,
      ),
    );
    await tester.pumpAndSettle();
  }

  Future<void> tapAndSettle(WidgetTester tester, String key) async {
    await tester.tap(find.byKey(Key(key)));
    await tester.pumpAndSettle();
  }

  testWidgets('refreshes an expired token, starts a shift and sends locations', (tester) async {
    final location = FakeLocation();
    await open(tester, location);
    expect(requests, contains('/auth/refresh'));
    await tapAndSettle(tester, 'startShift');
    await tapAndSettle(tester, 'confirm');
    expect(find.text('End shift'), findsOneWidget);
    location.fixes.add(Fix(12, 77, 8, DateTime.now()));
    await tester.pumpAndSettle();
    expect(
      requests,
      containsAllInOrder(['/tracking/sessions', '/tracking/sessions/x/permissions', '/tracking/locations']),
    );
    await tester.pumpWidget(const SizedBox()); // stop the timers
  });

  testWidgets('does not start a shift without location permission', (tester) async {
    await open(tester, FakeLocation(granted: false));
    await tapAndSettle(tester, 'startShift');
    await tapAndSettle(tester, 'confirm');
    expect(find.text('Allow location for iamin365 to start your shift.'), findsOneWidget);
    expect(requests, isNot(contains('/tracking/sessions')));
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('sets up the face before the first shift', (tester) async {
    assignmentNow['faceEnrollment'] = {'required': true, 'enrolled': false};
    await open(tester, FakeLocation());
    await tapAndSettle(tester, 'startShift');
    for (var i = 0; i < 5; i++) {
      await tester.ensureVisible(find.byKey(const Key('faceNext')));
      await tapAndSettle(tester, 'faceNext');
    }
    assignmentNow['faceEnrollment'] = {'required': true, 'enrolled': true};
    await tester.ensureVisible(find.byKey(const Key('faceNext')));
    await tapAndSettle(tester, 'faceNext');
    expect(requests.where((p) => p == '/faces/me/photos'), hasLength(5));
    expect((bodies['/faces/me/enroll']!['photos'] as List), hasLength(5));
    expect(find.text('Before you start your shift'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('marks attendance, and a retry reuses the photo and key', (tester) async {
    sessionNow = {
      ...session,
      'tracking': {'shouldTrack': true, 'updateIntervalSec': 30, 'maxAccuracyM': 50},
      'attendanceAvailable': true,
      'attendanceChallenge': {'en': 'Show two fingers'},
    };
    assignmentNow['openSession'] = sessionNow;
    refuseAttendance = 1;
    await open(tester, FakeLocation());
    await tester.ensureVisible(find.byKey(const Key('attendance')));
    await tapAndSettle(tester, 'attendance');
    expect(camera.hints, ['Show two fingers']);
    expect(find.text('GPS accuracy too low.'), findsOneWidget);
    final key = bodies['/attendance']!['idempotencyKey'];
    await tester.ensureVisible(find.text('Send attendance again'));
    await tapAndSettle(tester, 'attendance');
    expect(camera.hints, hasLength(1));
    expect(bodies['/attendance']!['idempotencyKey'], key);
    expect(requests.where((p) => p == '/attendance/intents'), hasLength(1));
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('ends the shift with a photo', (tester) async {
    assignmentNow['openSession'] = session;
    await open(tester, FakeLocation());
    await tester.ensureVisible(find.byKey(const Key('endShift')));
    await tapAndSettle(tester, 'endShift');
    await tapAndSettle(tester, 'confirm');
    expect(bodies['/tracking/sessions/x/end'], {'photoId': 'p1'});
    await tester.pumpWidget(const SizedBox());
  });

  test('uploads are upright, small JPEGs without camera details', () {
    final sideways = img.Image(width: 2000, height: 1000)..exif.imageIfd.orientation = 6;
    final out = img.decodeJpg(prepareJpeg(img.encodeJpg(sideways)))!;
    expect((out.width, out.height), (640, 1280));
    expect(out.exif.imageIfd.hasOrientation, isFalse);
  });

  testWidgets('returns to sign-in when the session cannot be refreshed', (tester) async {
    await open(tester, FakeLocation(), expired: true);
    expect(find.byKey(const Key('email')), findsOneWidget);
  });
}
