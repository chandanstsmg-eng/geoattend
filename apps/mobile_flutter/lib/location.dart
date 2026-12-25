import 'package:flutter/foundation.dart';
import 'package:geolocator/geolocator.dart';

class Fix {
  const Fix(this.latitude, this.longitude, this.accuracy, this.time, {this.isMocked = false});
  final double latitude;
  final double longitude;
  final double accuracy;
  final DateTime time;
  final bool isMocked;
}

class LocationAccess {
  const LocationAccess({required this.services, required this.granted, required this.always, required this.precise});
  final bool services;
  final bool granted;
  final bool always;
  final bool precise;
}

/// The phone's location, behind an interface so tests can replace it.
class LocationSource {
  const LocationSource();

  Future<LocationAccess> access({bool ask = false}) async {
    final services = await Geolocator.isLocationServiceEnabled();
    var permission = await Geolocator.checkPermission();
    if (ask && permission == LocationPermission.denied) permission = await Geolocator.requestPermission();
    final granted = permission == LocationPermission.always || permission == LocationPermission.whileInUse;
    final precise = granted && await Geolocator.getLocationAccuracy() == LocationAccuracyStatus.precise;
    return LocationAccess(
      services: services,
      granted: granted,
      always: permission == LocationPermission.always,
      precise: precise,
    );
  }

  Stream<Fix> watch() => Geolocator.getPositionStream(locationSettings: _settings()).map(_fix);

  Future<Fix> current() async => _fix(await Geolocator.getCurrentPosition(locationSettings: _settings()));

  Future<void> openSettings() => Geolocator.openAppSettings();

  LocationSettings _settings() => defaultTargetPlatform == TargetPlatform.iOS
      ? AppleSettings(
          accuracy: LocationAccuracy.best,
          allowBackgroundLocationUpdates: true,
          showBackgroundLocationIndicator: true,
          pauseLocationUpdatesAutomatically: false,
        )
      : const LocationSettings(accuracy: LocationAccuracy.best);

  Fix _fix(Position p) => Fix(p.latitude, p.longitude, p.accuracy, p.timestamp, isMocked: p.isMocked);
}
