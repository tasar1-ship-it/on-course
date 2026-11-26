// Run: cd functions && npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateVAPIDKeys, generateRequestDetails, sendNotification } from 'web-push';
import https from 'node:https';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { instant, localDate, occurs, dueReminders, message } from '../due.js';
import { runOnce } from '../run.js';

const MAD = 'Europe/Madrid';
const at = (s) => Date.parse(s);   // ISO with offset
const MIN = 60000;

test('instant: winter, summer and both clock-change days in Madrid', () => {
  assert.equal(instant('2026-11-26', '17:30', MAD), at('2026-11-26T17:30:00+01:00'));
  assert.equal(instant('2026-07-01', '17:30', MAD), at('2026-07-01T17:30:00+02:00'));
  assert.equal(instant('2026-03-29', '10:00', MAD), at('2026-03-29T10:00:00+02:00'));   // clocks went forward at 02:00
  assert.equal(instant('2026-10-25', '10:00', MAD), at('2026-10-25T10:00:00+01:00'));   // clocks went back at 03:00
  assert.equal(instant('2026-11-26', '17:30', 'Europe/London'), at('2026-11-26T17:30:00+00:00'));
});

test('localDate in the device zone, with day shifts across a month end', () => {
  assert.equal(localDate(at('2026-11-30T23:30:00Z'), MAD), '2026-12-01');
  assert.equal(localDate(at('2026-11-30T23:30:00Z'), 'Europe/London'), '2026-11-30');
  assert.equal(localDate(at('2026-11-30T12:00:00Z'), MAD, 1), '2026-12-01');
  assert.equal(localDate(at('2026-12-01T12:00:00Z'), MAD, -1), '2026-11-30');
});

test('occurs: weekly repeats from their start week, single dates, and Firebase object shapes', () => {
  const rep = { weekdays: [0, 3], from: '2026-11-23' };                 // Mon and Thu
  assert.ok(occurs(rep, '2026-11-26'));                                  // Thursday
  assert.ok(!occurs(rep, '2026-11-25'));
  assert.ok(!occurs(rep, '2026-11-19'));                                 // before the start week
  assert.ok(occurs({ weekdays: { 0: 0, 1: 3 }, from: '2026-11-23' }, '2026-11-30'));
  assert.ok(occurs({ dates: { 0: '2026-11-27' } }, '2026-11-27'));
  assert.ok(!occurs({ dates: ['2026-11-27'] }, '2026-11-28'));
});

const LIST = {
  tasks: {
    hw: { title: 'Homework session', cat: 'school', time: '17:30', weekdays: [0, 1, 2, 3], from: '2026-11-23' },
    late: { title: 'Pack bag', cat: 'school', time: '00:30', dates: ['2026-11-27'] },
    notime: { title: 'Tidy desk', cat: 'other', time: '', dates: ['2026-11-26'] },
    ex: { title: 'Example', cat: 'other', time: '17:30', dates: ['2026-11-26'], ex: true }
  }
};

test('two reminders: 1 hour before and on time, nothing else in between', () => {
  const b = dueReminders(LIST, MAD, at('2026-11-26T16:30:00+01:00'));
  assert.deepEqual(b.map(r => r.key), ['hw_2026-11-26_1730_b']);
  assert.deepEqual(dueReminders(LIST, MAD, at('2026-11-26T16:31:00+01:00'), { 'hw_2026-11-26_1730_b': 1 }), []);
  assert.deepEqual(dueReminders(LIST, MAD, at('2026-11-26T17:00:00+01:00'), { 'hw_2026-11-26_1730_b': 1 }), []);
  const t = dueReminders(LIST, MAD, at('2026-11-26T17:30:00+01:00'), { 'hw_2026-11-26_1730_b': 1 });
  assert.deepEqual(t.map(r => r.key), ['hw_2026-11-26_1730_t']);
  assert.equal(message(t[0]).title, 'Now: Homework session');
  assert.equal(message(b[0]).title, 'In 1 hour: Homework session');
  assert.equal(message(b[0]).tag, message(t[0]).tag);
});

test('no reminders without a time, for examples, or on days the task does not occur', () => {
  const all = [];
  for (let m = at('2026-11-26T00:00:00+01:00'); m < at('2026-11-27T00:00:00+01:00'); m += MIN) all.push(...dueReminders(LIST, MAD, m, {}));
  const keys = new Set(all.map(r => r.key));
  assert.ok(!all.some(r => r.id === 'notime' || r.id === 'ex'));
  assert.ok(keys.has('late_2026-11-27_0030_b'));                              // 23:30 the evening before
  assert.ok(!dueReminders(LIST, MAD, at('2026-11-27T17:30:00+01:00'), {}).some(r => r.id === 'hw'));   // Friday
});

