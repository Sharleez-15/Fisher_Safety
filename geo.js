'use strict';
/** Small geo helpers for the nearby-SOS alert: geohash cells, distance and compass bearing. */
const BASE32 = '0123456789bcdefghjkmnpqrstuvwxyz';

/** Geohash of a point. Precision 4 gives cells about 39 × 20 km, so a cell plus its 8 neighbours covers 10 km. */
function geohash(lat, lon, precision = 4) {
  let latR = [-90, 90], lonR = [-180, 180], hash = '', bit = 0, ch = 0, even = true;
  while (hash.length < precision) {
    const r = even ? lonR : latR, v = even ? lon : lat, mid = (r[0] + r[1]) / 2;
    if (v >= mid) { ch = (ch << 1) | 1; r[0] = mid; } else { ch <<= 1; r[1] = mid; }
    even = !even;
    if (++bit === 5) { hash += BASE32[ch]; bit = 0; ch = 0; }
  }
  return hash;
}

/** Bounding box of a geohash cell. */
function bounds(hash) {
  let latR = [-90, 90], lonR = [-180, 180], even = true;
  for (const c of hash) {
    const n = BASE32.indexOf(c);
    for (let b = 4; b >= 0; b--) {
      const r = even ? lonR : latR, mid = (r[0] + r[1]) / 2;
      if ((n >> b) & 1) r[0] = mid; else r[1] = mid;
      even = !even;
    }
  }
  return { lat: latR, lon: lonR };
}

/** The cell of a point and the 8 cells around it (deduplicated near the poles and the date line). */
function nearbyCells(lat, lon, precision = 4) {
  const b = bounds(geohash(lat, lon, precision));
  const dLat = b.lat[1] - b.lat[0], dLon = b.lon[1] - b.lon[0];
  const cLat = (b.lat[0] + b.lat[1]) / 2, cLon = (b.lon[0] + b.lon[1]) / 2;
  const cells = new Set();
  for (const i of [-1, 0, 1]) for (const j of [-1, 0, 1]) {
    const la = Math.max(-89.999, Math.min(89.999, cLat + i * dLat));
    let lo = cLon + j * dLon; if (lo > 180) lo -= 360; if (lo < -180) lo += 360;
    cells.add(geohash(la, lo, precision));
  }
  return [...cells];
}

const rad = d => d * Math.PI / 180;
/** Great-circle distance in km. */
function distanceKm(a, b) {
  const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}
/** Initial compass bearing from a to b, 0–359 degrees. */
function bearingDeg(a, b) {
  const y = Math.sin(rad(b.lon - a.lon)) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lon - a.lon));
  return Math.round((Math.atan2(y, x) * 180 / Math.PI + 360) % 360);
}
const validPoint = (lat, lon) => Number.isFinite(lat) && Number.isFinite(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;

// Works in Node (server) and in the browser (free plan: the phone does it itself).
if (typeof module !== 'undefined' && module.exports) module.exports = { geohash, bounds, nearbyCells, distanceKm, bearingDeg, validPoint };
else globalThis.JBGeo = { geohash, bounds, nearbyCells, distanceKm, bearingDeg, validPoint };
