'use strict';
/** Firestore storage for nearby SOS (used by the Cloud Function). Clients never read or write it directly. */
function firestoreStore(db) {
  const devices = db.collection('devices'), alerts = db.collection('alerts');
  const data = snap => (snap.exists ? snap.data() : null);
  return {
    kind: 'firestore',
    async saveDevice(d) { await devices.doc(d.id).set(d); },
    async getDevice(id) { return data(await devices.doc(id).get()); },
    async deleteDevice(id) { await devices.doc(id).delete(); },
    async devicesIn(cells) { return (await devices.where('gh4', 'in', cells.slice(0, 30)).limit(2000).get()).docs.map(d => d.data()); },
    async saveAlert(a) { await alerts.doc(a.id).set(a); },
    async getAlert(id) { return /^[A-Za-z0-9_-]{4,40}$/.test(id) ? data(await alerts.doc(id).get()) : null; },
    async activeAlerts(now) {
      return (await alerts.where('expiresAt', '>', now).limit(500).get()).docs.map(d => d.data()).filter(a => a.active);
    }
  };
}
module.exports = { firestoreStore };
