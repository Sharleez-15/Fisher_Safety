'use strict';
/**
 * Nearby SOS: when a fisherman holds SOS, every other জেলে বার্তা phone within RADIUS_KM sounds its siren.
 *
 * - Phones register their last location (and, if allowed, a push address) with POST /api/devices.
 * - raise() stores the alert and pushes it to registered phones in the sender's geohash cell and the 8 around it,
 *   keeping only those within the radius. Phones that have the app open also poll near() every few seconds,
 *   so the alarm reaches them even without push.
 * - Device ids are random secrets kept on the phone; they are never returned to other phones.
 * The store is in memory for a local server and Firestore in the cloud (see firestore-store.js).
 */
const { geohash, nearbyCells, distanceKm, bearingDeg, validPoint } = require('./geo');

const RADIUS_KM = 10;
const ALERT_TTL_MS = 30 * 60 * 1000;          // an SOS stays active for 30 minutes unless cancelled or renewed
const DEVICE_FRESH_MS = 7 * 24 * 3600 * 1000; // a phone not seen for a week is not alerted (its location is too old)
const RENOTIFY_MS = 2 * 60 * 1000;            // holding SOS again re-pushes at most every 2 minutes
const KINDS = ['food', 'water', 'pirates', 'engine', 'injured', 'lost', 'weather', 'other'];
const httpError = (message, status) => Object.assign(new Error(message), { status });
const validId = id => typeof id === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(id);
const round = (n, d = 5) => Math.round(n * 10 ** d) / 10 ** d;

function memoryStore() {
  const devices = new Map(), alerts = new Map();
  return {
    kind: 'memory',
    async saveDevice(d) { devices.set(d.id, { ...d }); },
    async getDevice(id) { return devices.get(id) || null; },
    async deleteDevice(id) { devices.delete(id); },
    async devicesIn(cells) { const set = new Set(cells); return [...devices.values()].filter(d => set.has(d.gh4)); },
    async saveAlert(a) { alerts.set(a.id, { ...a }); },
    async getAlert(id) { return alerts.get(id) || null; },
    async activeAlerts(now) {
      for (const [id, a] of alerts) if (a.expiresAt < now - 3600 * 1000) alerts.delete(id);
      return [...alerts.values()].filter(a => a.active && a.expiresAt > now);
    }
  };
}

/** Checks a push address from the phone: a Web Push subscription or a Firebase Cloud Messaging token. */
function cleanPush(p) {
  if (!p || typeof p !== 'object') return null;
  if (p.type === 'fcm' && typeof p.token === 'string' && p.token.length > 20 && p.token.length < 4096) return { type: 'fcm', token: p.token };
  const s = p.subscription;
  if (p.type === 'web' && s && typeof s.endpoint === 'string' && /^https:\/\//.test(s.endpoint) && s.endpoint.length < 2048
    && s.keys && typeof s.keys.p256dh === 'string' && typeof s.keys.auth === 'string' && s.keys.p256dh.length < 200 && s.keys.auth.length < 100)
    return { type: 'web', subscription: { endpoint: s.endpoint, keys: { p256dh: s.keys.p256dh, auth: s.keys.auth } } };
  return null;
}

