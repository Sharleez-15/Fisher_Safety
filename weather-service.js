'use strict';
/*
 * Live weather for Jele Barta (জেলে বার্তা).
 *
 *  - Weather: AccuWeather when a key is configured; Open-Meteo (free, no key) when there is no key
 *    or AccuWeather fails. The response always says which source was used, and why.
 *  - Sea state (wave height, swell, period): Open-Meteo Marine, always. AccuWeather has no waves.
 *
 * None of this is an official marine warning (BMD signals); the app says so on screen.
 */
const ACCU = 'https://dataservice.accuweather.com';
const OM_FORECAST = 'https://api.open-meteo.com/v1/forecast';
const OM_MARINE = 'https://marine-api.open-meteo.com/v1/marine';

// Plans are metered and a boat's GPS moves constantly: cache each piece only as long as it is useful.
const LOCATION_MS = 24 * 60 * 60 * 1000; // ~1 km grid square → AccuWeather location key
const CONDITIONS_MS = 10 * 60 * 1000;    // current conditions
const FORECAST_MS = 60 * 60 * 1000;      // AccuWeather 5-day forecast
const MARINE_MS = 30 * 60 * 1000;        // waves
const MAX_ENTRIES = 250;

const WMO = { 0: 'Clear', 1: 'Mostly Clear', 2: 'Partly Cloudy', 3: 'Cloudy', 45: 'Fog', 48: 'Fog',
  51: 'Drizzle', 53: 'Drizzle', 55: 'Drizzle', 56: 'Drizzle', 57: 'Drizzle',
  61: 'Rain', 63: 'Rain', 65: 'Heavy Rain', 66: 'Rain', 67: 'Rain', 71: 'Snow', 73: 'Snow', 75: 'Snow', 77: 'Snow',
  80: 'Showers', 81: 'Showers', 82: 'Heavy Showers', 85: 'Snow', 86: 'Snow',
  95: 'Thunderstorms', 96: 'Thunderstorms', 99: 'Thunderstorms' };
const POINTS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];

const num = v => v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v);
const round1 = v => v == null ? null : Math.round(v * 10) / 10;
const httpError = (message, status) => Object.assign(new Error(message), { status });
const keyConfigured = apiKey => Boolean(apiKey && !apiKey.includes('PASTE_YOUR_'));

/** Open-Meteo gives local wall-clock time plus an offset; turn it into a full ISO time. */
function localIso(time, offsetSeconds) {
  if (!time) return null;
  const off = Number(offsetSeconds) || 0, sign = off < 0 ? '-' : '+', a = Math.abs(off);
  const hh = String(Math.floor(a / 3600)).padStart(2, '0'), mm = String(Math.floor((a % 3600) / 60)).padStart(2, '0');
  return (time.length === 16 ? time + ':00' : time.length === 10 ? time + 'T00:00:00' : time) + sign + hh + ':' + mm;
}

