import 'dart:async';
import 'dart:convert';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:iamin365_flutter/api.dart';
import 'package:iamin365_flutter/location.dart';
import 'package:iamin365_flutter/main.dart';
import 'package:material_ui/material_ui.dart';

import 'fakes.dart';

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

  Future<void> open(WidgetTester tester, LocationSource location, {bool expired = false}) async {
    requests.clear();
    FlutterSecureStorage.setMockInitialValues({'accessToken': 'old', 'refreshToken': 'r1', 'userName': 'Asha'});
    final client = MockClient((r) async {
      final path = r.url.path.replaceFirst('/api/v1', '');
      requests.add(path);
      if (path == '/auth/refresh') {
        return expired
            ? http.Response('{"error":{"message":"Expired"}}', 401)
            : http.Response('{"accessToken":"new","refreshToken":"r2"}', 200);
      }
      if (r.headers['Authorization'] == 'Bearer old') return http.Response('{}', 401);
      if (path == '/me/assignment') return http.Response(jsonEncode(assignment), 200);
      if (path == '/tracking/locations') return http.Response(jsonEncode({'status': session}), 200);
      return http.Response(jsonEncode(session), 200);
    });
    await tester.pumpWidget(
      App(
        api: AuthApi(client: client),
        location: location,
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

  testWidgets('returns to sign-in when the session cannot be refreshed', (tester) async {
    await open(tester, FakeLocation(), expired: true);
    expect(find.byKey(const Key('email')), findsOneWidget);
  });
}
