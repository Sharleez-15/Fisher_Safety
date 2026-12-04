# Fisher Safety — prototype

Bangla-first visual weather and safety companion for Bangladeshi fishermen.

**NOT FOR MARITIME SAFETY DECISIONS.** This is a prototype, not a certified weather-warning, navigation or emergency-dispatch service. A direction arrow shows bearing, not a safe marine route. The SOS button sounds a loud local siren but sends no message to anyone. Live AI is not configured.

## Live data sources
| Data | Source | Key needed |
| --- | --- | --- |
| Current weather + 5-day forecast | AccuWeather when `ACCUWEATHER_API_KEY` is set; otherwise, or if AccuWeather fails, [Open-Meteo](https://open-meteo.com/) | AccuWeather: yes · Open-Meteo: no |
| Waves (height, period, swell; daily max) | [Open-Meteo Marine](https://open-meteo.com/en/docs/marine-weather-api) | no |

The app shows which source each reading came from. None of these are official Bangladesh Meteorological Department marine signals. Open-Meteo's free API is for non-commercial use; check its terms before any commercial launch.

## Local run

1. Install Node.js 20+ and run `npm ci` (or `npm install`).
2. Optional: copy `.env.example` to `.env` and set a **new** AccuWeather API key. Without it, live weather comes from Open-Meteo. Never commit secrets.
3. Run `npm start` and open http://localhost:3000 (do not open index.html as a file).
4. Run `npm test` to execute mocked API tests.

### Styles (Tailwind CSS v4)
Styles live in `src/styles.css` and are compiled to `public/app.css`, which the server serves, so the app needs no internet for styling at sea. After changing styles or adding classes to `index.html`, run `npm run build:css` (or `npm run dev:css` while editing) and commit `public/app.css`.

`GET /api/health` reports configured features and sources (`liveSources`), not provider connectivity. `GET /api/weather?lat=22.2&lon=90.6` returns weather, `marine` (waves), `source` and, when AccuWeather failed and Open-Meteo was used instead, a `notice`. `POST /api/assistant` explicitly returns 503 until live AI exists.

Read [PLAN.md](PLAN.md), [HANDOVER.md](HANDOVER.md) and [DEVELOPMENT_UPDATE.md](DEVELOPMENT_UPDATE.md) before building.


## Weather API and Android app
- [AccuWeather setup walkthrough](WEATHER_API_SETUP.md) — acquire a key, configure `.env`, validate live responses, troubleshoot errors, and deploy with HTTPS.
- [Android Studio project](android/README.md) — native Android WebView client source, build instructions and security limitations. The Android client needs a hosted HTTPS backend URL and **never stores the provider key**. A compiled APK is not included.
