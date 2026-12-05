# জেলে বার্তা (Jele Barta) — prototype

Bangla-first visual weather and safety companion for Bangladeshi fishermen.

**NOT FOR MARITIME SAFETY DECISIONS.** This is a prototype, not a certified weather-warning, navigation or emergency-dispatch service. A direction arrow shows bearing, not a safe marine route. The SOS button sounds a loud siren on the phone and on other Jele Barta phones within 10 km; it does not call 999 or any rescue service. AI answers can be wrong.

## Live data sources
| Data | Source | Key needed |
| --- | --- | --- |
| Current weather + 5-day forecast | AccuWeather when `ACCUWEATHER_API_KEY` is set; otherwise, or if AccuWeather fails, [Open-Meteo](https://open-meteo.com/) | AccuWeather: yes · Open-Meteo: no |
| Waves (height, period, swell; daily max) | [Open-Meteo Marine](https://open-meteo.com/en/docs/marine-weather-api) | no |
| Bangla voice when the phone has none | Gemini TTS (`GEMINI_TTS_MODEL`, default `gemini-3.8-flash-tts`, backup `gemini-3.8-flash-lite-tts`) | same `GEMINI_API_KEY` |
| AI assistant answers | [Google Gemini](https://ai.google.dev/gemini-api/docs) (`GEMINI_MODEL`, default `gemini-3.8-flash`); offline guidance when unavailable | `GEMINI_API_KEY`: yes |

The app shows which source each reading came from. None of these are official Bangladesh Meteorological Department marine signals. Open-Meteo's free API is for non-commercial use; check its terms before any commercial launch.

## Local run

1. Install Node.js 20+ and run `npm ci` (or `npm install`).
2. Optional: copy `.env.example` to `.env` and set a **new** AccuWeather API key. Without it, live weather comes from Open-Meteo. For the live AI assistant, set `GEMINI_API_KEY` (from [Google AI Studio](https://aistudio.google.com/apikey)); without it, the assistant gives built-in offline guidance. Never commit secrets.
3. Run `npm start` and open http://localhost:3000 (do not open index.html as a file).
4. Run `npm test` to execute mocked API tests.

### Styles (Tailwind CSS v4)
Styles live in `src/styles.css` and are compiled to `public/app.css`, which the server serves, so the app needs no internet for styling at sea. After changing styles or adding classes to `index.html`, run `npm run build:css` (or `npm run dev:css` while editing) and commit `public/app.css`.

`GET /api/health` reports configured features and sources (`liveSources`), not provider connectivity. `GET /api/weather?lat=22.2&lon=90.6` returns weather, `marine` (waves), `source` and, when AccuWeather failed and Open-Meteo was used instead, a `notice`. `POST /api/assistant` takes `{question, conditions, language}` and returns `{answer, source:'Gemini', model}`. It returns 503 without a Gemini key (the app then shows offline guidance), 400 for an empty or over-long question (500 characters max), and 429 past 12 questions a minute from one address. The server sends Gemini only the question and the known weather fields, and asks for short answers in simple Bangla that point to 999 in an emergency. The key stays on the server.

To keep the assistant answering, each model gets one short try (8 s); a busy, slow or missing model hands over at once to the backup models in `GEMINI_FALLBACK_MODELS` (default `gemini-3.1-flash-lite`, `gemini-flash-lite-latest`, which stay fast when the bigger Flash models are overloaded). A model that just failed is skipped for 5 minutes, so the next question goes straight to one that works; everything finishes within about 22 s. At startup and every 10 minutes it confirms the key with a free model lookup; `/api/health` reports `aiStatus` (`connected`, `busy`, `unreachable`, `key_rejected`, `not_configured`) and the assistant page shows it. With no internet (common at sea) the app falls back to built-in offline guidance.

**Voice.** The app speaks with the phone's own Bangla voice when one is installed (works offline). Many phones and computers have none, so it then asks the server (`POST /api/tts`, returns WAV) for Bangla audio from Gemini TTS; each phrase is cached on the server and in the page. With no Bangla voice and no internet, a notice explains how to install the Google Text-to-Speech Bangla voice.

The home screen is built for fishermen who read little or not at all: a weather picture, a big ✓ / ✕ / ! sign with one short line, danger reasons as picture chips, and big picture buttons (🔊 listen, ↻ check weather, 📍 place). Tapping any reading tile or forecast day reads it aloud. Details stay folded under “আরও তথ্য”.

In Bangla mode every live reading is shown in Bangla: Bangla digits, units (কিমি/ঘণ্টা, মিটার, কিমি, মিলিবার, °সে), wind direction in words, time of day (বিকাল ৪:১৫) and source names.

Read [PLAN.md](PLAN.md), [HANDOVER.md](HANDOVER.md) and [DEVELOPMENT_UPDATE.md](DEVELOPMENT_UPDATE.md) before building.


## Weather API and Android app
- [AccuWeather setup walkthrough](WEATHER_API_SETUP.md) — acquire a key, configure `.env`, validate live responses, troubleshoot errors, and deploy with HTTPS.
- [Android Studio project](android/README.md) — native Android WebView client source, build instructions and security limitations. The Android client needs a hosted HTTPS backend URL and **never stores the provider key**. A compiled APK is not included.

## Nearby SOS (10 km)

Holding SOS for 3 seconds sounds the siren on this phone **and on every other জেলে বার্তা phone within 10 km**.

* Phones report their last location to `POST /api/devices` (with a push address when alerts are turned on).
* `POST /api/sos` stores the alert for 30 minutes and pushes it to phones in the sender's geohash cell and the 8 around it, keeping only those within 10 km (`sos-service.js`, `geo.js`).
* Phones with the app open also check `GET /api/sos/near` every 15 s, so the alarm reaches them even without push.
* Closed apps are woken by **Web Push** (browsers and the installed web app; VAPID keys in `.env`) and **Firebase Cloud Messaging** (Android app: `SosMessagingService` starts `SosAlarmService`, which plays the siren on the alarm stream).
* The receiving phone shows distance, direction, the danger type, a map link and a 999 button. The sender ends it with "আমি নিরাপদ" (`POST /api/sos/cancel`).
* Device ids are random secrets on the phone and are never sent to other phones. Locally the data is in memory; on Firebase it is in Firestore, which phones cannot read directly (`firestore.rules`).

It is not a rescue service: anyone nearby can press SOS and the app cannot verify it. 999 is still the number to call.

## Fish finder (camera page)

The camera page names a caught fish from a photo, in Bangla, with a short description.

* A live rear-camera view (`getUserMedia`), a shutter button, and a Gallery button. Phones without a live camera open the phone's own camera instead.
* The photo is shrunk to about 1024 px (JPEG) and sent to `POST /api/fish`. **Gemini** returns: Bangla and English name, scientific name, other local names, how sure it is, a 2–3 sentence description, whether it is safe to eat, and a warning (poison, venomous spines, protected animals, jatka hilsa).
* The answer is read aloud when voice is on. The page always notes that the AI can be wrong.
* One prompt and one result format live in `fish-service.js`. Server mode calls the Gemini API with the server key (Flash-Lite first, Flash as a fallback; change with `GEMINI_VISION_MODELS`). On the free plan, the phone calls the same prompt as **Firebase AI Logic prompt templates** (`prompts/fish-id.prompt` uses Flash, `prompts/fish-id-lite.prompt` uses Flash-Lite). It asks both at once and uses Flash when it answers within 2.5 s of Flash-Lite.
* Photos are not stored. The project allows **template calls only**, so the public web key cannot run any other prompt.
* After changing the prompt in `fish-service.js`, run `node scripts/build-prompts.js`, then deploy `ailogic` (the test suite fails until the files match).
* Android: the app asks for the camera permission only when the page asks for it, and only for its own site. It never asks for the microphone.

## Launch on Firebase

The live site is Firebase Hosting (pages, icons, APK) plus one Cloud Function `api` (region asia-south1) running the same Express app with Firestore storage. Cloud Functions need the **Blaze** plan; its free monthly quota covers a small launch.

```powershell
.\scripts\firebase.ps1 login
.\scripts\release-android.ps1 -BaseUrl https://<site>.web.app/ -VersionCode 2 -VersionName 1.0.0
.\scripts\firebase.ps1 deploy
```

* Secrets live in Secret Manager: `GEMINI_API_KEY` and `VAPID_PRIVATE_KEY` (`firebase functions:secrets:set ...`). Other settings are copied from `.env` into `functions/.env` by `scripts/build-functions.js`.
* `scripts/build-web.js` builds `dist/` for Hosting. `/get` is the download page; `/downloads/latest.json` tells the page and the Android app about the newest APK, and the app offers the update when it opens.
* The Android signing key is created in `D:\New AI bot\jele-barta-keys` on the first release. **Back up that folder**: every update must be signed with the same key.
* To release an update: raise `-VersionCode`, run the release script, then deploy.

### Free plan (live now at https://jele-barta.web.app)

The project runs on the free **Spark** plan with `firebase.free.json`. There is no Cloud Function, so the phone does the work (`public/free-mode.js`):

* weather and waves come straight from Open-Meteo;
* SOS goes through Cloud Firestore in real time: phones sign in anonymously, and phones **with the app open** within 10 km sound the siren within about a second (`firestore.rules` lets a phone change only its own SOS);
* the fish finder uses Gemini through Firebase AI Logic (free Gemini Developer API quota);
* the AI assistant and the Gemini voice are off (offline answers and the phone's own voice);
* Spark does not host `.apk` files, so the APK lives on the repo's **`app-releases`** branch on GitHub. `scripts/build-web.js --free` keeps only `downloads/latest.json` on Firebase, with `url: "/get"` (installed apps open that page when an update is out) and `apkUrl` pointing to the APK on GitHub (used by the download button).

To release an Android update on the free plan:

1. `.\scripts\release-android.ps1 -BaseUrl https://jele-barta.web.app/ -VersionCode <n+1> -VersionName <x.y.z>`
2. Add `public\downloads\jele-barta-<x.y.z>.apk`, `README.md` and `latest.json` to the `app-releases` branch, then push it.
3. Deploy hosting with `firebase.free.json`. Installed apps then offer the update the next time they open.

How phones get updates:

* **Website and home-screen web app:** automatic the next time they open online (network-first service worker, no-cache headers).
* **Android app 1.2.0 and newer:** when it opens, the app sees the new `latest.json`, asks once, downloads the APK itself (Android's DownloadManager), and opens Android's installer. The first time, Android asks the user to allow installs from জেলে বার্তা. The app only installs a newer build of itself, and Android checks that it carries the same signature.
* **Android app 1.0.0 / 1.1.0:** the update prompt opens `/get` in the browser, where the user downloads and installs once. On the camera page, 1.0.0 shows an "update the app" button, because that version cannot use the camera.
* Fully silent updates need the Google Play Store. A Play build must drop `REQUEST_INSTALL_PACKAGES` and the in-app updater, since Play does not allow them for this kind of app.

```powershell
.\scripts\firebase.ps1 deploy --only hosting:app,firestore,auth,ailogic --config firebase.free.json
```

The AI Logic commands are still experimental in the Firebase CLI. Set `$env:FIREBASE_CLI_EXPERIMENTS='ailogic'` before deploying `ailogic` or running `firebase ailogic:...`.

Moving to Blaze later brings back push alerts to closed phones, Gemini, the server voice and the APK download: deploy with the normal `firebase.json`.