function createWeatherService({ apiKey, fetchImpl = fetch, now = () => Date.now() }) {
  const caches = { location: new Map(), conditions: new Map(), forecast: new Map(), om: new Map(), marine: new Map() };

  async function getJson(url, headers = {}) {
    const response = await fetchImpl(url, { headers: { Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw httpError('HTTP ' + response.status + ' from ' + url.host, response.status);
    return response.json();
  }

  async function accu(endpoint, params = {}) {
    const url = new URL(endpoint, ACCU);
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, String(value));
    url.searchParams.set('apikey', apiKey);
    // Older keys authenticate with ?apikey=, keys from the newer developer portal with a
    // Bearer header. Sending both works with either kind of key.
    try { return await getJson(url, { Authorization: 'Bearer ' + apiKey }); }
    catch (e) { throw httpError('AccuWeather HTTP ' + (e.status || 'error'), e.status); }
  }

  function openMeteo(base, params) {
    const url = new URL(base);
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, String(value));
    return getJson(url);
  }

  async function cached(kind, key, maxAge, load) {
    const cache = caches[kind], hit = cache.get(key);
    if (hit && now() - hit.at < maxAge) return { value: hit.value, at: hit.at, fromCache: true };
    const value = await load();
    const entry = { value, at: now() };
    cache.set(key, entry);
    if (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value);
    return { value, at: entry.at, fromCache: false };
  }

  /* ---------- AccuWeather ---------- */
  async function fromAccuWeather(lat, lon, grid) {
    const loc = await cached('location', grid, LOCATION_MS, async () => {
      const location = await accu('/locations/v1/cities/geoposition/search', { q: lat + ',' + lon, language: 'en-us' });
      if (!location?.Key) throw httpError('AccuWeather could not identify this location.', 404);
      return { key: location.Key, name: location.LocalizedName || 'Selected area' };
    });
    const key = encodeURIComponent(loc.value.key);
    const [conditions, forecast] = await Promise.all([
      cached('conditions', key, CONDITIONS_MS, () => accu('/currentconditions/v1/' + key, { details: 'true', language: 'en-us' })),
      cached('forecast', key, FORECAST_MS, () => accu('/forecasts/v1/daily/5day/' + key, { details: 'true', metric: 'true', language: 'en-us' }))
    ]);
    const c = Array.isArray(conditions.value) ? conditions.value[0] : null;
    if (!c) throw httpError('AccuWeather returned no current observation.', 502);
    const metric = obj => num(obj?.Value);
    return {
      area: loc.value.name, locationKey: loc.value.key, source: 'AccuWeather',
      weather: {
        temperature_c: metric(c.Temperature?.Metric), condition: c.WeatherText || 'Conditions unavailable',
        visibility_km: metric(c.Visibility?.Metric), pressure_hpa: metric(c.Pressure?.Metric),
        wind_speed_kmh: metric(c.Wind?.Speed?.Metric), wind_gust_kmh: metric(c.WindGust?.Speed?.Metric),
        wind_direction: c.Wind?.Direction?.Localized || null,
        wind_direction_degrees: num(c.Wind?.Direction?.Degrees),
        relative_humidity: num(c.RelativeHumidity),
        precipitation: c.HasPrecipitation === true ? 1 : c.HasPrecipitation === false ? 0 : null,
        observation_time: c.LocalObservationDateTime || null
      },
      fiveDayForecast: Array.isArray(forecast.value?.DailyForecasts) ? forecast.value.DailyForecasts : [],
      fetchedAt: conditions.at, cached: conditions.fromCache && forecast.fromCache
    };
  }

  /* ---------- Open-Meteo weather (no key) ---------- */
  async function fromOpenMeteo(lat, lon, grid) {
    const r = await cached('om', grid, CONDITIONS_MS, () => openMeteo(OM_FORECAST, {
      latitude: lat, longitude: lon, timezone: 'auto', forecast_days: 5, wind_speed_unit: 'kmh',
      current: 'temperature_2m,relative_humidity_2m,weather_code,pressure_msl,wind_speed_10m,wind_direction_10m,wind_gusts_10m,visibility,precipitation',
      daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,wind_speed_10m_max,wind_gusts_10m_max'
    }));
    const j = r.value, c = j.current || {}, d = j.daily || {}, off = j.utc_offset_seconds;
    if (!c.time) throw httpError('Open-Meteo returned no current weather.', 502);
    const deg = num(c.wind_direction_10m), vis = num(c.visibility);
    // Same shape as AccuWeather's daily forecast, so the app shows either the same way.
    const days = (d.time || []).map((date, i) => ({
      Date: localIso(date, off),
      Temperature: { Minimum: { Value: num(d.temperature_2m_min?.[i]) }, Maximum: { Value: num(d.temperature_2m_max?.[i]) } },
      Day: {
        IconPhrase: WMO[d.weather_code?.[i]] || 'Forecast',
        PrecipitationProbability: num(d.precipitation_probability_max?.[i]),
        Wind: { Speed: { Value: num(d.wind_speed_10m_max?.[i]) } },
        WindGust: { Speed: { Value: num(d.wind_gusts_10m_max?.[i]) } }
      }
    }));
    return {
      area: null, source: 'Open-Meteo',
      weather: {
        temperature_c: num(c.temperature_2m), condition: WMO[c.weather_code] || 'Conditions unavailable',
        visibility_km: vis == null ? null : round1(vis / 1000), pressure_hpa: num(c.pressure_msl),
        wind_speed_kmh: num(c.wind_speed_10m), wind_gust_kmh: num(c.wind_gusts_10m),
        wind_direction: deg == null ? null : POINTS[Math.round(deg / 22.5) % 16], wind_direction_degrees: deg,
        relative_humidity: num(c.relative_humidity_2m),
        precipitation: num(c.precipitation) == null ? null : (num(c.precipitation) > 0 ? 1 : 0),
        observation_time: localIso(c.time, off)
      },
      fiveDayForecast: days, fetchedAt: r.at, cached: r.fromCache
    };
  }

  /* ---------- Open-Meteo Marine: waves ---------- */
  async function marine(lat, lon, grid) {
    try {
      const r = await cached('marine', grid, MARINE_MS, () => openMeteo(OM_MARINE, {
        latitude: lat, longitude: lon, timezone: 'auto', forecast_days: 5,
        current: 'wave_height,wave_direction,wave_period,swell_wave_height', daily: 'wave_height_max'
      }));
      const j = r.value, c = j.current || {}, d = j.daily || {};
      return {
        wave_height: num(c.wave_height), wave_direction_degrees: num(c.wave_direction),
        wave_period_s: num(c.wave_period), swell_wave_height: num(c.swell_wave_height),
        observation_time: localIso(c.time, j.utc_offset_seconds),
        daily: (d.time || []).map((date, i) => ({ date, wave_height_max: num(d.wave_height_max?.[i]) })),
        source: 'Open-Meteo Marine'
      };
    } catch {
      return null; // waves are extra: never block the weather if the marine service fails
    }
  }

  async function getWeather(lat, lon) {
    const grid = lat.toFixed(2) + ',' + lon.toFixed(2);
    const seaPromise = marine(lat, lon, grid);
    let data, notice = null;
    if (keyConfigured(apiKey)) {
      try { data = await fromAccuWeather(lat, lon, grid); }
      catch (accuError) {
        try { data = await fromOpenMeteo(lat, lon, grid); }
        catch { throw accuError; }
        notice = 'AccuWeather unavailable (' + (accuError.status || 'error') + '); showing Open-Meteo instead.';
      }
    } else {
      try { data = await fromOpenMeteo(lat, lon, grid); }
      catch { throw httpError('Live weather is unavailable right now.', 503); }
    }
    const sea = await seaPromise;
    if (sea?.daily?.length) {
      for (const day of data.fiveDayForecast) {
        const match = sea.daily.find(s => String(day.Date || '').slice(0, 10) === s.date);
        if (match && day.Day) day.Day.WaveHeightMax = match.wave_height_max;
      }
    }
    const { fetchedAt, ...rest } = data;
    return {
      ...rest, marine: sea || {}, notice,
      // When the current conditions were fetched upstream (not when this response was built),
      // so the app's "old data" warning stays honest.
      fetched: new Date(fetchedAt).toISOString()
    };
  }

  return { getWeather, sources: () => ({ weather: keyConfigured(apiKey) ? 'AccuWeather (Open-Meteo backup)' : 'Open-Meteo', marine: 'Open-Meteo Marine' }) };
}
// Works in Node (server) and in the browser (free plan: the phone does it itself).
if (typeof module !== 'undefined' && module.exports) module.exports = { createWeatherService, keyConfigured };
else globalThis.JBWeather = { createWeatherService, keyConfigured };
