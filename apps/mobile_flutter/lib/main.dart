import 'package:material_ui/material_ui.dart';

import 'api.dart';
import 'camera.dart';
import 'home_screen.dart';
import 'location.dart';
import 'sign_in_screen.dart';
import 'theme.dart';

void main() => runApp(App(api: AuthApi()));

class App extends StatefulWidget {
  const App({super.key, required this.api, this.location = const LocationSource(), this.camera = const SelfieCamera()});

  final AuthApi api;
  final LocationSource location;
  final SelfieCamera camera;

  @override
  State<App> createState() => _AppState();
}

class _AppState extends State<App> {
  String? _name;
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    widget.api.onSessionLost = _load;
    _load();
  }

  Future<void> _load() async {
    String? name;
    try {
      name = await widget.api.savedName();
    } catch (_) {
      // Unreadable secure storage: ask the employee to sign in again.
    }
    if (mounted) {
      setState(() {
        _name = name;
        _loading = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) => MaterialApp(
    title: 'iamin365',
    theme: brandTheme(),
    home: _loading
        ? const Scaffold(backgroundColor: Brand.navy)
        : _name == null
        ? SignInScreen(api: widget.api, onSignedIn: _load)
        : HomeScreen(
            api: widget.api,
            location: widget.location,
            camera: widget.camera,
            onSignOut: () async {
              await widget.api.signOut();
              await _load();
            },
          ),
  );
}
