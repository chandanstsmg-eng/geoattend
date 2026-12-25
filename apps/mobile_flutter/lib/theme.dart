import 'package:material_ui/material_ui.dart';

/// iamin365 brand tokens, copied from apps/mobile/src/lib/theme.ts.
abstract final class Brand {
  static const navy = Color(0xFF083E5A);
  static const orange = Color(0xFFBA5700); // Action Orange: safe behind white text
  static const bg = Color(0xFFF4F7FA);
  static const border = Color(0xFFDCE3EA);
  static const text = Color(0xFF0B2A3B);
  static const textMuted = Color(0xFF55697A);
  static const onNavyMuted = Color(0xFFB9CBD7);
  static const danger = Color(0xFFB42318);
  static const dangerSoft = Color(0xFFFDECEA);
}

ThemeData brandTheme() {
  OutlineInputBorder border(Color c, [double w = 1]) => OutlineInputBorder(
    borderRadius: BorderRadius.circular(14),
    borderSide: BorderSide(color: c, width: w),
  );
  return ThemeData(
    fontFamily: 'PlusJakartaSans',
    colorScheme: ColorScheme.fromSeed(
      seedColor: Brand.navy,
      primary: Brand.navy,
      error: Brand.danger,
      surface: Brand.bg,
    ),
    scaffoldBackgroundColor: Brand.bg,
    inputDecorationTheme: InputDecorationThemeData(
      filled: true,
      fillColor: Colors.white,
      enabledBorder: border(Brand.border),
      disabledBorder: border(Brand.border),
      focusedBorder: border(Brand.navy, 2),
    ),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(
        backgroundColor: Brand.orange,
        foregroundColor: Colors.white,
        minimumSize: const Size.fromHeight(52),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
        textStyle: const TextStyle(fontFamily: 'PlusJakartaSans', fontSize: 16, fontWeight: FontWeight.w700),
      ),
    ),
  );
}
