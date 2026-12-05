'use strict';
/**
 * জেলে বার্তা API on Firebase: the same Express app as server.js (copied into ./lib at deploy time by
 * scripts/build-functions.js), with nearby-SOS data in Firestore and pushes through Web Push and FCM.
 * Firebase Hosting sends /api/** here. Secrets come from Secret Manager, never from the code.
 */
const { onRequest } = require('firebase-functions/v2/https');
const { defineSecret } = require('firebase-functions/params');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { getMessaging } = require('firebase-admin/messaging');

const GEMINI_API_KEY = defineSecret('GEMINI_API_KEY');
const VAPID_PRIVATE_KEY = defineSecret('VAPID_PRIVATE_KEY');
let app = null;

function build() {
  initializeApp();
  const { createApp } = require('./lib/server');
  const { createSos } = require('./lib/sos-service');
  const { createNotifier } = require('./lib/push-service');
  const { firestoreStore } = require('./lib/firestore-store');
  const notifier = createNotifier({ vapidPrivateKey: VAPID_PRIVATE_KEY.value(), messaging: getMessaging() });
  const sos = createSos({ store: firestoreStore(getFirestore()), notify: notifier.notify });
  return createApp({ geminiKey: GEMINI_API_KEY.value(), notifier, sos, trustProxy: true });
}

exports.api = onRequest({
  region: 'asia-south1', secrets: [GEMINI_API_KEY, VAPID_PRIVATE_KEY],
  memory: '512MiB', timeoutSeconds: 60, concurrency: 80, maxInstances: 10, invoker: 'public'
}, (req, res) => {
  if (!app) app = build();
  return app(req, res);
});
