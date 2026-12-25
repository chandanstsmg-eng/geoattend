import 'package:material_ui/material_ui.dart';

import 'api.dart';
import 'theme.dart';

class SignInScreen extends StatefulWidget {
  const SignInScreen({super.key, required this.api, required this.onSignedIn});

  final AuthApi api;
  final VoidCallback onSignedIn;

  @override
  State<SignInScreen> createState() => _SignInScreenState();
}

class _SignInScreenState extends State<SignInScreen> {
  final _email = TextEditingController();
  final _password = TextEditingController();
  final _code = TextEditingController();
  Challenge? _challenge;
  String? _error;
  bool _busy = false;
  bool _showPassword = false;

  @override
  void dispose() {
    _email.dispose();
    _password.dispose();
    _code.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (_busy) return;
    final challenge = _challenge;
    if (challenge == null && (_email.text.trim().isEmpty || _password.text.isEmpty)) {
      setState(() => _error = 'Enter your work email and password.');
      return;
    }
    if (challenge != null && _code.text.trim().isEmpty) {
      setState(() => _error = 'Enter the code we sent you.');
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      if (challenge == null) {
        final next = await widget.api.signIn(_email.text, _password.text);
        if (!mounted) return;
        if (next == null) return widget.onSignedIn();
        _password.clear();
        setState(() => _challenge = next);
      } else {
        await widget.api.verifyCode(challenge, _code.text);
        if (mounted) widget.onSignedIn();
      }
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } catch (_) {
      if (mounted) setState(() => _error = 'Sign-in failed. Please try again.');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _clearError(String _) {
    if (_error != null) setState(() => _error = null);
  }

  @override
  Widget build(BuildContext context) {
    final challenge = _challenge;
    return Scaffold(
      backgroundColor: Brand.navy,
      body: CustomScrollView(
        slivers: [
          SliverFillRemaining(
            hasScrollBody: false,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                _hero(challenge),
                Expanded(child: _sheet(challenge)),
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _hero(Challenge? challenge) => SafeArea(
    bottom: false,
    child: Padding(
      padding: const EdgeInsets.fromLTRB(24, 32, 24, 32),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Image.asset('assets/logo-white.png', width: 168, semanticLabel: 'iamin365'),
          const SizedBox(height: 32),
          Text(
            challenge == null ? 'Welcome back' : 'One more step',
            style: const TextStyle(color: Colors.white, fontSize: 34, fontWeight: FontWeight.w800, letterSpacing: -0.8),
          ),
          const SizedBox(height: 8),
          Text(
            challenge == null
                ? 'Sign in with the work email your company gave you.'
                : 'Enter the ${challenge.length}-digit code we sent to ${challenge.destination}.',
            style: const TextStyle(color: Brand.onNavyMuted, fontSize: 16, height: 1.5, fontWeight: FontWeight.w500),
          ),
        ],
      ),
    ),
  );

  Widget _sheet(Challenge? challenge) => Container(
    decoration: const BoxDecoration(
      color: Brand.bg,
      borderRadius: BorderRadius.vertical(top: Radius.circular(32)),
    ),
    padding: const EdgeInsets.fromLTRB(20, 28, 20, 16),
    child: SafeArea(
      top: false,
      child: AutofillGroup(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (challenge == null) ..._credentials() else _codeField(challenge),
            const SizedBox(height: 16),
            if (_error != null) ...[
              Semantics(
                liveRegion: true,
                child: Container(
                  padding: const EdgeInsets.all(12),
                  decoration: BoxDecoration(color: Brand.dangerSoft, borderRadius: BorderRadius.circular(10)),
                  child: Text(_error!, style: const TextStyle(color: Brand.danger, fontSize: 13)),
                ),
              ),
              const SizedBox(height: 12),
            ],
            FilledButton(
              key: const Key('signIn'),
              onPressed: _busy ? null : _submit,
              child: _busy
                  ? const SizedBox.square(dimension: 22, child: CircularProgressIndicator(strokeWidth: 2.5))
                  : const Text('Sign in'),
            ),
            if (challenge != null)
              TextButton(
                onPressed: _busy
                    ? null
                    : () => setState(() {
                        _challenge = null;
                        _error = null;
                        _code.clear();
                      }),
                child: const Text('Start again'),
              ),
            const Spacer(),
            const SizedBox(height: 24),
            const Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Icon(Icons.verified_user_outlined, size: 16, color: Brand.textMuted),
                SizedBox(width: 8),
                Expanded(
                  child: Text(
                    'Location is only collected during a shift you start. Administrators sign in on the web dashboard.',
                    style: TextStyle(color: Brand.textMuted, fontSize: 13, height: 1.4),
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    ),
  );

  List<Widget> _credentials() => [
    TextField(
      key: const Key('email'),
      controller: _email,
      enabled: !_busy,
      keyboardType: TextInputType.emailAddress,
      textInputAction: TextInputAction.next,
      autocorrect: false,
      autofillHints: const [AutofillHints.username],
      onChanged: _clearError,
      decoration: const InputDecoration(labelText: 'Work email', prefixIcon: Icon(Icons.mail_outline)),
    ),
    const SizedBox(height: 12),
    TextField(
      key: const Key('password'),
      controller: _password,
      enabled: !_busy,
      obscureText: !_showPassword,
      autocorrect: false,
      enableSuggestions: false,
      textInputAction: TextInputAction.go,
      autofillHints: const [AutofillHints.password],
      onChanged: _clearError,
      onSubmitted: (_) => _submit(),
      decoration: InputDecoration(
        labelText: 'Password',
        prefixIcon: const Icon(Icons.lock_outline),
        suffixIcon: IconButton(
          tooltip: _showPassword ? 'Hide password' : 'Show password',
          icon: Icon(_showPassword ? Icons.visibility_off_outlined : Icons.visibility_outlined),
          onPressed: () => setState(() => _showPassword = !_showPassword),
        ),
      ),
    ),
  ];

  Widget _codeField(Challenge challenge) => TextField(
    key: const Key('code'),
    controller: _code,
    enabled: !_busy,
    keyboardType: TextInputType.number,
    maxLength: challenge.length,
    autofillHints: const [AutofillHints.oneTimeCode],
    onChanged: _clearError,
    onSubmitted: (_) => _submit(),
    decoration: const InputDecoration(labelText: 'Code', counterText: ''),
  );
}
