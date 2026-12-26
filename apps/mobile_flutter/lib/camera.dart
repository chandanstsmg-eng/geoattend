import 'package:camera/camera.dart';
import 'package:flutter/foundation.dart';
import 'package:image/image.dart' as img;
import 'package:material_ui/material_ui.dart';

/// Takes one selfie, behind an interface so tests can replace it. Null when the employee backs out.
class SelfieCamera {
  const SelfieCamera();

  Future<Uint8List?> take(BuildContext context, {required String title, required String hint}) => Navigator.of(context)
      .push<Uint8List>(
        MaterialPageRoute(
          builder: (_) => CameraScreen(title: title, hint: hint),
        ),
      );
}

/// The server reads pixels as they are stored and ignores the EXIF turn, so turn them here. Also keeps uploads small.
Uint8List prepareJpeg(Uint8List original) {
  var picture = img.bakeOrientation(img.decodeImage(original)!);
  if (picture.width > 1280 || picture.height > 1280) {
    picture = picture.width >= picture.height
        ? img.copyResize(picture, width: 1280)
        : img.copyResize(picture, height: 1280);
  }
  picture.exif = img.ExifData(); // no camera or place details leave the phone
  return img.encodeJpg(picture, quality: 75);
}

class CameraScreen extends StatefulWidget {
  const CameraScreen({super.key, required this.title, required this.hint});

  final String title;
  final String hint;

  @override
  State<CameraScreen> createState() => _CameraScreenState();
}

class _CameraScreenState extends State<CameraScreen> with WidgetsBindingObserver {
  CameraController? _camera;
  Uint8List? _photo;
  String? _problem;
  bool _busy = false;
  bool _opening = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _open();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _camera?.dispose();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused) {
      _camera?.dispose();
      setState(() => _camera = null);
    } else if (state == AppLifecycleState.resumed && _camera == null) {
      _open();
    }
  }

  Future<void> _open() async {
    if (_opening) return;
    _opening = true;
    CameraController? camera;
    try {
      final cameras = await availableCameras();
      final front = cameras.where((c) => c.lensDirection == CameraLensDirection.front).firstOrNull;
      if (front == null) {
        if (mounted) setState(() => _problem = 'This device has no front camera. Use a real iPhone.');
        return;
      }
      camera = CameraController(front, ResolutionPreset.high, enableAudio: false);
      await camera.initialize();
      if (!mounted) return await camera.dispose();
      setState(() {
        _camera = camera;
        _problem = null;
      });
    } on CameraException catch (e) {
      await camera?.dispose();
      if (mounted) {
        setState(
          () => _problem = e.code.startsWith('CameraAccess')
              ? 'Allow camera access for iamin365 in Settings, then try again.'
              : 'The camera could not be opened.',
        );
      }
    } finally {
      _opening = false;
    }
  }

  Future<void> _shoot() async {
    final camera = _camera;
    if (camera == null || _busy) return;
    setState(() => _busy = true);
    try {
      final file = await camera.takePicture();
      final photo = await compute(prepareJpeg, await file.readAsBytes());
      if (mounted) setState(() => _photo = photo);
    } catch (_) {
      if (mounted) setState(() => _problem = 'Could not take the photo. Try again.');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final photo = _photo;
    final camera = _camera;
    return Scaffold(
      backgroundColor: Colors.black,
      appBar: AppBar(backgroundColor: Colors.black, foregroundColor: Colors.white, title: Text(widget.title)),
      body: SafeArea(
        child: Column(
          children: [
            Expanded(
              child: Center(
                child: photo != null
                    ? Image.memory(photo)
                    : camera != null
                    ? CameraPreview(camera)
                    : _problem != null
                    ? const Icon(Icons.no_photography_outlined, color: Colors.white54, size: 64)
                    : const CircularProgressIndicator(),
              ),
            ),
            Padding(
              padding: const EdgeInsets.all(20),
              child: Column(
                children: [
                  Text(
                    _problem ?? widget.hint,
                    textAlign: TextAlign.center,
                    style: const TextStyle(color: Colors.white, fontSize: 17, fontWeight: FontWeight.w700),
                  ),
                  const SizedBox(height: 16),
                  if (photo != null) ...[
                    FilledButton(onPressed: () => Navigator.pop(context, photo), child: const Text('Use this photo')),
                    TextButton(
                      onPressed: () => setState(() => _photo = null),
                      child: const Text('Retake', style: TextStyle(color: Colors.white)),
                    ),
                  ] else
                    FilledButton(
                      onPressed: camera == null || _busy ? null : _shoot,
                      child: Text(_busy ? 'Saving…' : 'Take photo'),
                    ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}
