# VoxPilot: Google Play upload pack

This guide covers everything needed to publish the VoxPilot app on Google Play. Fill in each Play Console section in the order below.

## What is in this folder

| Item | File |
|---|---|
| App bundle to upload | `release/voxpilot-1.0.4-5.aab` (package `com.infidec.voxpilot`, version 1.0.4, code 5, target API 36). Older: 1.0.3-4, 1.0.2-3, 1.0.1-2, 1.0.0-1 |
| Installable APK (testing / direct install) | `release/voxpilot-1.0.4-5.apk` |
| Upload key (KEEP SAFE) | `keys/upload-keystore.jks` + `keys/key.properties` (passwords) |
| Reviewer login | `review-login.txt` |
| App icon 512×512 | `graphics/app-icon-512.png` |
| Feature graphic 1024×500 | `graphics/feature-graphic-1024x500.png` |
| Phone screenshots 1080×1920 (8) | `graphics/phone-screenshots/01…08.png` |

> **Back up `keys/` now** to a password manager or a second drive. If the upload key is lost, every future update needs a key reset through Google Play support. Never commit it or send it to anyone.
>
> Upload key fingerprint:
> `SHA-256: 43:19:3D:6E:16:1A:13:9D:80:AD:59:08:17:4A:46:FB:5F:81:E5:5D:73:7A:92:DF:26:50:5F:B3:67:72:2C:8B`

---

## 1. Create the app

Go to **Play Console → Create app** and enter:

- **App name:** `VoxPilot – AI Voice Agents`
- **Default language:** English (United States) – en-US
- **App or game:** App
- **Free or paid:** Free
- Accept the declarations.

## 2. Main store listing

Go to **Grow → Store presence → Main store listing**.

**App name** (30 characters max):
```
VoxPilot – AI Voice Agents
```

**Short description** (80 characters max):
```
AI voice calling, leads, campaigns and analytics for your VoxPilot workspace.
```

**Full description** (4,000 characters max):
```
VoxPilot puts your AI calling business in your pocket. Monitor AI voice agents as they call and qualify your leads, follow up with hot prospects and keep campaigns on track — wherever you are.

VoxPilot is the companion app for VoxPilot workspaces. Sign in with your existing VoxPilot account to see the same data as on the web, updated in real time.

DASHBOARD AT A GLANCE
• Total calls, qualified leads, connection rate and appointments
• Call performance chart for 7 or 30 days
• Live calls in progress, upcoming appointments and recent calls
• Credit balance and plan

CALLS, TRANSCRIPTS & AI INSIGHTS
• Every inbound, outbound and website-widget call in one list
• Filter by outcome, direction, channel and status
• Full transcript of each conversation
• AI summary, lead score, sentiment, disposition and keywords
• Secure playback of call recordings with speed control

LEADS & CRM
• Pipeline of leads scored by AI after every conversation
• Hot, warm and cold temperature filters
• Move leads between stages in one tap
• Contacts with call history, notes, tasks and appointments
• Add contacts, edit details and add numbers to your do-not-call list

CAMPAIGNS
• See every outbound campaign and its progress
• Start, pause, resume or cancel campaigns
• Live calls, results and setup for each campaign

MORE FOR YOUR TEAM
• AI agents: view status, test answers in chat and publish
• WhatsApp conversations with leads
• Analytics: minutes, outcomes, sentiment and top agents
• Knowledge base, website widgets, phone numbers, billing and team
• Notifications, light and dark themes, and switching between workspaces

Access depends on your role in the workspace, so each team member sees what they are allowed to see.

A VoxPilot account is required. Create a workspace at voxpilot-infidec.web.app.
```

**Graphics:**

- **App icon:** `graphics/app-icon-512.png`
- **Feature graphic:** `graphics/feature-graphic-1024x500.png`
- **Phone screenshots:** upload all 8 from `graphics/phone-screenshots/` in number order.
- **Tablet screenshots:** optional. You can skip them, or reuse the phone screenshots for 7-inch tablets.

**Category and contact details** (under Store settings):

- **App category:** Business
- **Tags:** Business, Productivity, CRM
- **Email:** your public support address. `contact@infidec.com` is the address your marketplace already publishes.
- **Website:** `https://voxpilot-infidec.web.app`

## 3. App content (Policy → App content)

