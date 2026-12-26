// Against a running API, on the iOS simulator. A drawn picture stands in for the camera, so this checks what the
// server does with it: a photo without a face is refused, and so is attendance from a simulator, whose location counts as fake.
//
//   xcrun simctl location booted set <workplace latitude>,<longitude>
//   flutter test integration_test --dart-define=DEMO_PASSWORD=<from .env> --dart-define=STEP=face
//   flutter test integration_test --dart-define=DEMO_PASSWORD=<from .env> --dart-define=STEP=shift
//
// Grant location once the app is installed: xcrun simctl privacy booted grant location-always <bundle id>
// STEP=face needs the company to require face photos; STEP=shift needs that rule off, and completes the shift.
import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:iamin365_flutter/api.dart';
import 'package:iamin365_flutter/camera.dart';
import 'package:iamin365_flutter/main.dart';
import 'package:image/image.dart' as img;
import 'package:integration_test/integration_test.dart';
import 'package:material_ui/material_ui.dart';

const step = String.fromEnvironment('STEP', defaultValue: 'face');

class DrawnCamera extends SelfieCamera {
  @override
  Future<Uint8List?> take(BuildContext context, {required String title, required String hint}) async {
    final picture = img.Image(width: 640, height: 480);
    img.fill(picture, color: img.ColorRgb8(120, 130, 140));
    return prepareJpeg(img.encodeJpg(picture));
  }
}

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('camera flows against the real API ($step)', (tester) async {
    const password = String.fromEnvironment('DEMO_PASSWORD');
    const email = String.fromEnvironment('DEMO_EMAIL', defaultValue: 'demo.meera@example.test');
    final api = AuthApi();
    await api.signOut();
    await tester.pumpWidget(App(api: api, camera: DrawnCamera()));
    await tester.pumpAndSettle();

    Future<void> wait([int ticks = 3]) async {
      for (var i = 0; i < ticks; i++) {
        await tester.pump(const Duration(milliseconds: 200));
      }
    }

    Future<void> waitFor(Finder finder, {int ticks = 150}) async {
      for (var i = 0; i < ticks && finder.evaluate().isEmpty; i++) {
        await wait(1);
      }
      expect(finder, findsWidgets);
    }

    Future<void> tap(Finder finder) async {
      await waitFor(finder);
      await tester.ensureVisible(finder);
      await wait();
      await tester.tap(finder);
      await wait();
    }

    await tester.enterText(find.byKey(const Key('email')), email);
    await tester.enterText(find.byKey(const Key('password')), password);
    await tester.testTextInput.receiveAction(TextInputAction.go);
    // A shift left open by an earlier run is picked up where it is.
    final start = find.byKey(const Key('startShift'));
    final open = find.byKey(const Key('endShift'));
    for (var i = 0; i < 150 && start.evaluate().isEmpty && open.evaluate().isEmpty; i++) {
      await wait(1);
    }

    if (step == 'face') {
      // The real camera screen first: it must open and say something sensible.
      final context = tester.element(find.byKey(const Key('startShift')));
      const SelfieCamera().take(context, title: 'Camera check', hint: 'Camera is ready');
      await wait(20);
      debugPrint('CAMERA SCREEN: ${tester.widgetList<Text>(find.byType(Text)).map((t) => t.data).toList()}');
      await tester.pageBack();
      await wait(5);

      await tap(find.byKey(const Key('startShift')));
      for (var i = 0; i < 5; i++) {
        await tap(find.byKey(const Key('faceNext')));
      }
      await tap(find.byKey(const Key('faceNext'))); // Save my face
      await waitFor(find.textContaining('No clear face'), ticks: 300);
      return;
    }

    if (open.evaluate().isEmpty) {
      await tap(find.byKey(const Key('startShift')));
      await tap(find.byKey(const Key('confirm')));
      await wait(15);
      // A first-time privacy notice comes before the location explanation.
      if (find.byKey(const Key('confirm')).evaluate().isNotEmpty) await tap(find.byKey(const Key('confirm')));
      await waitFor(find.byKey(const Key('endShift')));
    }

    await waitFor(find.byKey(const Key('attendance')), ticks: 600);
    await tap(find.byKey(const Key('attendance')));
    await waitFor(find.textContaining('fake-location'), ticks: 300);

    await tap(find.byKey(const Key('endShift')));
    await tap(find.byKey(const Key('confirm')));
    await waitFor(find.text('Shift completed'));
  });
}