test('the 00:30 task: 1-hour reminder at 23:30 the evening before, on time at 00:30', () => {
  assert.deepEqual(dueReminders(LIST, MAD, at('2026-11-26T23:30:00+01:00')).map(r => r.key), ['late_2026-11-27_0030_b']);
  assert.deepEqual(dueReminders(LIST, MAD, at('2026-11-27T00:30:00+01:00'), { 'late_2026-11-27_0030_b': 1 }).map(r => r.key), ['late_2026-11-27_0030_t']);
});

test('ticked or tidied days get no reminder', () => {
  const l = Object.assign({}, LIST, { done: { hw: { '2026-11-26': true } } });
  assert.deepEqual(dueReminders(l, MAD, at('2026-11-26T17:30:00+01:00')), []);
  const a = Object.assign({}, LIST, { arch: { hw: { '2026-11-26': true } } });
  assert.deepEqual(dueReminders(a, MAD, at('2026-11-26T16:30:00+01:00')), []);
});

test('a missed minute is caught up within 10 minutes, not later', () => {
  assert.equal(dueReminders(LIST, MAD, at('2026-11-26T17:39:00+01:00'), { 'hw_2026-11-26_1730_b': 1 }).length, 1);
  assert.equal(dueReminders(LIST, MAD, at('2026-11-26T17:41:00+01:00'), { 'hw_2026-11-26_1730_b': 1 }).length, 0);
});

test('a task added 20 minutes before its time gets only the on-time reminder', () => {
  const l = { tasks: { q: { title: 'Quick', cat: 'other', time: '17:30', dates: ['2026-11-26'] } } };
  assert.deepEqual(dueReminders(l, MAD, at('2026-11-26T17:10:00+01:00')), []);   // the 16:30 one is too late to send
  assert.deepEqual(dueReminders(l, MAD, at('2026-11-26T17:30:00+01:00')).map(r => r.kind), ['t']);
});

test('clock-change days: right instants, and every reminder exactly once over the day', () => {
  for (const ds of ['2026-03-29', '2026-10-25']) {
    const l = { tasks: { d: { title: 'Day task', cat: 'other', time: '10:00', dates: [ds] } } };
    const sent = {}, hits = [];
    const start = instant(ds, '00:00', MAD) - 2 * 3600000, end = instant(ds, '23:59', MAD);
    for (let m = start; m < end; m += MIN) for (const r of dueReminders(l, MAD, m, sent)) { sent[r.key] = m; hits.push([r.kind, m]); }
    assert.deepEqual(hits, [['b', instant(ds, '10:00', MAD) - 3600000], ['t', instant(ds, '10:00', MAD)]]);
  }
});

test('a task whose time is changed after a reminder went out gets reminders at the new time', () => {
  const l = { tasks: { hw: Object.assign({}, LIST.tasks.hw, { time: '18:00' }) } };
  const sent = { 'hw_2026-11-26_1730_b': 1 };                            // the 16:30 reminder for the old 17:30
  assert.deepEqual(dueReminders(l, MAD, at('2026-11-26T17:00:00+01:00'), sent).map(r => r.key), ['hw_2026-11-26_1800_b']);
});

test('a bad time zone gives no reminders instead of a crash', () => {
  assert.deepEqual(dueReminders(LIST, 'Not/AZone', Date.now()), []);
});

// Stand-in database for runOnce.
function fakeDb(data) {
  const db = {
    data, updates: [],
    get: async p => p.split('/').reduce((o, k) => (o == null ? o : o[k]), db.data),
    update: async u => {
      db.updates.push(u);
      const ks = Object.keys(u);
      for (const k of ks) if (ks.some(o => o !== k && o.startsWith(k + '/'))) throw new Error('parent and child in one update: ' + k);
      for (const [p, v] of Object.entries(u)) {
        const a = p.split('/'), last = a.pop(); let o = db.data;
        for (const k of a) o = o[k] = o[k] || {};
        if (v === null) delete o[last]; else o[last] = v;
      }
    }
  };
  return db;
}
const KEY = 'K'.repeat(24);
const SUB = { endpoint: 'https://push.example/abc', keys: { p256dh: 'x', auth: 'y' }, tz: MAD, at: 1 };

