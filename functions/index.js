// On Course reminders: a scheduled job, every minute, in Belgium (europe-west1) next to the database.
// Needs the Blaze plan and two secrets set before deploy (see REMINDERS.md in this folder):
//   VAPID_PUBLIC and VAPID_PRIVATE  (the public one is also pasted into index.html)
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { defineSecret } from 'firebase-functions/params';
import { logger } from 'firebase-functions';
import { initializeApp } from 'firebase-admin/app';
import { getDatabase } from 'firebase-admin/database';
import { sendNotification } from 'web-push';
import { runOnce } from './run.js';

const VAPID_PUBLIC = defineSecret('VAPID_PUBLIC');
const VAPID_PRIVATE = defineSecret('VAPID_PRIVATE');
const SUBJECT = 'https://tasar1-ship-it.github.io/on-course/';

// Deployed functions get the project's settings, database address included, from FIREBASE_CONFIG.
initializeApp();

export const reminders = onSchedule(
  { schedule: 'every 1 minutes', region: 'europe-west1', timeZone: 'Europe/Madrid', secrets: [VAPID_PUBLIC, VAPID_PRIVATE],
    retryCount: 0, maxInstances: 1, memory: '256MiB', timeoutSeconds: 50 },
  async () => {
    const root = getDatabase().ref();
    const db = {
      get: async p => (await root.child(p).once('value')).val(),
      update: u => root.update(u)
    };
    const opts = { vapidDetails: { subject: SUBJECT, publicKey: VAPID_PUBLIC.value(), privateKey: VAPID_PRIVATE.value() }, TTL: 30 * 60, urgency: 'high' };
    const res = await runOnce(db, (sub, payload) => sendNotification(sub, payload, opts), Date.now(), (...a) => logger.warn(...a));
    if (res.sent || res.failed || res.removed) logger.info('reminders', res);
  }
);
