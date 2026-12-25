// Needs the API running, and on the iOS simulator location granted and set inside the demo workplace:
//   xcrun simctl privacy booted grant location com.dhishaai.iamin365Flutter
//   xcrun simctl location booted set <latitude>,<longitude>
//   flutter test integration_test --dart-define=DEMO_PASSWORD=<DEMO_PASSWORD from .env>
// It starts and ends a shift, which completes that employee's shift for the day.
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:iamin365_flutter/api.dart';
import 'package:iamin365_flutter/main.dart';

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('a demo employee signs in, starts and ends a shift', (tester) async {
    const password = String.fromEnvironment('DEMO_PASSWORD');
    const email = String.fromEnvironment('DEMO_EMAIL', defaultValue: 'demo.asha@example.test');
    final api = AuthApi();
    await api.signOut();
    await tester.pumpWidget(App(api: api));
    await tester.pumpAndSettle();

    Future<void> waitFor(Finder finder) async {
      for (var i = 0; i < 150 && finder.evaluate().isEmpty; i++) {
        await tester.pump(const Duration(milliseconds: 200));
      }
      expect(finder, findsWidgets);
    }

    Future<void> tap(Finder finder) async {
      await waitFor(finder);
      await tester.ensureVisible(finder);
      await tester.pump(const Duration(milliseconds: 500));
      await tester.tap(finder);
      await tester.pump(const Duration(milliseconds: 500));
    }

    await tester.enterText(find.byKey(const Key('email')), email);
    await tester.enterText(find.byKey(const Key('password')), password);
    await tester.testTextInput.receiveAction(TextInputAction.go);

    await tap(find.byKey(const Key('startShift')));
    // The privacy notice appears only the first time; the location explanation always does.
    await tap(find.byKey(const Key('confirm')));
    for (var i = 0; i < 15; i++) {
      await tester.pump(const Duration(milliseconds: 200));
    }
    if (find.byKey(const Key('confirm')).evaluate().isNotEmpty) await tap(find.byKey(const Key('confirm')));

    await waitFor(find.byKey(const Key('endShift')));
    await waitFor(find.textContaining('from the workplace centre'));

    await tap(find.byKey(const Key('endShift')));
    await tap(find.byKey(const Key('confirm')));
    await waitFor(find.text('Shift completed'));
    await tap(find.byTooltip('Sign out'));
    await waitFor(find.byKey(const Key('email')));
  });
}