test('runOnce sends once to each device, records it, and does not send twice', async () => {
  const db = fakeDb({ oncourse: { [KEY]: Object.assign({}, LIST, { push: { phone: SUB, ipad: Object.assign({}, SUB, { endpoint: 'https://push.example/def' }) } }) } });
  const got = [];
  const send = async (s, p) => { got.push([s.endpoint, JSON.parse(p).title]); };
  const now = at('2026-11-26T16:30:00+01:00');
  assert.deepEqual(await runOnce(db, send, now), { sent: 2, failed: 0, removed: 0 });
  assert.deepEqual(got.sort(), [['https://push.example/abc', 'In 1 hour: Homework session'], ['https://push.example/def', 'In 1 hour: Homework session']]);
  assert.equal(db.data.oncourse[KEY].sent.phone['hw_2026-11-26_1730_b'], now);
  assert.deepEqual(await runOnce(db, send, now + MIN), { sent: 0, failed: 0, removed: 0 });
  assert.equal(got.length, 2);
});

test('runOnce removes a device whose subscription is gone (410), and keeps trying after other errors', async () => {
  const db = fakeDb({ oncourse: { [KEY]: Object.assign({}, LIST, { push: { phone: SUB }, sent: { phone: { 'old_2026-11-01_t': 1 } } }) } });
  const now = at('2026-11-26T16:30:00+01:00');
  assert.deepEqual(await runOnce(db, async () => { throw { statusCode: 500 }; }, now), { sent: 0, failed: 1, removed: 0 });
  assert.equal(db.data.oncourse[KEY].sent.phone['old_2026-11-01_t'], undefined);   // older than 3 days: tidied
  assert.deepEqual(await runOnce(db, async () => { throw { statusCode: 410 }; }, now + MIN), { sent: 0, failed: 0, removed: 1 });
  assert.equal((db.data.oncourse[KEY].push || {}).phone, undefined);   // Firebase also drops the empty parent
});

test('a real web push request can be built with a VAPID key pair (made inside the test, thrown away)', () => {
  const v = generateVAPIDKeys();
  // A browser-style subscription key pair for the receiving end.
  const ecdh = (await_import_crypto()).createECDH('prime256v1'); ecdh.generateKeys();
  const sub = { endpoint: 'https://web.push.apple.com/abc', keys: { p256dh: ecdh.getPublicKey('base64url'), auth: Buffer.from('0123456789abcdef').toString('base64url') } };
  const r = generateRequestDetails(sub, JSON.stringify(message({ kind: 't', id: 'a', ds: '2026-11-26', title: 'T', time: '17:30' })),
    { vapidDetails: { subject: 'https://tasar1-ship-it.github.io/on-course/', publicKey: v.publicKey, privateKey: v.privateKey }, TTL: 1800, urgency: 'high' });
  assert.equal(r.method, 'POST');
  assert.equal(r.endpoint, sub.endpoint);
  assert.match(r.headers.Authorization, /^vapid t=/);
  assert.ok(r.body.length > 0);
});
import * as nodeCrypto from 'node:crypto';

// The send path index.js uses, against a local push service: success, and a 410 that carries its status code.
test('sendNotification reaches a push service and reports a gone subscription as statusCode 410', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oc-push-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
    '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem')], { stdio: 'ignore' });
  const seen = [];
  const server = https.createServer({ key: readFileSync(join(dir, 'k.pem')), cert: readFileSync(join(dir, 'c.pem')) }, (req, res) => {
    let n = 0; req.on('data', c => { n += c.length; });
    req.on('end', () => { seen.push({ url: req.url, auth: req.headers.authorization, enc: req.headers['content-encoding'], ttl: req.headers.ttl, n });
      res.writeHead(req.url === '/gone' ? 410 : 201); res.end(); });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'https://127.0.0.1:' + server.address().port;
  const v = generateVAPIDKeys(), ecdh = nodeCrypto.createECDH('prime256v1'); ecdh.generateKeys();
  const keys = { p256dh: ecdh.getPublicKey('base64url'), auth: nodeCrypto.randomBytes(16).toString('base64url') };
  const opts = { vapidDetails: { subject: 'https://tasar1-ship-it.github.io/on-course/', publicKey: v.publicKey, privateKey: v.privateKey }, TTL: 1800, urgency: 'high' };
  const prev = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';   // self-signed certificate, this test only
  try {
    const res = await sendNotification({ endpoint: base + '/ok', keys }, JSON.stringify({ title: 'Now: T', body: 'b', tag: 'x' }), opts);
    assert.equal(res.statusCode, 201);
    assert.match(seen[0].auth, /^vapid t=.+, k=/);
    assert.equal(seen[0].enc, 'aes128gcm');
    assert.equal(seen[0].ttl, '1800');
    assert.ok(seen[0].n > 0);
    await assert.rejects(sendNotification({ endpoint: base + '/gone', keys }, 'x', opts), e => e.statusCode === 410);
  } finally {
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = prev === undefined ? '1' : prev;
    server.close();
  }
});
function await_import_crypto() { return nodeCrypto; }
