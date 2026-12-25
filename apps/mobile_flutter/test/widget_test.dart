import 'dart:convert';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:iamin365_flutter/api.dart';
import 'package:iamin365_flutter/main.dart';

import 'fakes.dart';

void main() {
  Future<void> open(WidgetTester tester, Future<http.Response> Function(http.Request) server) async {
    FlutterSecureStorage.setMockInitialValues({});
    await tester.pumpWidget(App(api: AuthApi(client: MockClient(server))));
    await tester.pumpAndSettle();
  }

  Future<void> submit(WidgetTester tester, String email, String password) async {
    await tester.enterText(find.byKey(const Key('email')), email);
    await tester.enterText(find.byKey(const Key('password')), password);
    await tester.ensureVisible(find.byKey(const Key('signIn')));
    await tester.tap(find.byKey(const Key('signIn')));
    await tester.pumpAndSettle();
  }

  testWidgets('empty fields are refused without calling the server', (tester) async {
    await open(tester, (_) async => fail('no request expected'));
    await submit(tester, '', '');
    expect(find.text('Enter your work email and password.'), findsOneWidget);
  });

  testWidgets('shows the message the server sends', (tester) async {
    await open(tester, (_) async => http.Response('{"error":{"message":"Incorrect email or password."}}', 401));
    await submit(tester, 'a@b.test', 'wrong');
    expect(find.text('Incorrect email or password.'), findsOneWidget);
  });

  testWidgets('signs in and out', (tester) async {
    await open(
      tester,
      (r) async => r.url.path.endsWith('/logout')
          ? http.Response('', 204)
          : r.url.path.endsWith('/assignment')
          ? http.Response(jsonEncode(assignment), 200)
          : http.Response('{"accessToken":"a","refreshToken":"r","user":{"fullName":"Asha"}}', 200),
    );
    await submit(tester, 'a@b.test', 'right');
    expect(find.byTooltip('Sign out'), findsOneWidget);
    await tester.tap(find.byTooltip('Sign out'));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('email')), findsOneWidget);
  });

  testWidgets('asks for the code when the company requires one', (tester) async {
    await open(
      tester,
      (r) async => r.url.path.endsWith('/assignment')
          ? http.Response(jsonEncode(assignment), 200)
          : r.url.path.endsWith('/verify-otp')
          ? http.Response('{"accessToken":"a","refreshToken":"r","user":{"fullName":"Asha"}}', 200)
          : http.Response(
              '{"otpRequired":true,"challenge":{"challengeToken":"t","destination":"a***@b.test","codeLength":6}}',
              200,
            ),
    );
    await submit(tester, 'a@b.test', 'right');
    await tester.enterText(find.byKey(const Key('code')), '123456');
    await tester.ensureVisible(find.byKey(const Key('signIn')));
    await tester.tap(find.byKey(const Key('signIn')));
    await tester.pumpAndSettle();
    expect(find.byTooltip('Sign out'), findsOneWidget);
  });
}
