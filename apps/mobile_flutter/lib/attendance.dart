import 'dart:typed_data';

import 'api.dart';
import 'location.dart';

/// One attendance photo and its submission. The same key is reused on every retry, so it cannot count twice.
class AttendanceAttempt {
  AttendanceAttempt(this.sessionId, this.photo, this.key);

  final String sessionId;
  final Uint8List photo;
  final String key;
  String? _photoId;
  bool _uploaded = false;

  /// Upload, then a fresh location fix, then submit. The server decides whether it counts.
  Future<void> submit(
    AuthApi api,
    LocationSource location, {
    required num maxAccuracyM,
    required String eventId,
  }) async {
    try {
      if (!_uploaded) {
        final intent = await api.post('/attendance/intents', {
          'sessionId': sessionId,
          'idempotencyKey': key,
          'contentType': 'image/jpeg',
          'sizeBytes': photo.length,
        });
        _photoId = intent['photoId'] as String;
        await api.uploadPhoto(intent['upload'] as Map<String, dynamic>, photo);
        _uploaded = true;
      }
      var fix = await location.current();
      for (var i = 0; i < 4 && fix.accuracy > maxAccuracyM; i++) {
        await Future<void>.delayed(const Duration(seconds: 2));
        fix = await location.current();
      }
      await api.post('/attendance', {
        'sessionId': sessionId,
        'photoId': _photoId,
        'idempotencyKey': key,
        'evidence': {
          'clientEventId': eventId,
          'latitude': fix.latitude,
          'longitude': fix.longitude,
          'accuracyM': fix.accuracy,
          'clientTime': fix.time.toUtc().toIso8601String(),
          'isMocked': fix.isMocked,
        },
        // Jailbreak detection is not built, so isRooted is left out rather than claimed.
        'device': {
          'deviceId': await api.deviceId(),
          'platform': AuthApi.isSimulator ? 'simulator' : 'ios',
          'isPhysicalDevice': !AuthApi.isSimulator,
          'cameraFacing': 'front',
          'photoBytes': photo.length,
        },
      });
    } on ApiException catch (e) {
      if (e.code == 'PHOTO_EXPIRED' || e.code == 'PHOTO_MISSING') _uploaded = false;
      rethrow;
    }
  }
}
