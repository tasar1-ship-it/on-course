// Reminders test (version 0.6): the Reminders block in Sync, turning reminders on and off against the real
// database rules (stand-in Firebase SDK, stand-in push subscription), and the service worker's push handler.
// Run:  NODE_PATH=../../commitment-board/tools/node_modules node reminders-test.js
// Chromium only (Playwright's WebKit has no service workers). Real push delivery to an iPhone is not tested here.
var http = require('http'), fs = require('fs'), path = require('path');
var targaryen = require('targaryen');
var chromium = require('playwright').chromium;
var SITE = path.join(__dirname, '..'), SHOTS = path.join(__dirname, 'shots');
var rules = JSON.parse(fs.readFileSync(path.join(SITE, 'database.rules.json'), 'utf8'));
var MOCK = fs.readFileSync(path.join(__dirname, 'mock-firebase.js'), 'utf8');
var db = targaryen.database(rules, {}, Date.now()), pages = [], results = [], offline = false;
var TEST_KEY = Buffer.alloc(65, 4).toString('base64url');   // shaped like a public key, not a real one
function ok(label, cond, detail) { results.push({ label: label, ok: !!cond, detail: detail }); }
function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
async function until(fn, ms) { var t = Date.now(); while (Date.now() - t < (ms || 5000)) { if (await fn()) { return true; } await wait(80); } return false; }
function rtdb(uid, kind, p, value) {
  if (offline) { return new Promise(function () {}); }   // like Firebase offline: the call never answers
  var actor = db.as({ uid: uid }), res;
  if (kind === 'get') { res = actor.read('/' + p); return res.allowed ? { ok: true, value: db.snapshot('/' + p).val() } : { ok: false }; }
  res = kind === 'update' ? actor.update('/' + p, value) : actor.write('/' + p, value);
  if (!res.allowed) { return { ok: false }; }
  db = res.newDatabase;
  pages.forEach(function (pg) { pg.evaluate(function () { if (window.__rtdbChanged) { window.__rtdbChanged(); } }).catch(function () {}); });
  return { ok: true };
}
// A push subscription that never reaches a real push service.
var FAKE_PUSH = '(' + function () {
  var current = null;
  // Headless Chromium reports notifications as blocked, so the permission is played by the test: __answer is what the prompt returns.
  window.__perm = localStorage.getItem('test-perm') || 'default'; window.__answer = 'granted';
  Object.defineProperty(Notification, 'permission', { configurable: true, get: function () { return window.__perm; } });
  Notification.requestPermission = function () { window.__perm = window.__answer; localStorage.setItem('test-perm', window.__answer); return Promise.resolve(window.__answer); };
  function Sub() { this.endpoint = 'https://web.push.apple.com/test-endpoint'; }
  Sub.prototype.toJSON = function () { return { endpoint: this.endpoint, keys: { p256dh: 'BPtestp256dh', auth: 'testauth' } }; };
  Sub.prototype.unsubscribe = function () { current = null; localStorage.removeItem('test-sub'); window.__unsubscribed = true; return Promise.resolve(true); };
  PushManager.prototype.subscribe = function (o) { window.__subOpts = { uvo: o.userVisibleOnly, keyLen: o.applicationServerKey.length }; current = new Sub(); localStorage.setItem('test-sub', '1'); return Promise.resolve(current); };
  if (localStorage.getItem('test-sub')) { current = new Sub(); }   // a real subscription outlives a reload
  PushManager.prototype.getSubscription = function () { return Promise.resolve(current); };
} + ')();';