function createSos({ store = memoryStore(), notify = async () => false, clock = () => Date.now(),
  idGen = () => require('crypto').randomBytes(9).toString('base64url'), radiusKm = RADIUS_KM } = {}) {

  const point = (lat, lon) => {
    const given = v => (typeof v === 'number' || (typeof v === 'string' && v.trim() !== ''));
    if (!given(lat) || !given(lon)) throw httpError('Valid latitude and longitude are required.', 400);
    lat = Number(lat); lon = Number(lon);
    if (!validPoint(lat, lon)) throw httpError('Valid latitude and longitude are required.', 400);
    return { lat: round(lat), lon: round(lon) };
  };
  const device = id => { if (!validId(id)) throw httpError('A valid device id is required.', 400); return id; };

  /** Saves where a phone is (and how to push to it). Keeps the old push address if none is sent. */
  async function register({ deviceId, lat, lon, push }) {
    const id = device(deviceId), p = point(lat, lon);
    const old = await store.getDevice(id);
    const clean = push === null ? null : (cleanPush(push) || old?.push || null);
    await store.saveDevice({ id, ...p, gh4: geohash(p.lat, p.lon, 4), push: clean, updatedAt: clock() });
    return { ok: true, push: Boolean(clean) };
  }

  const publicAlert = (a, from) => {
    const out = { id: a.id, lat: a.lat, lon: a.lon, kinds: a.kinds, note: a.note || '', createdAt: a.createdAt, expiresAt: a.expiresAt };
    if (from) { out.distanceKm = Math.round(distanceKm(from, a) * 10) / 10; out.bearing = bearingDeg(from, a); }
    return out;
  };

  /** Starts (or renews) this phone's SOS and alerts phones nearby. Returns how many were reached by push. */
  async function raise({ deviceId, lat, lon, kinds, note }) {
    const id = device(deviceId), p = point(lat, lon), now = clock();
    const k = [...new Set((Array.isArray(kinds) ? kinds : []).filter(x => KINDS.includes(x)))];
    const n = typeof note === 'string' ? note.replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, 80) : '';
    const mine = (await store.activeAlerts(now)).find(a => a.deviceId === id);
    const alert = {
      ...(mine || { id: idGen(), createdAt: now, notifiedAt: 0 }), deviceId: id, ...p, gh4: geohash(p.lat, p.lon, 4),
      kinds: k, note: n, active: true, expiresAt: now + ALERT_TTL_MS
    };
    const renotify = now - alert.notifiedAt >= RENOTIFY_MS;
    if (renotify) alert.notifiedAt = now;
    await store.saveAlert(alert);
    const old = await store.getDevice(id);
    await store.saveDevice({ id, ...p, gh4: alert.gh4, push: old?.push || null, updatedAt: now });

    const cells = nearbyCells(p.lat, p.lon, 4);
    const nearby = (await store.devicesIn(cells)).filter(d => d.id !== id && now - d.updatedAt < DEVICE_FRESH_MS && distanceKm(p, d) <= radiusKm);
    let pushed = 0;
    if (renotify) {
      const results = await Promise.allSettled(nearby.filter(d => d.push).map(async d => {
        const r = await notify(d.push, { type: 'sos', ...publicAlert(alert, d) });
        if (r === 'gone') await store.saveDevice({ ...d, push: null });   // the phone unsubscribed: stop pushing to it
        return r === true;
      }));
      pushed = results.filter(r => r.status === 'fulfilled' && r.value).length;
    }
    return { id: alert.id, nearby: nearby.length, pushed, radiusKm, expiresAt: alert.expiresAt, renewed: Boolean(mine) };
  }

  /** Ends this phone's SOS ("I am safe"). Only the phone that raised it can end it. */
  async function cancel({ deviceId, id }) {
    device(deviceId);
    const a = typeof id === 'string' ? await store.getAlert(id) : null;
    if (!a || a.deviceId !== deviceId) throw httpError('No such SOS for this phone.', 404);
    await store.saveAlert({ ...a, active: false, cancelledAt: clock() });
    return { ok: true };
  }

  /** Active SOS alerts from other phones within the radius, nearest first. */
  async function near({ lat, lon, deviceId }) {
    const p = point(lat, lon), now = clock(), me = validId(deviceId) ? deviceId : null;
    const cells = new Set(nearbyCells(p.lat, p.lon, 4));
    return (await store.activeAlerts(now))
      .filter(a => a.deviceId !== me && cells.has(a.gh4) && distanceKm(p, a) <= radiusKm)
      .map(a => publicAlert(a, p))
      .sort((a, b) => a.distanceKm - b.distanceKm)
      .slice(0, 20);
  }

  /** This phone's own active SOS, if any (so a reload can show "SOS is on"). */
  async function mine(deviceId) {
    if (!validId(deviceId)) return null;
    const a = (await store.activeAlerts(clock())).find(x => x.deviceId === deviceId);
    return a ? publicAlert(a) : null;
  }

  return { register, raise, cancel, near, mine, radiusKm, store };
}

module.exports = { createSos, memoryStore, cleanPush, KINDS, RADIUS_KM, ALERT_TTL_MS };
