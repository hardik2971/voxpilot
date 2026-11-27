import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:google_fonts/google_fonts.dart';

/// VoxPilot brand palette — kept in sync with the web app (Tailwind brand-* / ink-*).
class VpColors {
  static const brand50 = Color(0xFFF5F3FF);
  static const brand100 = Color(0xFFEDE9FE);
  static const brand200 = Color(0xFFDDD6FE);
  static const brand300 = Color(0xFFC4B5FD);
  static const brand400 = Color(0xFFA78BFA);
  static const brand500 = Color(0xFF8B5CF6);
  static const brand600 = Color(0xFF7C3AED);
  static const brand700 = Color(0xFF6D28D9);
  static const brand800 = Color(0xFF5B21B6);
  static const brand900 = Color(0xFF4C1D95);

  static const ink50 = Color(0xFFF6F5FB);
  static const ink100 = Color(0xFFEDECF4);
  static const ink200 = Color(0xFFDEDCE8);
  static const ink300 = Color(0xFFC4C1D4);
  static const ink400 = Color(0xFF9A96AE);
  static const ink500 = Color(0xFF6E6A85);
  static const ink600 = Color(0xFF55516B);
  static const ink700 = Color(0xFF3D3953);
  static const ink800 = Color(0xFF27243A);
  static const ink900 = Color(0xFF17152A);
  static const ink950 = Color(0xFF0B0A14);

  static const green = Color(0xFF10B981);
  static const greenSoft = Color(0xFFD1FAE5);
  static const amber = Color(0xFFF59E0B);
  static const amberSoft = Color(0xFFFEF3C7);
  static const red = Color(0xFFEF4444);
  static const redSoft = Color(0xFFFEE2E2);
  static const blue = Color(0xFF3B82F6);
  static const blueSoft = Color(0xFFDBEAFE);
  static const pink = Color(0xFFEC4899);
  static const pinkSoft = Color(0xFFFCE7F3);

  static const heroGradient = LinearGradient(
    begin: Alignment.topLeft,
    end: Alignment.bottomRight,
    colors: [brand900, brand700, brand600],
  );
  static const nightGradient = LinearGradient(
    begin: Alignment.topCenter,
    end: Alignment.bottomCenter,
    colors: [Color(0xFF120A2E), Color(0xFF1E0F4D), Color(0xFF2A1366)],
  );
}

class VpTheme {
  static TextTheme _text(TextTheme base, Color body, Color strong) {
    final inter = GoogleFonts.interTextTheme(base).apply(bodyColor: body, displayColor: strong);
    TextStyle? jakarta(TextStyle? s) => s == null ? null : GoogleFonts.plusJakartaSans(textStyle: s, fontWeight: FontWeight.w800, letterSpacing: -0.6, color: strong);
    return inter.copyWith(
      displayLarge: jakarta(inter.displayLarge),
      displayMedium: jakarta(inter.displayMedium),
      displaySmall: jakarta(inter.displaySmall),
      headlineLarge: jakarta(inter.headlineLarge),
      headlineMedium: jakarta(inter.headlineMedium),
      headlineSmall: jakarta(inter.headlineSmall),
      titleLarge: GoogleFonts.plusJakartaSans(textStyle: inter.titleLarge, fontWeight: FontWeight.w700, color: strong, letterSpacing: -0.3),
      titleMedium: inter.titleMedium?.copyWith(fontWeight: FontWeight.w600, color: strong),
      titleSmall: inter.titleSmall?.copyWith(fontWeight: FontWeight.w600, color: strong),
    );
  }

  static ThemeData light() {
    final scheme = ColorScheme.fromSeed(seedColor: VpColors.brand700, brightness: Brightness.light).copyWith(
      primary: VpColors.brand700,
      onPrimary: Colors.white,
      secondary: VpColors.brand500,
      surface: Colors.white,
      onSurface: VpColors.ink900,
      surfaceContainerLowest: VpColors.ink50,
      outline: VpColors.ink200,
      outlineVariant: VpColors.ink100,
      error: VpColors.red,
    );
    return _build(scheme, VpColors.ink50, VpColors.ink600, VpColors.ink900, Brightness.light);
  }

  static ThemeData dark() {
    final scheme = ColorScheme.fromSeed(seedColor: VpColors.brand600, brightness: Brightness.dark).copyWith(
      primary: VpColors.brand400,
      onPrimary: VpColors.ink950,
      secondary: VpColors.brand300,
      surface: const Color(0xFF16132A),
      onSurface: Colors.white,
      surfaceContainerLowest: VpColors.ink950,
      outline: const Color(0xFF2E2A47),
      outlineVariant: const Color(0xFF221F38),
      error: const Color(0xFFF87171),
    );
    return _build(scheme, VpColors.ink950, VpColors.ink300, Colors.white, Brightness.dark);
  }

