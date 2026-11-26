// One pass of the reminder job: read every list, send what is due, record it, tidy old records.
// The database and the push sender are passed in, so the tests can use stand-ins.
//
// Data, under oncourse/<list key>/:
//   push/<device id> = {endpoint, keys: {p256dh, auth}, tz, at}   written by the app
//   sent/<device id>/<task id>_<date>_<HHMM>_<b|t> = ms                  written by this job
import { dueReminders, message } from './due.js';

const KEEP = 3 * 24 * 60 * 60 * 1000;   // sent markers older than 3 days are removed

// db: {get(path) -> Promise<value>, update(object of path -> value) -> Promise}
// send(subscription, payloadString) -> Promise; rejects with {statusCode} on failure.
export async function runOnce(db, send, now = Date.now(), log = () => {}) {
  const all = (await db.get('oncourse')) || {};
  const updates = {};
  let sentCount = 0, failed = 0, removed = 0;
  for (const key of Object.keys(all)) {
    const listData = all[key] || {}, push = listData.push || {}, sentAll = listData.sent || {};
    for (const dev of Object.keys(push)) {
      const sub = push[dev];
      if (!sub || !sub.endpoint || !sub.keys) continue;
      const sent = sentAll[dev] || {};
      for (const r of dueReminders(listData, sub.tz, now, sent)) {
        const m = message(r);
        try {
          await send({ endpoint: sub.endpoint, keys: sub.keys }, JSON.stringify(m));
          updates[`oncourse/${key}/sent/${dev}/${r.key}`] = now; sentCount++;
        } catch (e) {
          if (e && (e.statusCode === 404 || e.statusCode === 410)) {   // the device dropped the subscription
            const pre = `oncourse/${key}/sent/${dev}`;
            for (const u of Object.keys(updates)) if (u.startsWith(pre + '/')) delete updates[u];   // no parent and child in one update
            updates[`oncourse/${key}/push/${dev}`] = null;
            updates[pre] = null; removed++;
            break;
          }
          failed++; log('send failed', key.slice(0, 4), dev, e && (e.statusCode || e.message));   // tried again next minute
        }
      }
      for (const k of Object.keys(sent)) if (now - sent[k] > KEEP && !(`oncourse/${key}/sent/${dev}` in updates)) updates[`oncourse/${key}/sent/${dev}/${k}`] = null;
    }
    for (const dev of Object.keys(sentAll)) if (!push[dev]) updates[`oncourse/${key}/sent/${dev}`] = null;   // device gone
  }
  if (Object.keys(updates).length) await db.update(updates);
  return { sent: sentCount, failed, removed };
}
