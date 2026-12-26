import 'dart:typed_data';

import 'package:material_ui/material_ui.dart';

import 'api.dart';
import 'camera.dart';
import 'theme.dart';

const _poses = [
  ('FRONT', 'Look straight at the camera', 'Face the camera, eyes open, neutral expression.'),
  ('LEFT', 'Turn your head slightly left', 'About a quarter turn. Keep both eyes visible.'),
  ('RIGHT', 'Turn your head slightly right', 'About a quarter turn. Keep both eyes visible.'),
  ('UP', 'Lift your chin a little', 'Tilt your head back slightly.'),
  ('DOWN', 'Lower your chin a little', 'Tilt your head down slightly, still looking at the camera.'),
];

/// One-time face setup: five photos, uploaded to private slots and checked together. Pops true when saved.
class FaceEnrollScreen extends StatefulWidget {
  const FaceEnrollScreen({super.key, required this.api, required this.camera});

  final AuthApi api;
  final SelfieCamera camera;

  @override
  State<FaceEnrollScreen> createState() => _FaceEnrollScreenState();
}

class _FaceEnrollScreenState extends State<FaceEnrollScreen> {
  final _shots = <String, Uint8List>{};
  final _uploaded = <String, String>{}; // pose → photo id
  String? _progress;
  String? _problem;

  Future<void> _take((String, String, String) pose) async {
    final photo = await widget.camera.take(context, title: pose.$2, hint: pose.$3);
    if (photo == null || !mounted) return;
    setState(() {
      _shots[pose.$1] = photo;
      _uploaded.remove(pose.$1);
      _problem = null;
    });
  }

  Future<void> _submit() async {
    setState(() => _problem = null);
    try {
      for (final (i, pose) in _poses.indexed) {
        if (_uploaded.containsKey(pose.$1)) continue;
        setState(() => _progress = 'Uploading photo ${i + 1} of ${_poses.length}…');
        final bytes = _shots[pose.$1]!;
        final slot = await widget.api.post('/faces/me/photos', {
          'pose': pose.$1,
          'contentType': 'image/jpeg',
          'sizeBytes': bytes.length,
        });
        await widget.api.uploadPhoto(slot['upload'] as Map<String, dynamic>, bytes);
        _uploaded[pose.$1] = slot['photoId'] as String;
      }
      setState(() => _progress = 'Checking your photos…');
      await widget.api.post('/faces/me/enroll', {
        'photos': [
          for (final pose in _poses) {'pose': pose.$1, 'photoId': _uploaded[pose.$1]},
        ],
        'deviceId': await widget.api.deviceId(),
      });
      if (mounted) Navigator.pop(context, true);
    } on ApiException catch (e) {
      if (!mounted) return;
      if (e.code == 'ALREADY_ENROLLED') return Navigator.pop(context, true);
      // The server names the photo it refused: only that one is taken again.
      final refused = (e.details is Map) ? (e.details as Map)['pose'] : null;
      setState(() {
        if (refused is String) {
          _shots.remove(refused);
          _uploaded.remove(refused);
        }
        _problem = e.message;
      });
    } finally {
      if (mounted) setState(() => _progress = null);
    }
  }

  @override
  Widget build(BuildContext context) {
    final next = _poses.where((p) => !_shots.containsKey(p.$1)).firstOrNull;
    return Scaffold(
      appBar: AppBar(backgroundColor: Brand.navy, foregroundColor: Colors.white, title: const Text('Set up your face')),
      body: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          const Text(
            'Take five photos of your face, once. Your shift photos are compared with these, so attendance cannot be marked by someone else.\n\n'
            'Use good light, remove sunglasses, cap or mask, and make sure only you are in the picture. Only your company’s administrators can see these photos, and every view is recorded.',
            style: TextStyle(color: Brand.textMuted, height: 1.45),
          ),
          const SizedBox(height: 16),
          for (final pose in _poses)
            ListTile(
              contentPadding: EdgeInsets.zero,
              leading: _shots[pose.$1] != null
                  ? CircleAvatar(backgroundImage: MemoryImage(_shots[pose.$1]!), onBackgroundImageError: (_, _) {})
                  : const CircleAvatar(child: Icon(Icons.person_outline)),
              title: Text(pose.$2),
              trailing: Icon(_shots[pose.$1] != null ? Icons.check_circle : Icons.photo_camera_outlined),
              onTap: _progress != null ? null : () => _take(pose),
            ),
          if (_problem != null) ...[
            const SizedBox(height: 12),
            Text(_problem!, style: const TextStyle(color: Brand.danger)),
          ],
          const SizedBox(height: 16),
          FilledButton(
            key: const Key('faceNext'),
            onPressed: _progress != null ? null : (next == null ? _submit : () => _take(next)),
            child: Text(_progress ?? (next == null ? 'Save my face' : 'Take the next photo')),
          ),
        ],
      ),
    );
  }
}