  static ThemeData _build(ColorScheme scheme, Color bg, Color body, Color strong, Brightness b) {
    final base = ThemeData(useMaterial3: true, colorScheme: scheme, brightness: b);
    final text = _text(base.textTheme, body, strong);
    final radius = BorderRadius.circular(14);
    return base.copyWith(
      scaffoldBackgroundColor: bg,
      textTheme: text,
      splashFactory: InkSparkle.splashFactory,
      appBarTheme: AppBarTheme(
        backgroundColor: bg,
        surfaceTintColor: Colors.transparent,
        elevation: 0,
        scrolledUnderElevation: 0.5,
        centerTitle: false,
        foregroundColor: strong,
        titleTextStyle: text.titleLarge?.copyWith(fontSize: 20),
        systemOverlayStyle: b == Brightness.light ? SystemUiOverlayStyle.dark : SystemUiOverlayStyle.light,
      ),
      cardTheme: CardThemeData(
        color: scheme.surface,
        elevation: 0,
        margin: EdgeInsets.zero,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18), side: BorderSide(color: scheme.outlineVariant)),
      ),
      inputDecorationTheme: InputDecorationTheme(
        filled: true,
        fillColor: b == Brightness.light ? Colors.white : const Color(0xFF1C1833),
        contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 16),
        border: OutlineInputBorder(borderRadius: radius, borderSide: BorderSide(color: scheme.outline)),
        enabledBorder: OutlineInputBorder(borderRadius: radius, borderSide: BorderSide(color: scheme.outline)),
        focusedBorder: OutlineInputBorder(borderRadius: radius, borderSide: BorderSide(color: scheme.primary, width: 1.6)),
        errorBorder: OutlineInputBorder(borderRadius: radius, borderSide: BorderSide(color: scheme.error)),
        hintStyle: TextStyle(color: VpColors.ink400),
      ),
      filledButtonTheme: FilledButtonThemeData(
        style: FilledButton.styleFrom(
          minimumSize: const Size.fromHeight(54),
          shape: RoundedRectangleBorder(borderRadius: radius),
          textStyle: const TextStyle(fontWeight: FontWeight.w700, fontSize: 16),
        ),
      ),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style: OutlinedButton.styleFrom(
          minimumSize: const Size(0, 48),
          shape: RoundedRectangleBorder(borderRadius: radius),
          side: BorderSide(color: scheme.outline),
          textStyle: const TextStyle(fontWeight: FontWeight.w600),
        ),
      ),
      chipTheme: base.chipTheme.copyWith(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(999)),
        side: BorderSide(color: scheme.outlineVariant),
        labelStyle: text.labelMedium,
      ),
      navigationBarTheme: NavigationBarThemeData(
        backgroundColor: scheme.surface,
        indicatorColor: scheme.primary.withValues(alpha: 0.12),
        surfaceTintColor: Colors.transparent,
        height: 68,
        labelTextStyle: WidgetStateProperty.resolveWith((s) => TextStyle(
              fontSize: 11.5,
              fontWeight: s.contains(WidgetState.selected) ? FontWeight.w700 : FontWeight.w500,
              color: s.contains(WidgetState.selected) ? scheme.primary : VpColors.ink400,
            )),
        iconTheme: WidgetStateProperty.resolveWith((s) => IconThemeData(color: s.contains(WidgetState.selected) ? scheme.primary : VpColors.ink400, size: 24)),
      ),
      bottomSheetTheme: BottomSheetThemeData(
        backgroundColor: scheme.surface,
        surfaceTintColor: Colors.transparent,
        showDragHandle: true,
        shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(28))),
      ),
      dividerTheme: DividerThemeData(color: scheme.outlineVariant, space: 1, thickness: 1),
      snackBarTheme: SnackBarThemeData(
        behavior: SnackBarBehavior.floating,
        backgroundColor: VpColors.ink900,
        contentTextStyle: const TextStyle(color: Colors.white),
        shape: RoundedRectangleBorder(borderRadius: radius),
      ),
      pageTransitionsTheme: const PageTransitionsTheme(builders: {
        TargetPlatform.android: PredictiveBackPageTransitionsBuilder(),
        TargetPlatform.iOS: CupertinoPageTransitionsBuilder(),
      }),
    );
  }
}
