'use strict';
/**
 * Sends an SOS to a phone that is not looking at the app:
 * - browsers and installed web apps through standard Web Push (VAPID keys from .env / Secret Manager);
 * - the Android app through Firebase Cloud Messaging (high priority data message), when firebase-admin is set up.
 * Returns true when sent, 'gone' when the phone has unsubscribed, false otherwise.
 */
function createNotifier({ vapidPublicKey = process.env.VAPID_PUBLIC_KEY, vapidPrivateKey = process.env.VAPID_PRIVATE_KEY,
  vapidSubject = process.env.VAPID_SUBJECT || 'https://jele-barta.web.app', messaging = null, webpush = null } = {}) {
  const webReady = Boolean(vapidPublicKey && vapidPrivateKey);
  if (webReady && !webpush) webpush = require('web-push');

  async function notify(push, payload) {
    try {
      if (push.type === 'web' && webReady) {
        await webpush.sendNotification(push.subscription, JSON.stringify(payload), {
          vapidDetails: { subject: vapidSubject, publicKey: vapidPublicKey, privateKey: vapidPrivateKey },
          TTL: 30 * 60, urgency: 'high', timeout: 8000
        });
        return true;
      }
      if (push.type === 'fcm' && messaging) {
        const data = Object.fromEntries(Object.entries(payload).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
        await messaging.send({ token: push.token, data, android: { priority: 'high', ttl: 30 * 60 * 1000 } });
        return true;
      }
      return false;
    } catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) return 'gone';
      if (/registration-token-not-registered|invalid-registration-token/.test(e.code || e.errorInfo?.code || '')) return 'gone';
      console.error('SOS push failed:', e.statusCode || e.code || e.message);
      return false;
    }
  }
  return { notify, webPushKey: webReady ? vapidPublicKey : null, fcm: Boolean(messaging) };
}

module.exports = { createNotifier };
