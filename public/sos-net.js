/* জেলে বার্তা — nearby SOS on the phone.
 * - Holding SOS sends this phone's location to the server, which sounds the siren on other জেলে বার্তা
 *   phones within 10 km (push when the app is closed; a check every 15 s while it is open).
 * - This phone checks for SOS near it and, if one is new, sounds the siren and shows distance and direction.
 * Uses globals from index.html: state, $, T, startSiren, stopSiren, speak, escapeHTML, unlockAudio, siren. */
(function () {
  'use strict';
  const KIND = {
    food: ['🍚', 'No food', 'খাবার নেই'], water: ['💧', 'No water', 'পানি নেই'], pirates: ['🏴‍☠️', 'Pirates', 'জলদস্যু'],
    engine: ['⚙️', 'Engine broken', 'ইঞ্জিন নষ্ট'], injured: ['🩹', 'Injured or sick', 'অসুস্থ বা আহত'],
    lost: ['🧭', 'Lost or adrift', 'পথ হারিয়েছেন'], weather: ['⛈️', 'Bad weather', 'খারাপ আবহাওয়া'], other: ['⚠️', 'Other danger', 'অন্য বিপদ']
  };
  const DIRS_BN = ['উত্তর', 'উত্তর-পূর্ব', 'পূর্ব', 'দক্ষিণ-পূর্ব', 'দক্ষিণ', 'দক্ষিণ-পশ্চিম', 'পশ্চিম', 'উত্তর-পশ্চিম'];
  const DIRS_EN = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
  const POLL_MS = 15000, RERAISE_MS = 3 * 60 * 1000, REGISTER_MS = 10 * 60 * 1000;
  const free = window.JB_MODE === 'free';            // free plan: SOS reaches phones that have the app open
  const native = window.FisherNative || null;
  const get = (k, f) => { try { return JSON.parse(localStorage.getItem('jeleBarta.' + k)) ?? f; } catch { return f; } };
  const put = (k, v) => { try { localStorage.setItem('jeleBarta.' + k, JSON.stringify(v)); } catch { } };

  const deviceId = (() => {
    let id = get('device', '');
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(id)) {
      const b = new Uint8Array(18); crypto.getRandomValues(b);
      id = btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      put('device', id);
    }
    return id;
  })();

  let mine = get('mine', null);           // this phone's active SOS {id, expiresAt, nearby}
  let pending = null;                     // an SOS waiting for internet {kinds, note}
  let incoming = null;                    // the alert on screen now
  let lastRegister = get('lastRegister', null);
  const handled = new Map(Object.entries(get('handled', {})));   // alert id → time it was shown
  const remember = id => { handled.set(id, Date.now()); for (const [k, t] of handled) if (Date.now() - t > 2 * 3600e3) handled.delete(k); put('handled', Object.fromEntries(handled)); };

  const km = a => (Math.round(a * 10) / 10).toFixed(a < 10 ? 1 : 0);
  const dirWord = b => (state.settings.lang === 'en' ? DIRS_EN : DIRS_BN)[Math.round(b / 45) % 8];
  const ago = t => { const m = Math.max(0, Math.round((Date.now() - t) / 60000)); return m < 1 ? T('just now', 'এইমাত্র') : T(m + ' min ago', m + ' মিনিট আগে'); };
  const kindText = k => KIND[k] ? (state.settings.lang === 'en' ? KIND[k][1] : KIND[k][2]) : '';

  function position() {
    const p = state.position;
    return p && Number.isFinite(p.lat) && Number.isFinite(p.lon) ? { lat: p.lat, lon: p.lon } : null;
  }
  /** A fresh GPS fix for an SOS, falling back to the last known place. */
  function freshPosition(timeout = 7000) {
    return new Promise(resolve => {
      if (!navigator.geolocation) return resolve(position());
      navigator.geolocation.getCurrentPosition(
        c => resolve({ lat: c.coords.latitude, lon: c.coords.longitude }),
        () => resolve(position()),
        { enableHighAccuracy: true, timeout, maximumAge: 60000 });
    });
  }
  async function api(path, body) {
    const r = await fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error || 'HTTP ' + r.status), { status: r.status });
    return j;
  }

  // ---------- Push address (web push or the Android app's Firebase token) ----------
  const swReady = 'serviceWorker' in navigator ? navigator.serviceWorker.register('/sw.js').catch(() => null) : Promise.resolve(null);
  async function pushAddress() {
    if (free) return undefined;
    if (native && typeof native.pushToken === 'function') {
      const token = native.pushToken();
      return token ? { type: 'fcm', token } : undefined;
    }
    const reg = await swReady;
    const sub = reg && reg.pushManager ? await reg.pushManager.getSubscription().catch(() => null) : null;
    return sub ? { type: 'web', subscription: sub.toJSON() } : undefined;
  }
  async function register(force) {
    const p = position(); if (!p) return;
    const push = await pushAddress();
    const sig = push ? (push.token || push.subscription.endpoint) : '';
    const moved = lastRegister ? Math.hypot((p.lat - lastRegister.lat) * 111, (p.lon - lastRegister.lon) * 104) : 99;
    if (!force && lastRegister && Date.now() - lastRegister.at < REGISTER_MS && moved < 0.5 && lastRegister.sig === sig) return;
    try {
      await api('/api/devices', { deviceId, ...p, ...(push ? { push } : {}) });
      lastRegister = { ...p, at: Date.now(), sig }; put('lastRegister', lastRegister);
    } catch { /* offline: try again on the next check */ }
  }

  // ---------- Alerts card on the SOS page and the reminder on the home screen ----------
  const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent);
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  async function alertsState() {
    if (native && typeof native.pushToken === 'function') {
      const allowed = typeof native.notificationsAllowed !== 'function' || native.notificationsAllowed();
      return allowed && native.pushToken() ? 'on' : allowed ? 'waiting' : 'off';
    }
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return isIOS && !standalone ? 'ios-install' : 'unsupported';
    if (Notification.permission === 'denied') return 'denied';
    return (await pushAddress()) ? 'on' : 'off';
  }
  async function renderAlerts() {
    const s = await alertsState(), status = $('alertsStatus'), btn = $('alertsBtn'), nudge = $('alertsNudge');
    if (!status) return;
    $('alertsTitle').textContent = T('Nearby danger alerts', 'কাছের বিপদ সংকেত');
    const openOnly = T('While the app is open, your phone sounds the siren when someone within 10 km presses SOS.', 'অ্যাপ খোলা থাকলে ১০ কিমির মধ্যে কেউ SOS চাপলে আপনার ফোনে সাইরেন বাজবে।');
    const text = {
      on: T('✓ On — even when the app is closed, you will be alerted if someone within 10 km presses SOS.', '✓ চালু — অ্যাপ বন্ধ থাকলেও ১০ কিমির মধ্যে কেউ SOS চাপলে জানতে পারবেন।'),
      waiting: T('Connecting…', 'চালু হচ্ছে…'),
      off: openOnly + ' ' + T('Turn on alerts to also hear it when the app is closed.', 'অ্যাপ বন্ধ থাকলেও জানতে নিচের বোতাম চাপুন।'),
      denied: openOnly + ' ' + T('Notifications are blocked: allow them in the phone settings.', 'নোটিফিকেশন বন্ধ করা আছে — ফোনের সেটিংসে গিয়ে চালু করুন।'),
      'ios-install': openOnly + ' ' + T('iPhone: tap Share, then "Add to Home Screen", open it from there and turn alerts on.', 'আইফোনে: শেয়ার বোতাম চেপে "Add to Home Screen" দিন, সেখান থেকে খুলে সংকেত চালু করুন।'),
      unsupported: openOnly
    }[s];
    if (free) {
      const t = openOnly + ' ' + T('Keep the app open at sea.', 'সাগরে থাকলে অ্যাপ খোলা রাখুন।');
      status.textContent = position() ? t : T('Turn on your location first.', 'আগে আপনার অবস্থান চালু করুন।') + ' ' + t;
      btn.classList.add('hidden'); if (nudge) nudge.classList.add('hidden');
      return;
    }
    status.textContent = position() ? text : T('Turn on your location first.', 'আগে আপনার অবস্থান চালু করুন।') + ' ' + text;
    btn.textContent = s === 'on' ? T('✓ Alerts are on', '✓ সংকেত চালু আছে') : T('🔔 Turn on alerts', '🔔 সংকেত চালু করুন');
    btn.disabled = s === 'on' || s === 'unsupported' || s === 'ios-install' || s === 'denied';
    if (nudge) nudge.classList.toggle('hidden', !(s === 'off' || s === 'waiting'));
  }
  async function enableAlerts() {
    unlockAudio();
    if (!position()) { showLocationPermission(); return; }
    if (native && typeof native.requestNotifications === 'function') {
      native.requestNotifications();
      for (let i = 0; i < 20 && !native.pushToken(); i++) await new Promise(r => setTimeout(r, 500));
      await register(true); return renderAlerts();
    }
    try {
      if ((await Notification.requestPermission()) !== 'granted') return renderAlerts();
      const { webPushKey } = await api('/api/push/key');
      if (!webPushKey) { $('alertsStatus').textContent = T('Alerts with the app closed are not set up on the server yet.', 'অ্যাপ বন্ধ অবস্থায় সংকেত সার্ভারে এখনো চালু হয়নি।'); return; }
      const reg = await swReady;
      const key = Uint8Array.from(atob(webPushKey.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((webPushKey.length + 3) % 4)), c => c.charCodeAt(0));
      await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      await register(true);
      speak(T('Alerts are on.', 'সংকেত চালু হয়েছে।'));
    } catch { $('alertsStatus').textContent = T('Could not turn on alerts. Check the internet and try again.', 'সংকেত চালু করা গেল না। ইন্টারনেট দেখে আবার চেষ্টা করুন।'); return; }
    renderAlerts();
  }

  // ---------- Sending this phone's SOS ----------
  function showOwnActions() {
    const box = $('sirenActions');
    box.innerHTML = '<a class="siren-act call" href="tel:999">📞 ' + T('Call 999', '৯৯৯-এ ফোন') + '</a>';
    box.classList.remove('hidden');
  }
  async function send(kinds, note) {
    pending = { kinds, note };
    showOwnActions();
    $('sirenNote').textContent = T('Telling phones nearby…', 'কাছের ফোনে খবর পাঠানো হচ্ছে…');
    await trySend();
  }
  async function trySend() {
    if (!pending) return;
    const p = await freshPosition();
    if (!p) {
      if (siren) $('sirenNote').textContent = T('No location, so phones nearby could not be told. Call 999.', 'অবস্থান পাওয়া যায়নি, তাই কাছের ফোনে খবর যায়নি। ৯৯৯-এ ফোন করুন।');
      return;
    }
    try {
      const r = await api('/api/sos', { deviceId, ...p, kinds: pending.kinds, note: pending.note });
      mine = { id: r.id, expiresAt: r.expiresAt, nearby: r.nearby, at: Date.now() }; put('mine', mine);
      pending = null;
      if (siren && !incoming) $('sirenNote').textContent = r.queued
        ? T('Weak signal — still sending. Call 999.', 'নেটওয়ার্ক দুর্বল — পাঠানো চলছে। ৯৯৯-এ ফোন করুন।')
        : r.nearby == null
        ? T('Sent. Phones within 10 km that have the app open will sound the siren. Call 999.', 'পাঠানো হয়েছে। ১০ কিমির মধ্যে যাঁদের অ্যাপ খোলা আছে, তাঁদের ফোনে সাইরেন বাজবে। ৯৯৯-এ ফোন করুন।')
        : r.nearby
        ? T('Siren sent to ' + r.nearby + ' phone(s) within 10 km.', '১০ কিমির মধ্যে ' + r.nearby + 'টি ফোনে সাইরেন পাঠানো হয়েছে।')
        : T('No other Jele Barta phone within 10 km right now. Call 999.', 'এখন ১০ কিমির মধ্যে অন্য কোনো জেলে বার্তা ফোন নেই। ৯৯৯-এ ফোন করুন।');
      renderMine();
    } catch (e) {
      if (siren && !incoming) $('sirenNote').textContent = e.status === 429
        ? T('Too many SOS presses. Wait a minute. Call 999.', 'খুব বেশিবার চাপা হয়েছে। এক মিনিট পর আবার চেষ্টা হবে। ৯৯৯-এ ফোন করুন।')
        : T('No internet — will keep trying. The siren is on. Call 999.', 'ইন্টারনেট নেই — বারবার চেষ্টা চলছে। সাইরেন বাজছে। ৯৯৯-এ ফোন করুন।');
    }
  }
  function renderMine() {
    const box = $('sosLive'); if (!box) return;
    if (mine && mine.expiresAt > Date.now()) {
      box.innerHTML = '<b>🆘 ' + T('Your SOS is on', 'আপনার বিপদ সংকেত চালু আছে') + '</b><span>' +
        (free ? T('Phones within 10 km with the app open have been told. It stops by itself after 30 minutes.', '১০ কিমির মধ্যে যাঁদের অ্যাপ খোলা আছে, তাঁদের ফোনে খবর গেছে। ৩০ মিনিট পর নিজে থেকে বন্ধ হবে।') : T('Phones within 10 km have been told. It stops by itself after 30 minutes.', '১০ কিমির মধ্যের ফোনে খবর গেছে। ৩০ মিনিট পর নিজে থেকে বন্ধ হবে।')) +
        '</span><button class="primary full safe-btn" onclick="SOSNet.imSafe()">✓ ' + T('I am safe — stop SOS', 'আমি নিরাপদ — সংকেত বন্ধ') + '</button>';
      box.classList.remove('hidden');
    } else if (pending) {
      box.innerHTML = '<b>⏳ ' + T('SOS waiting for internet…', 'ইন্টারনেটের অপেক্ষায় সংকেত…') + '</b>';
      box.classList.remove('hidden');
    } else { box.classList.add('hidden'); box.innerHTML = ''; }
  }
  async function imSafe() {
    const m = mine; mine = null; pending = null; put('mine', null); renderMine();
    if (siren) stopSiren(false);
    if (m) try { await api('/api/sos/cancel', { deviceId, id: m.id }); } catch { }
    speak(T('Your SOS is stopped.', 'আপনার বিপদ সংকেত বন্ধ হয়েছে।'));
  }

  // ---------- Receiving an SOS from someone nearby ----------
  function showIncoming(a) {
    if (siren || incoming) return false;       // already sounding (own SOS or another alert)
    incoming = a; remember(a.id);
    startSiren();
    if (!siren) { incoming = null; return false; }
    $('sirenTitle').textContent = T('Someone nearby is in danger!', 'কাছে একজন বিপদে আছেন!');
    $('sirenNote').textContent = T(km(a.distanceKm) + ' km away, to the ' + dirWord(a.bearing) + ' · ' + ago(a.createdAt),
      km(a.distanceKm) + ' কিমি দূরে, ' + dirWord(a.bearing) + ' দিকে · ' + ago(a.createdAt));
    const kinds = (a.kinds || []).filter(k => KIND[k]).map(k => '<span class="kind">' + KIND[k][0] + ' ' + escapeHTML(kindText(k)) + '</span>').join('');
    $('sirenInfo').innerHTML = '<div class="sos-arrow" style="--b:' + a.bearing + 'deg" aria-hidden="true"><span><svg viewBox="0 0 24 24" width="56" height="56"><path d="M12 1.5 20 10.5h-5V22.5H9V10.5H4z" fill="#fff"/></svg></span><i>' + T('N', 'উ') + '</i></div>' +
      (kinds ? '<div class="kinds">' + kinds + '</div>' : '') + (a.note ? '<p class="note">“' + escapeHTML(a.note) + '”</p>' : '') +
      '<p class="hint">' + T('Arrow: hold the phone with its top facing north.', 'তীর: ফোনের মাথা উত্তর দিকে ধরে দেখুন।') + '</p>';
    $('sirenInfo').classList.remove('hidden');
    const box = $('sirenActions');
    box.innerHTML = '<a class="siren-act" target="_blank" rel="noopener" href="https://www.google.com/maps/dir/?api=1&destination=' + a.lat + ',' + a.lon + '">🧭 ' + T('Show the way', 'পথ দেখুন') + '</a>' +
      '<a class="siren-act call" href="tel:999">📞 ' + T('Call 999', '৯৯৯-এ ফোন') + '</a>';
    box.classList.remove('hidden');
    if (document.hidden && 'Notification' in window && Notification.permission === 'granted') swReady.then(r => r && r.showNotification(T('SOS nearby', 'কাছে বিপদ সংকেত'), { body: $('sirenNote').textContent, tag: 'sos-' + a.id, requireInteraction: true }));
    return true;
  }
  function onSirenStopped(byUser) {
    if (incoming) {
      const a = incoming; incoming = null;
      if (byUser) speak(T('Someone within ' + km(a.distanceKm) + ' kilometres, to the ' + dirWord(a.bearing) + ', needs help. Go only if it is safe for you, and call 999.',
        km(a.distanceKm) + ' কিলোমিটার দূরে, ' + dirWord(a.bearing) + ' দিকে একজন বিপদে আছেন। নিজে নিরাপদ থাকলে তবেই যান, আর ৯৯৯-এ ফোন করুন।'));
      return;
    }
    if (byUser && (mine || pending)) speak(T('Siren stopped. Your SOS is still on. When you are safe, press "I am safe".', 'সাইরেন থেমেছে। আপনার বিপদ সংকেত এখনো চালু আছে। নিরাপদ হলে "আমি নিরাপদ" বোতাম চাপুন।'));
    else if (byUser) speak(T('Siren stopped.', 'সাইরেন থেমেছে।'));
  }

  // ---------- The regular check ----------
  let busy = false, forceId = new URLSearchParams(location.search).get('sos');
  async function check() {
    if (busy || document.hidden) return; busy = true;
    try {
      if (mine && mine.expiresAt <= Date.now()) { mine = null; put('mine', null); }
      if (pending) await trySend();
      else if (mine && Date.now() - mine.at > RERAISE_MS && siren) {   // drifting boat: keep the location fresh while the siren is on
        const p = await freshPosition(5000);
        if (p) try { const r = await api('/api/sos', { deviceId, ...p }); mine = { ...mine, at: Date.now(), expiresAt: r.expiresAt }; put('mine', mine); } catch { }
      }
      await register(false);
      const p = position();
      if (p && navigator.onLine !== false) {
        const r = await api('/api/sos/near?lat=' + p.lat + '&lon=' + p.lon + '&device=' + encodeURIComponent(deviceId));
        if (r.mine) { mine = { ...(mine || {}), id: r.mine.id, expiresAt: r.mine.expiresAt, at: mine?.at || Date.now() }; put('mine', mine); }
        else if (mine && !pending) { mine = null; put('mine', null); }
        const fresh = r.alerts.find(a => a.id === forceId) || r.alerts.find(a => !handled.has(a.id));
        forceId = null;
        if (fresh) showIncoming(fresh);
      }
    } catch { /* offline: next time */ } finally { busy = false; renderMine(); }
  }

  // An alert pushed while the app is open arrives from the service worker.
  if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', e => {
    const a = e.data && e.data.type === 'sos' ? e.data : null;
    if (a && !handled.has(a.id)) showIncoming({ ...a, distanceKm: Number(a.distanceKm), bearing: Number(a.bearing), createdAt: Number(a.createdAt) });
  });
  // Browsers keep sound off until the page is touched once: resume it on the first touch.
  document.addEventListener('pointerdown', () => unlockAudio(), { once: true, capture: true });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { check(); renderAlerts(); } });
  addEventListener('online', check);
  addEventListener('jb-sos-change', () => setTimeout(check, busy ? 1500 : 0));   // free plan: a new SOS arrived in real time
  setInterval(check, POLL_MS);
  setInterval(renderAlerts, 60000);

  window.SOSNet = { send, imSafe, enableAlerts, onSirenStopped, check, deviceId, renderAlerts,
    /** Called by the Android app when a Firebase alert arrives while the app is open. */
    onNativeAlert(json) { try { const a = typeof json === 'string' ? JSON.parse(json) : json; if (a && a.id && !handled.has(a.id)) showIncoming({ ...a, distanceKm: Number(a.distanceKm), bearing: Number(a.bearing), createdAt: Number(a.createdAt), kinds: typeof a.kinds === 'string' ? JSON.parse(a.kinds) : a.kinds }); } catch { } },
    onNativeToken() { register(true).then(renderAlerts); } };

  if (new URLSearchParams(location.search).get('page') === 'sos') show('sos');
  renderMine(); renderAlerts(); setTimeout(check, 1500);
})();