| Section | Answer |
|---|---|
| **Privacy policy** | `https://voxpilot-infidec.web.app/privacy` |
| **Ads** | No, the app does not contain ads |
| **App access** | **All or some functionality is restricted** → add instructions (see below) |
| **Content rating** | Run the questionnaire: Category **Utility, Productivity, Communication or other**. Answer **No** to violence, sexuality, language, controlled substances, gambling and similar. For "users can interact or exchange content", answer **Yes**, because WhatsApp messages are sent to leads. The expected rating is Everyone / PEGI 3. |
| **Target audience** | 18 and over only. This is a business app. |
| **News app** | No |
| **Government app** | No |
| **Financial features** | No financial features. Billing happens on the website, and the app only shows the balance. |
| **Health** | No health features |
| **Data safety** | See section 4 |
| **Account deletion** | In the app: **Profile & settings → Delete account**. Web link: `https://voxpilot-infidec.web.app/delete-account` (explains the steps; the account is deleted at once, a workspace with no other members is erased with all its data after 30 days). |

**App access instructions** (copy the login from `review-login.txt`):
```
Sign in with:
Email: play.review@example.com
Password: <from review-login.txt>

This is a demo workspace (VoxPilot Review Demo) with sample contacts. Tabs: Home, Calls, Leads, Campaigns, More. No real calls are placed from the app.
```

## 4. Data safety form

**Data collection and security:**

- **Does your app collect or share any of the required user data types?** Yes
- **Is all of the user data collected by your app encrypted in transit?** Yes (HTTPS only)
- **Do you provide a way for users to request that their data is deleted?** Yes: in the app (Profile & settings → Delete account) and at `https://voxpilot-infidec.web.app/delete-account`

**Data types.** Every type below is **collected, not shared**. "Optional" means **required** for the core purpose, and the purpose is always **App functionality** and **Account management**.

| Category | Data type | Why |
|---|---|---|
| Personal info | **Name** | User profile; contact records the user creates |
| Personal info | **Email address** | Sign-in; contact records |
| Personal info | **Phone number** | Contact records the user creates or edits |
| Personal info | **User IDs** | Account and workspace identifiers |
| Messages | **Other in-app messages** | WhatsApp replies sent from the app |
| App activity | **Other user-generated content** | Notes, tasks and lead stages |

The app does **not** collect location, contacts from the phone's address book, photos, files, audio recording, health, financial info, device IDs, crash logs or analytics. Recordings are only *played*, never recorded by the app. The only Android permission is INTERNET.

## 5. Release

The recommended path is **Internal testing → Closed testing → Production**.

1. Go to **Test and release → Testing → Internal testing → Create new release**.
2. **App signing:** accept **Play App Signing**. Google manages the app signing key, and `upload-keystore.jks` stays your upload key.
3. Upload `release/voxpilot-1.0.4-5.aab`.
4. **Release name:** `1.0.4 (5)`
5. **Release notes:**
   ```
   <en-US>
   You can now delete your account in the app: Profile & settings > Delete account. The Team screen shows how many seats your plan includes and how many are in use.
   </en-US>
   ```
6. Add testers (your Google accounts), save and roll out. Install the app from the testing link and sign in once to check it works.
7. **New personal developer accounts:** Google requires a **closed test with at least 12 testers for 14 days** before you can apply for production. Organisation accounts can go straight to production.
8. Go to **Production → Create new release** → *Add from library*, pick the same bundle, then **Send for review**. The first review usually takes from a few days to a week.

## 6. Future updates

1. Raise the version in `apps/mobile/pubspec.yaml` (for example `version: 1.0.4+5`). The number after `+` must always go up.
2. Build the bundle. On Windows the project path contains `&`, and a release build fails both from that path and from a `subst` drive (`parent is null`). Copy the app to a plain folder and build there:
   ```
   robocopy apps\mobile C:\build\mobile_app /MIR /XD build .dart_tool
   cd C:\build\mobile_app
   flutter build appbundle --release
   flutter build apk --release
   ```
3. Copy `build\app\outputs\bundle\release\app-release.aab` to `release/voxpilot-<version>-<code>.aab` (and the APK the same way), then upload the bundle as a new release.

`apps/mobile/android/key.properties` points at the key in this folder. If you move the folder, update `storeFile` in that file.

## Before you submit: fix on the live site

- **Support email.** Check that the Contact page shows a real address, not the placeholder `support@voxpilot.local` (set it in **Super Admin → Platform Settings → Branding → Support email**). Reviewers use it.
- **Account deletion.** Users delete their account in the app (Profile & settings → Delete account) or on the web (Settings → Profile & security). The public page `/delete-account` is the link Google asks for. Requests that still arrive by email can be handled by signing in as that user or by a Super Admin.
