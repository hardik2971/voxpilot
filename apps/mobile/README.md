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
- **Campaigns:**
  - Progress, live calls and latest results, plus start, pause, resume and cancel.
  - New campaign: agent, caller number, recipients (all, by tag or by lead stage), calling days and hours. Can be started right away or saved as a draft.
- **More:**
  - AI Agents: list, detail, publish, and a test chat that uses the real agent runtime.
  - Voice library: search and filter voices, hear a preview, and assign a voice to an agent.
  - Forms: forms with submission counts, submissions by status, answers, and mark reviewed or archive.
  - Contacts: add, edit, notes, consent, Do-Not-Call.
  - WhatsApp: inbox and chat, respecting the 24h reply window.
  - Analytics.
  - Knowledge base: add a document (PDF, DOCX, TXT, MD), a single web page, a whole website crawl, or written text.
  - Website widgets: copy the embed snippet.
  - Phone numbers.
  - Billing & credits: balance and usage. "Buy credits or change plan" opens checkout on the website.
  - Team: invite members.
  - Business verification (KYC): business details, address and contact. Documents can be uploaded from the camera, photos or files, and the verification submitted or re-opened for review.
  - Flow builder, Integrations, Workspace settings: explained in the app, with an "Open on website" button. These need a larger screen.
  - Notifications.
  - Profile: name, password, sign out everywhere, workspace switcher, light/dark/system theme.

Actions are shown only when the user's role allows them (`session.can('…')`). The server enforces permissions as well.

## Run / build
If the project path contains `&`, Flutter and Gradle fail on Windows. Map a drive letter to the project folder first:

```powershell
subst V: "<path-to-the-voxpilot-folder>"
cd V:\apps\mobile
flutter pub get
flutter run --dart-define=API_BASE_URL=https://your-domain.example.com
flutter run --dart-define=API_BASE_URL=http://10.0.2.2:4000   # Android emulator → local dev API
flutter build apk --release                   # build\app\outputs\flutter-apk\app-release.apk
flutter build appbundle --release             # Play Store
flutter build ipa                             # App Store (on a Mac)
```

To change the server address without rebuilding, long-press the logo on the sign-in screen. The address is saved on the device.

Before publishing to the stores:
- Set your own `applicationId` / bundle id (`android/app/build.gradle.kts`, iOS project).
- Sign Android release builds with your upload key: copy `android/key.properties.example` to `android/key.properties` and fill it in. Without it, release builds use the debug key.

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