(async function () {
  if (!fs.existsSync(SHOTS)) { fs.mkdirSync(SHOTS, { recursive: true }); }
  var server = http.createServer(function (req, res) {
    var f = req.url.split('?')[0]; if (f === '/') { f = '/index.html'; }
    var full = path.join(SITE, f);
    if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) { res.writeHead(404); res.end('no'); return; }
    var body = fs.readFileSync(full);
    if (f === '/index.html' && process.env.KEY !== 'none') { body = String(body).replace(/const VAPID_PUBLIC = '[^']*';/, "const VAPID_PUBLIC = '" + TEST_KEY + "';"); }
    res.writeHead(200, { 'Content-Type': /\.html$/.test(f) ? 'text/html; charset=utf-8' : /\.js$/.test(f) ? 'application/javascript' : /\.png$/.test(f) ? 'image/png' : 'application/json' });
    res.end(body);
  });
  await new Promise(function (r) { server.listen(0, '127.0.0.1', r); });
  var BASE = 'http://127.0.0.1:' + server.address().port + '/';
  var browser = await chromium.launch(), errs = [];
  var ctx = await browser.newContext({ viewport: { width: 375, height: 812 } });
  await ctx.addInitScript('window.__uid = "uR";');
  await ctx.grantPermissions(['notifications']);
  await ctx.addInitScript(FAKE_PUSH);
  await ctx.exposeFunction('__rtdb', rtdb);
  await ctx.route('**/firebase-app-compat.js', function (r) { r.fulfill({ contentType: 'application/javascript', body: MOCK }); });
  await ctx.route('**/firebase-auth-compat.js', function (r) { r.fulfill({ contentType: 'application/javascript', body: '' }); });
  await ctx.route('**/firebase-database-compat.js', function (r) { r.fulfill({ contentType: 'application/javascript', body: '' }); });
  var pg = await ctx.newPage(); pages.push(pg);
  pg.on('pageerror', function (e) { errs.push('pageerror ' + e.message); });
  pg.on('console', function (m) { if (m.type() === 'error') { errs.push('console ' + m.text()); } });

  await pg.goto(BASE); await pg.waitForSelector('.task');
  ok('task sheet says what a time does', /1 hour before and on time/.test(await pg.evaluate(function () { return document.getElementById('time-note').textContent; })));

  /* Not synced: no reminders block (reminders need the online list) */
  await pg.click('#syncbtn');
  ok('not synced: no Reminders block yet', (await pg.$$('#rem-block')).length === 0);

  /* Set up sync as the first device */
  await pg.fill('#cfg-text', 'const firebaseConfig = { apiKey: "test", authDomain: "x", databaseURL: "https://x.europe-west1.firebasedatabase.app", projectId: "x", appId: "1" };');
  await pg.click('[data-action="sync-start"]');
  ok('synced', await until(async function () { return (await pg.getAttribute('#syncbtn', 'data-s')) === 'ok'; }));
  var key = await pg.evaluate(function () { return JSON.parse(localStorage.getItem('oncourse-key')); });
  ok('synced: Reminders block offers Turn on', await until(async function () { return (await pg.$$('[data-action="rem-on"]')).length === 1; }));
  await pg.screenshot({ path: path.join(SHOTS, 'r1-reminders-off.png'), fullPage: false });

  /* Permission refused */
  await pg.evaluate(function () { window.__answer = 'default'; });
  await pg.click('[data-action="rem-on"]');
  ok('prompt dismissed: says so, nothing stored', await until(async function () { return /No answer, so reminders stay off/.test(await pg.textContent('#rem-block')); }) && !(db.snapshot('/oncourse/' + key + '/push').val()));

  /* Permission granted */
  await pg.evaluate(function () { window.__answer = 'granted'; });
  await pg.click('[data-action="rem-on"]');
  ok('turned on: block says On and offers Turn off', await until(async function () { return (await pg.$$('[data-action="rem-off"]')).length === 1; }) && /On\./.test(await pg.textContent('#rem-block')));
  var push = db.snapshot('/oncourse/' + key + '/push').val() || {}, dev = Object.keys(push)[0], rec = push[dev] || {};
  ok('turned on: subscription saved online with this device\'s time zone', Object.keys(push).length === 1 && rec.endpoint === 'https://web.push.apple.com/test-endpoint' && rec.keys && rec.keys.auth === 'testauth' && typeof rec.tz === 'string' && rec.tz.length > 0, JSON.stringify(rec));
  var so = await pg.evaluate(function () { return window.__subOpts; });
  ok('subscribe asks for visible notifications only, with the 65-byte public key', so && so.uvo === true && so.keyLen === 65, JSON.stringify(so));
  await pg.screenshot({ path: path.join(SHOTS, 'r2-reminders-on.png'), fullPage: false });

  /* The rules */
  var probe = function (p, v) { return pg.evaluate(function (a) { return window.firebase.database().ref(a.p).set(a.v).then(function () { return 'ALLOWED'; }, function (e) { return e.code; }); }, { p: p, v: v }); };
  ok('rules: a subscription without keys is refused', (await probe('oncourse/' + key + '/push/x', { endpoint: 'https://a', tz: 'Europe/Madrid' })) === 'PERMISSION_DENIED');
  ok('rules: a subscription to a non-https address is refused', (await probe('oncourse/' + key + '/push/x', { endpoint: 'http://a', keys: { p256dh: 'a', auth: 'b' }, tz: 'Europe/Madrid' })) === 'PERMISSION_DENIED');

  /* Reopen: the subscription is refreshed, stays on */
  await pg.reload(); await pg.waitForSelector('.task');
  await until(async function () { return (await pg.getAttribute('#syncbtn', 'data-s')) === 'ok'; });
  var rec2 = (db.snapshot('/oncourse/' + key + '/push').val() || {})[dev] || {};
  ok('reopening refreshes the record and keeps reminders on', rec2.at >= rec.at && await pg.evaluate(function () { return !!localStorage.getItem('oncourse-rem'); }));

  /* The service worker shows a reminder and replaces the 1-hour one with the on-time one */
  await pg.evaluate(function () { return navigator.serviceWorker.ready; });
  var sw = ctx.serviceWorkers()[0];
  // Headless Chromium refuses to draw notifications, so showNotification is recorded instead of drawn.
  var shown = await sw.evaluate(async function () {
    var got = [];
    self.registration.showNotification = function (title, o) { got.push(title + '|' + o.tag + '|' + o.body); return Promise.resolve(); };
    function push(d) { self.dispatchEvent(new PushEvent('push', { data: typeof d === 'string' ? d : JSON.stringify(d) })); }
    push({ title: 'In 1 hour: Homework session', body: 'At 17:30. Tap to open On Course.', tag: 'hw_2026-11-26' });
    push({ title: 'Now: Homework session', body: 'It is 17:30.', tag: 'hw_2026-11-26' });
    push('not json');
    await new Promise(function (r) { setTimeout(r, 300); });
    return got;
  });
  ok('service worker: both reminders shown, with one tag so the on-time one replaces the 1-hour one',
    shown[0] === 'In 1 hour: Homework session|hw_2026-11-26|At 17:30. Tap to open On Course.' && shown[1] === 'Now: Homework session|hw_2026-11-26|It is 17:30.', shown.join(', '));
  ok('service worker: an unreadable push still shows a notification (iOS requires one per push)', shown[2] === 'On Course|on-course|You have a task coming up.', shown.join(', '));

  /* Turn off */
  await pg.click('#syncbtn');
  await pg.click('[data-action="rem-off"]');
  ok('turned off: record removed online and the subscription dropped', await until(async function () { return !db.snapshot('/oncourse/' + key + '/push').val() && (await pg.evaluate(function () { return !!window.__unsubscribed; })); }));
  ok('turned off: Turn on is offered again', await until(async function () { return (await pg.$$('[data-action="rem-on"]')).length === 1; }));

  /* Offline: Turn off and Disconnect still finish, and the device is unsubscribed at once */
  await pg.click('[data-action="rem-on"]');
  await until(async function () { return (await pg.$$('[data-action="rem-off"]')).length === 1; });
  await pg.evaluate(function () { window.__unsubscribed = false; });
  offline = true;
  var t0 = Date.now(); await pg.click('[data-action="rem-off"]');
  ok('offline: Turn off finishes within 3 seconds and unsubscribes', await until(async function () { return (await pg.$$('[data-action="rem-on"]')).length === 1; }, 4000) && Date.now() - t0 < 3500 && await pg.evaluate(function () { return window.__unsubscribed; }), (Date.now() - t0) + ' ms');
  offline = false;
  await pg.click('[data-action="rem-on"]');
  await until(async function () { return (await pg.$$('[data-action="rem-off"]')).length === 1; });
  offline = true;
  await pg.click('[data-action="sync-disconnect"]'); await pg.click('[data-action="sync-disconnect"]');
  ok('offline: Disconnect still finishes and unsubscribes', await until(async function () { return pg.evaluate(function () { return !localStorage.getItem('oncourse-key') && !localStorage.getItem('test-sub'); }).catch(function () { return false; }); }, 6000));
  offline = false;

  ok('no page errors', errs.length === 0, errs.join(' | '));
  await browser.close(); server.close();
  var bad = results.filter(function (r) { return !r.ok; });
  results.forEach(function (r) { console.log((r.ok ? 'PASS ' : 'FAIL ') + r.label + (r.ok || r.detail === undefined ? '' : '  [' + r.detail + ']')); });
  console.log('\n' + (results.length - bad.length) + ' of ' + results.length + ' checks passed (chromium)');
  process.exit(bad.length ? 1 : 0);
})().catch(function (e) { console.error(e); process.exit(2); });
