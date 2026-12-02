# VoxPilot mobile (Flutter)

Native Android and iOS app for workspace users. It uses the same REST API as the web app (`/api/v1`).

## What's in it
- Animated splash screen, 4-step onboarding (AI agents, campaigns, lead intelligence, analytics) and sign-in with password reset.
- **Home:** credits and plan, live calls, KPIs with period-over-period change, call trend chart, campaigns, upcoming appointments and recent calls.
- **Calls:**
  - Search and filters.
  - Call detail with AI insights, transcript, knowledge sources used, recording player (1×/1.5×/2×) and timeline.
  - Live transcript during calls, and ending a live call.
- **Leads & CRM:** pipeline by stage with hot/warm/cold filters, moving a lead between stages, appointments and follow-up tasks.
- **Campaigns:** progress, live calls and latest results, plus start, pause, resume and cancel.
- **More:**
  - AI Agents: list, detail, publish, and a test chat that uses the real agent runtime.
  - Contacts: add, edit, notes, consent, Do-Not-Call.
  - WhatsApp: inbox and chat, respecting the 24h reply window.
  - Analytics.
  - Knowledge base.
  - Website widgets: copy the embed snippet.
  - Phone numbers.
  - Billing & credits.
  - Team: invite members.
  - Notifications.
  - Profile: name, password, sign out everywhere, workspace switcher, light/dark/system theme.

Actions are shown only when the user's role allows them (`session.can('…')`). The server enforces permissions as well.

## Run / build
The project path contains `&`, which breaks Flutter and Gradle on Windows. Map a drive letter first:

```powershell
subst V: "F:\DI_Local_Project\VoxPilot - AI Voice Calling Agents, Lead Generation & CRM SaaS Platform"
cd V:\apps\mobile
flutter pub get
flutter run                                   # talks to https://voxpilot-infidec.web.app
flutter run --dart-define=API_BASE_URL=http://10.0.2.2:4000   # Android emulator → local dev API
flutter build apk --release                   # build\app\outputs\flutter-apk\app-release.apk
flutter build appbundle --release             # Play Store
flutter build ipa                             # App Store (on a Mac)
```

To change the server address without rebuilding, long-press the logo on the sign-in screen. The address is saved on the device.

Before publishing to the stores:
- Set your own `applicationId` / bundle id. The default is `com.infidec.voxpilot` (Android and iOS).
- Sign Android release builds with an upload key. They currently use the debug key.

## Sign-in
The access token is a 15-minute JWT, sent as `Authorization: Bearer`.

The refresh token is the HttpOnly cookie the server sets on login: `vp_rt`, or `__session` behind Firebase Hosting. The app:
- keeps it in the platform keystore (`flutter_secure_storage`);
- sends it back to `/auth/refresh` with `x-requested-with: voxpilot`;
- refreshes once automatically on a 401.

No API changes were needed for this.

## Assets
The launcher icon and native splash are generated from `assets/brand/*.png`:
```
dart run flutter_launcher_icons
dart run flutter_native_splash:create
```
Onboarding illustrations are drawn in code (`lib/features/onboarding/illustrations.dart`), so there are no image files to maintain.
