/* জেলে বার্তা — free-plan mode (no server of our own).
 * On the free Firebase plan there is no Cloud Function, so this file answers the page's /api/… calls
 * on the phone itself:
 *   /api/weather   → Open-Meteo and Open-Meteo Marine, straight from the phone (weather-service.js)
 *   /api/sos…      → Cloud Firestore in real time: an SOS is a document; phones listen to the
 *                    geohash cells around them and sound the siren for SOS within 10 km
 *   /api/fish      → Gemini through Firebase AI Logic prompt templates (prompts/fish-id*.prompt):
 *                    the phone sends the photo, the fixed prompt runs on Google's side
 *   /api/assistant, /api/tts → not available (the app uses its offline answers and the phone's voice)
 * Phones sign in anonymously; firestore.rules lets a phone change only its own SOS.
 * Nothing here runs unless config.js sets JB_MODE = 'free'. */
(function () {
  'use strict';
  if (window.JB_MODE !== 'free') return;
  const SDK = 'https://www.gstatic.com/firebasejs/12.19.0/';
  const TTL = 30 * 60 * 1000, RADIUS = 10, RESUBSCRIBE_MS = 10 * 60 * 1000;
  const KINDS = ['food', 'water', 'pirates', 'engine', 'injured', 'lost', 'weather', 'other'];
  const realFetch = window.fetch.bind(window);
  const G = window.JBGeo;
  const weather = window.JBWeather.createWeatherService({ apiKey: '', fetchImpl: realFetch });
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const timeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('timeout'), { code: 'timeout' })), ms))]);

  // ---------- Firebase (loaded only when needed) ----------
  let fbPromise = null;
  function fb() {
    if (!fbPromise) fbPromise = (async () => {
      const [appM, authM, fs] = await Promise.all([import(SDK + 'firebase-app.js'), import(SDK + 'firebase-auth.js'), import(SDK + 'firebase-firestore.js')]);
      const app = appM.initializeApp(window.JB_FIREBASE);
      const auth = authM.getAuth(app);
      await auth.authStateReady();
      const user = auth.currentUser || (await authM.signInAnonymously(auth)).user;
      return { app, fs, db: fs.getFirestore(app), uid: user.uid };
    })().catch(e => { fbPromise = null; throw e; });
    return fbPromise;
  }

  // ---------- Live list of SOS around this phone ----------
  const watch = { key: '', unsub: null, ready: null, started: 0, alerts: new Map() };
  async function watchAt(lat, lon) {
    const cells = G.nearbyCells(lat, lon, 4), key = cells.slice().sort().join();
    if (watch.key === key && watch.ready && Date.now() - watch.started < RESUBSCRIBE_MS) return watch.ready;
    const { fs, db } = await fb();
    if (watch.unsub) watch.unsub();
    watch.key = key; watch.started = Date.now(); watch.alerts = new Map();
    const q = fs.query(fs.collection(db, 'alerts'), fs.where('gh4', 'in', cells), fs.where('at', '>', fs.Timestamp.fromMillis(Date.now() - TTL)));
    watch.ready = new Promise((resolve, reject) => {
      let first = true;
      watch.unsub = fs.onSnapshot(q, snap => {
        snap.docChanges().forEach(c => c.type === 'removed' ? watch.alerts.delete(c.doc.id) : watch.alerts.set(c.doc.id, { id: c.doc.id, ...c.doc.data() }));
        if (first) { first = false; resolve(); } else dispatchEvent(new Event('jb-sos-change'));   // a new SOS: check at once
      }, err => { watch.key = ''; watch.ready = null; if (first) reject(err); });
    });
    return watch.ready;
  }
  const ms = t => (t && typeof t.toMillis === 'function' ? t.toMillis() : Date.now());   // a pending write has no server time yet
  function publicAlert(a, from) {
    const created = ms(a.createdAt), at = ms(a.at);
    const out = { id: a.id, lat: a.lat, lon: a.lon, kinds: a.kinds || [], note: a.note || '', createdAt: created, expiresAt: at + TTL };
    if (from) { out.distanceKm = Math.round(G.distanceKm(from, a) * 10) / 10; out.bearing = G.bearingDeg(from, a); }
    return out;
  }
  const live = a => a.active && ms(a.at) + TTL > Date.now();

  async function near(lat, lon) {
    await watchAt(lat, lon);
    const { uid } = await fb(), p = { lat, lon };
    const all = [...watch.alerts.values()].filter(live);
    const alerts = all.filter(a => a.uid !== uid && G.distanceKm(p, a) <= RADIUS).map(a => publicAlert(a, p)).sort((x, y) => x.distanceKm - y.distanceKm);
    const mine = all.find(a => a.uid === uid);
    return { alerts, mine: mine ? publicAlert(mine) : null, radiusKm: RADIUS };
  }

  async function raise({ lat, lon, kinds, note }) {
    lat = Number(lat); lon = Number(lon);
    if (!G.validPoint(lat, lon)) return json({ error: 'Valid latitude and longitude are required.' }, 400);
    if (navigator.onLine === false) return json({ error: 'offline' }, 503);
    const { fs, db, uid } = await fb();
    await watchAt(lat, lon).catch(() => {});
    const mine = [...watch.alerts.values()].find(a => a.uid === uid && live(a));
    const data = { lat: Math.round(lat * 1e5) / 1e5, lon: Math.round(lon * 1e5) / 1e5, gh4: G.geohash(lat, lon, 4), at: fs.serverTimestamp() };
    if (Array.isArray(kinds)) data.kinds = [...new Set(kinds.filter(k => KINDS.includes(k)))];
    if (typeof note === 'string') data.note = note.replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, 80);
    let id, write;
    if (mine) { id = mine.id; write = fs.updateDoc(fs.doc(db, 'alerts', id), data); }
    else {
      const ref = fs.doc(fs.collection(db, 'alerts')); id = ref.id;
      write = fs.setDoc(ref, { kinds: [], note: '', ...data, uid, active: true, createdAt: fs.serverTimestamp() });
    }
    try { await timeout(write, 15000); }
    catch (e) {
      if (e.code === 'timeout') return json({ id, nearby: null, pushed: 0, radiusKm: RADIUS, expiresAt: Date.now() + TTL, queued: true });   // weak signal: Firebase keeps sending it
      if (e.code === 'permission-denied') return json({ error: 'Too many SOS presses. Please wait a few seconds.' }, 429);
      throw e;
    }
    return json({ id, nearby: null, pushed: 0, radiusKm: RADIUS, expiresAt: Date.now() + TTL, renewed: Boolean(mine) });
  }

  async function cancel({ id }) {
    const { fs, db } = await fb();
    if (typeof id !== 'string' || !/^[A-Za-z0-9]{10,40}$/.test(id)) return json({ error: 'No such SOS for this phone.' }, 404);
    try { await timeout(fs.updateDoc(fs.doc(db, 'alerts', id), { active: false, at: fs.serverTimestamp() }), 15000); }
    catch (e) { if (e.code === 'permission-denied' || e.code === 'not-found') return json({ error: 'No such SOS for this phone.' }, 404); if (e.code !== 'timeout') throw e; }
    return json({ ok: true });
  }

  // ---------- Fish identification: Gemini via Firebase AI Logic prompt templates ----------
  // The project allows template calls only, so this page cannot be used to run any other prompt.
  // Both templates are asked at once: Flash tells similar species apart best but is often overloaded,
  // Flash-Lite answers in ~5 s. Flash's answer is used when it arrives within a moment of Flash-Lite's.
  const F = window.JBFish, FLASH = 'fish-id', LITE = 'fish-id-lite', FLASH_GRACE_MS = 2500, FISH_TIMEOUT_MS = 25000;
  let aiPromise = null, flashSkipUntil = 0;
  function fishModel() {
    if (!aiPromise) aiPromise = (async () => {
      const [{ app }, ai] = await Promise.all([fb(), import(SDK + 'firebase-ai.js')]);
      return ai.getTemplateGenerativeModel(ai.getAI(app, { backend: new ai.GoogleAIBackend() }));
    })().catch(e => { aiPromise = null; throw e; });
    return aiPromise;
  }
  async function fish(b) {
    let img;
    try { img = F.checkImage(b); } catch (e) { return json({ error: e.message }, e.status || 400); }
    if (navigator.onLine === false) return json({ error: 'offline' }, 503);
    let model;
    try { model = await timeout(fishModel(), 15000); }
    catch (e) { console.warn('Jele Barta fish:', e.code || e.message); return json({ error: 'The AI could not be reached. Check the internet and try again.' }, 502); }
    const ask = id => timeout(model.generateContent(id, { mimeType: img.mimeType, imageData: img.image }), FISH_TIMEOUT_MS)
      .then(r => ({ ...F.normalize(r.response.text()), model: id }))
      .catch(e => { console.warn('Jele Barta fish:', id, e.code || '', e.message); if (id === FLASH) flashSkipUntil = Date.now() + 10 * 60 * 1000; throw e; });
    const flash = Date.now() > flashSkipUntil ? ask(FLASH) : null;   // a Flash that just failed is left out for 10 minutes
    if (flash) flash.catch(() => {});
    const lite = ask(LITE);
    let out = null, last = null;
    try {
      const l = await lite;
      out = (flash && await Promise.race([flash, new Promise(r => setTimeout(r, FLASH_GRACE_MS, null))]).catch(() => null)) || l;
    } catch (e) {
      last = e;
      if (flash) out = await flash.catch(e2 => { last = e2; return null; });
    }
    if (out) return json(out);
    const busy = /429|quota|exhausted/i.test(String(last && (last.message || last.code)));
    return json({ error: busy ? 'The AI is busy. Please try again in a minute.' : 'The AI could not answer. Please try again.' }, busy ? 429 : 502);
  }

  const HEALTH = { ok: true, mode: 'free', accuWeatherConfigured: false, liveSources: { weather: 'Open-Meteo', marine: 'Open-Meteo Marine' },
    aiConfigured: false, aiProvider: null, aiStatus: 'not_configured', aiModel: null, ttsConfigured: false, fishConfigured: true, emergencyDispatchEnabled: false,
    nearbySos: { radiusKm: RADIUS, store: 'firestore', webPush: false, androidPush: false, openAppsOnly: true } };

  async function handle(url, init) {
    const path = url.pathname, method = (init && init.method || 'GET').toUpperCase();
    const body = () => { try { return JSON.parse(init && init.body || '{}'); } catch { return {}; } };
    try {
      if (path === '/api/health') return json(HEALTH);
      if (path === '/api/weather') {
        const lat = Number(url.searchParams.get('lat')), lon = Number(url.searchParams.get('lon'));
        if (!url.searchParams.get('lat') || !url.searchParams.get('lon') || !G.validPoint(lat, lon)) return json({ error: 'Valid latitude and longitude are required.' }, 400);
        try { return json(await weather.getWeather(lat, lon)); }
        catch { return json({ error: 'Live weather is unavailable right now. Check the internet connection and try again.' }, 503); }
      }
      if (path === '/api/assistant' || path === '/api/tts') return json({ error: 'Live AI is not available in this version. Offline guidance only.' }, 503);
      if (path === '/api/fish' && method === 'POST') return await fish(body());
      if (path === '/api/push/key') return json({ webPushKey: null });
      if (path === '/api/devices' && method === 'POST') { const b = body(); watchAt(Number(b.lat), Number(b.lon)).catch(() => {}); return json({ ok: true, push: false }); }
      if (path === '/api/sos' && method === 'POST') return await raise(body());
      if (path === '/api/sos/cancel' && method === 'POST') return await cancel(body());
      if (path === '/api/sos/near') {
        const lat = Number(url.searchParams.get('lat')), lon = Number(url.searchParams.get('lon'));
        if (!G.validPoint(lat, lon) || !url.searchParams.get('lat')) return json({ error: 'Valid latitude and longitude are required.' }, 400);
        return json(await timeout(near(lat, lon), 15000));
      }
      return json({ error: 'Not available.' }, 404);
    } catch (e) {
      console.warn('Jele Barta free mode:', e.code || e.message);
      return json({ error: 'The SOS service is unavailable right now. Call 999.' }, 502);
    }
  }

  window.fetch = function (input, init) {
    let url;
    try { url = new URL(typeof input === 'string' ? input : input.url, location.href); } catch { return realFetch(input, init); }
    if (url.origin === location.origin && url.pathname.startsWith('/api/')) return handle(url, init || (typeof input === 'string' ? {} : { method: input.method }));
    return realFetch(input, init);
  };
  window.JBFree = { fb, near };
})();
