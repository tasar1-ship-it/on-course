// Two-device test of On Course sync (version 0.2): the real page in two browsers (iPhone and iPad sizes)
// against the real database rules, with a stand-in for the Firebase SDK and an offline switch.
// Run:  NODE_PATH=../../commitment-board/tools/node_modules ENGINE=webkit node e2e.js
// (borrows Playwright 1.63 and targaryen from commitment-board/tools; nothing is downloaded.)
var http = require('http'), fs = require('fs'), path = require('path');
var targaryen = require('targaryen');
var ENGINE = process.env.ENGINE || 'webkit';
var engine = require('playwright')[ENGINE];

var SITE = path.join(__dirname, '..');
var SHOTS = path.join(__dirname, 'shots');
var rules = JSON.parse(fs.readFileSync(path.join(SITE, 'database.rules.json'), 'utf8'));
var MOCK = fs.readFileSync(path.join(__dirname, 'mock-firebase.js'), 'utf8');
var db = targaryen.database(rules, {}, Date.now());
var zlib = require('zlib');
// A PNG made here (no extra packages): w x h, noisy (hard to shrink) or a plain striped page.
function pngBuf(w, h, noisy) {
  var raw = Buffer.alloc((w * 3 + 1) * h), i, x, y, o = 0;
  for (y = 0; y < h; y++) { raw[o++] = 0; for (x = 0; x < w; x++) { var v = noisy ? Math.floor(Math.random() * 256) : (Math.floor(y / 40) % 2 ? 240 : 60); raw[o++] = v; raw[o++] = noisy ? Math.floor(Math.random() * 256) : 90; raw[o++] = noisy ? Math.floor(Math.random() * 256) : 140; } }
  var crcT = []; for (i = 0; i < 256; i++) { var c = i; for (var k = 0; k < 8; k++) { c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; } crcT[i] = c >>> 0; }
  function crc(b) { var c = 0xFFFFFFFF; for (var j = 0; j < b.length; j++) { c = crcT[(c ^ b[j]) & 255] ^ (c >>> 8); } return (c ^ 0xFFFFFFFF) >>> 0; }
  function chunk(t, d) { var l = Buffer.alloc(4); l.writeUInt32BE(d.length); var td = Buffer.concat([Buffer.from(t), d]); var cc = Buffer.alloc(4); cc.writeUInt32BE(crc(td)); return Buffer.concat([l, td, cc]); }
  var ih = Buffer.alloc(13); ih.writeUInt32BE(w, 0); ih.writeUInt32BE(h, 4); ih[8] = 8; ih[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
var pages = [], results = [], offline = {}, held = [];

function rtdbNow(uid, kind, p, value) {
  var actor = db.as({ uid: uid }), res;
  if (kind === 'get') { res = actor.read('/' + p); return res.allowed ? { ok: true, value: db.snapshot('/' + p).val() } : { ok: false }; }
  res = kind === 'update' ? actor.update('/' + p, value) : actor.write('/' + p, value);
  if (!res.allowed) { return { ok: false }; }
  db = res.newDatabase;
  pages.forEach(function (pg) { pg.evaluate(function () { if (window.__rtdbChanged) { window.__rtdbChanged(); } }).catch(function () {}); });
  return { ok: true };
}
// While a device is offline its calls wait, in order, and are answered when it comes back online.
function rtdb(uid, kind, p, value) {
  if (offline[uid]) { return new Promise(function (resolve) { held.push({ uid: uid, a: [uid, kind, p, value], resolve: resolve }); }); }
  return rtdbNow(uid, kind, p, value);
}
function ok(label, cond, detail) { results.push({ label: label, ok: !!cond, detail: detail }); }
function remote(key) { return db.snapshot('/oncourse/' + key).val() || {}; }
function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
async function until(fn, ms) { var t = Date.now(); while (Date.now() - t < (ms || 5000)) { if (await fn()) { return true; } await wait(80); } return false; }

(async function () {
  if (!fs.existsSync(SHOTS)) { fs.mkdirSync(SHOTS, { recursive: true }); }
  var server = http.createServer(function (req, res) {
    var f = req.url.split('?')[0]; if (f === '/') { f = '/index.html'; }
    var full = path.join(SITE, f);
    if (!fs.existsSync(full)) { res.writeHead(404); res.end('no'); return; }
    res.writeHead(200, { 'Content-Type': /\.html$/.test(f) ? 'text/html; charset=utf-8' : /\.js$/.test(f) ? 'application/javascript' : 'application/json' });
    res.end(fs.readFileSync(full));
  });
  await new Promise(function (r) { server.listen(0, '127.0.0.1', r); });
  var BASE = 'http://127.0.0.1:' + server.address().port + '/';
  var browser = await engine.launch();
  var errs = [];
  async function device(uid, viewport) {
    var ctx = await browser.newContext({ viewport: viewport, serviceWorkers: 'block' });   // the offline worker is tested in pwa-test.js
    // Fixed day: the example tasks depend on the weekday, and on some days (Tuesday, Thursday, Saturday) none is left open to tick, so it runs on a Monday.
    await ctx.clock.setFixedTime(new Date(process.env.TODAY || '2026-11-23T16:00:00'));
    await ctx.addInitScript('window.__uid = ' + JSON.stringify(uid) + ';');
    await ctx.addInitScript('Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: function (t) { window.__clip = t; return Promise.resolve(); }, read: function () { if (!window.__clipImg) { return Promise.resolve([]); } var b = Uint8Array.from(atob(window.__clipImg), function (c) { return c.charCodeAt(0); }); return Promise.resolve([{ types: ["image/png"], getType: function () { return Promise.resolve(new Blob([b], { type: "image/png" })); } }]); } } });');
    await ctx.exposeFunction('__rtdb', rtdb);
    await ctx.route('**/firebase-app-compat.js', function (r) { r.fulfill({ contentType: 'application/javascript', body: MOCK }); });
    await ctx.route('**/firebase-auth-compat.js', function (r) { r.fulfill({ contentType: 'application/javascript', body: '' }); });
    await ctx.route('**/firebase-database-compat.js', function (r) { r.fulfill({ contentType: 'application/javascript', body: '' }); });
    var pg = await ctx.newPage();
    pg.on('pageerror', function (e) { errs.push(uid + ' pageerror ' + e.message); });
    pg.on('console', function (m) { if (m.type() === 'error') { errs.push(uid + ' console ' + m.text()); } });
    pages.push(pg);
    return pg;
  }
  var state = function (pg) { return pg.getAttribute('#syncbtn', 'data-s'); };
  var titles = function (pg) { return pg.$$eval('.list-col .task .t-title', function (a) { return a.map(function (e) { return e.textContent; }); }); };
  var doneTitles = function (pg) { return pg.$$eval('.list-col .task.is-done .t-title', function (a) { return a.map(function (e) { return e.textContent; }).sort(); }); };
  async function goOffline(uid, pg) { offline[uid] = true; await pg.evaluate(function () { window.__setOnline(false); }); }
  async function goOnline(uid, pg) {
    offline[uid] = false;
    var mine = held.filter(function (h) { return h.uid === uid; }); held = held.filter(function (h) { return h.uid !== uid; });
    mine.forEach(function (h) { try { h.resolve(rtdbNow.apply(null, h.a)); } catch (e) {} });
    await pg.evaluate(function () { window.__setOnline(true); });
  }

  /* 1. iPhone opens the app: local only, example tasks */
  var A = await device('uA', { width: 375, height: 667 });
  await A.goto(BASE); await A.waitForSelector('.task');
  ok('iPhone starts as "not synced"', (await state(A)) === 'off');
  var exampleToday = await titles(A);
  ok('iPhone shows example tasks for today', exampleToday.length > 0, exampleToday.length);

  /* 2. Set up sync on the iPhone with pasted Firebase settings */
  await A.click('#syncbtn'); await A.waitForSelector('#cfg-text');
  await A.fill('#cfg-text', 'const firebaseConfig = {\n  apiKey: "AIzaTestKey",\n  authDomain: "on-course-test.firebaseapp.com",\n  databaseURL: "https://on-course-test-default-rtdb.europe-west1.firebasedatabase.app",\n  projectId: "on-course-test",\n  appId: "1:1:web:1"\n};');
  await A.click('[data-action="sync-start"]');
  ok('iPhone shows Synced after setup', await until(async function () { return (await state(A)) === 'ok'; }), await state(A));
  var key = await A.evaluate(function () { return localStorage.getItem('oncourse-key'); }); key = JSON.parse(key);
  ok('list key is 24 characters', key && key.length === 24, key);
  var nRemote = Object.keys(remote(key).tasks || {}).length;
  var nLocal = await A.evaluate(function () { return JSON.parse(localStorage.getItem('oncourse-v1')).tasks.length; });
  ok('all local tasks were uploaded', nRemote === nLocal && nRemote > 0, nRemote + ' / ' + nLocal);
  ok('address keeps the link code for Add to Home Screen', /\?j=[A-Za-z0-9_-]+$/.test(A.url()));
  await A.screenshot({ path: path.join(SHOTS, '1-iphone-sync-sheet.png') });
  var link = await A.inputValue('#join-link');
  await A.click('[data-action="sync-close"]');

  /* 2b. 0.8.2: iOS Add to Home Screen saves the address a page was LOADED with, so a synced page opened
     at the plain address must load once more with the link code; a home-screen app must not. */
  await A.context().addInitScript('window.__loadedAt = location.href;');   // the address this load started with
  await A.goto(BASE);
  ok('0.8.2: a synced page opened at the plain address shows the link code', await until(async function () { return A.url() === link; }), A.url());
  ok('0.8.2: the page was loaded with the link code (what Add to Home Screen saves)', await until(async function () { try { return (await A.evaluate(function () { return window.__loadedAt; })) === link; } catch (e) { return false; } }));
  ok('0.8.2: after that reload the iPhone is synced again', await until(async function () { try { return (await state(A)) === 'ok'; } catch (e) { return false; } }));
  await A.waitForSelector('.task');
  var S = await device('uS', { width: 375, height: 667 });
  await S.context().addInitScript('Object.defineProperty(navigator, "standalone", { configurable: true, get: function () { return true; } }); window.__loadedAt = location.href;');
  await S.goto(link);
  await until(async function () { try { return (await state(S)) === 'ok'; } catch (e) { return false; } });
  await S.goto(BASE); await S.waitForSelector('.task'); await wait(1200);
  ok('0.8.2: a home-screen app opened at the plain address does not reload', (await S.evaluate(function () { return window.__loadedAt; })) === BASE);
  ok('0.8.2: and it is still synced', await until(async function () { return (await state(S)) === 'ok'; }), await state(S));

  /* 3. iPad opens the link */
  var B = await device('uB', { width: 1032, height: 1376 });
  await B.goto(link.replace(/^https?:\/\/[^/]+\//, BASE));
  ok('iPad shows Synced after opening the link', await until(async function () { return (await state(B)) === 'ok'; }), await state(B));
  ok('iPad shows the same tasks today', JSON.stringify((await titles(B)).sort()) === JSON.stringify(exampleToday.slice().sort()));
  ok('iPad did not add its own examples twice', Object.keys(remote(key).tasks || {}).length === nRemote, Object.keys(remote(key).tasks || {}).length);
  ok('iPad shows the same ticks', JSON.stringify(await doneTitles(B)) === JSON.stringify(await doneTitles(A)));

  /* 4. Tick on the iPhone shows on the iPad */
  var first = await A.$eval('.list-col .task:not(.is-done) .t-title', function (e) { return e.textContent; });
  await A.click('.list-col .task:not(.is-done) .tick');
  ok('a tick on the iPhone reaches the iPad', await until(async function () { return (await doneTitles(B)).indexOf(first) >= 0; }), first);

  /* 5. Add on the iPad shows on the iPhone, then delete */
  await B.click('.fab'); await B.fill('#task-title', 'Return library book'); await B.click('#task-form button[type=submit]');
  ok('a task added on the iPad reaches the iPhone', await until(async function () { return (await titles(A)).indexOf('Return library book') >= 0; }));
  await B.click('.list-col .task:has-text("Return library book") .edit'); await B.click('#del-btn'); await B.click('#del-btn');
  ok('a task deleted on the iPad disappears on the iPhone', await until(async function () { return (await titles(A)).indexOf('Return library book') < 0; }));
  /* 5a. Subject and kind (version 0.7) survive the trip and an edit on the other device */
  await B.click('.fab'); await B.fill('#task-title', 'Fractions test'); await B.check('#cat-school');
  await B.fill('#task-subj', 'Maths'); await B.check('#kind-test'); await B.click('#task-form button[type=submit]');
  var findT = function (title) { var ts = remote(key).tasks || {}; return Object.keys(ts).map(function (k) { return ts[k]; }).filter(function (t) { return t.title === title; })[0]; };
  ok('subject and kind are saved online', await until(async function () { var t = findT('Fractions test'); return t && t.subj === 'Maths' && t.kind === 'test'; }), JSON.stringify(findT('Fractions test')));
  ok('the iPhone shows the subject and the Test badge', await until(async function () { return (await A.$$('.list-col .task:has-text("Fractions test") .subj:has-text("Maths")')).length === 1 && (await A.$$('.list-col .task:has-text("Fractions test") .kd-test')).length === 1; }));
  await A.click('.list-col .task:has-text("Fractions test") .edit'); await A.fill('#task-title', 'Fractions test, chapter 4'); await A.click('#task-form button[type=submit]');
  ok('an edit on the iPhone keeps subject and kind', await until(async function () { var t = findT('Fractions test, chapter 4'); return t && t.subj === 'Maths' && t.kind === 'test'; }), JSON.stringify(findT('Fractions test, chapter 4')));
  ok('the iPad still shows the subject after the iPhone edit', await until(async function () { return (await B.$$('.list-col .task:has-text("chapter 4") .subj')).length === 1; }));
  await B.click('.list-col .task:has-text("chapter 4") .edit'); await B.check('#cat-other'); await B.click('#task-form button[type=submit]');
  ok('moving it out of School drops subject and kind', await until(async function () { var t = findT('Fractions test, chapter 4'); return t && t.cat === 'other' && !t.subj && !t.kind; }));
  await B.click('.list-col .task:has-text("chapter 4") .edit'); await B.click('#del-btn'); await B.click('#del-btn');
  await until(async function () { return !findT('Fractions test, chapter 4'); });
  await B.screenshot({ path: path.join(SHOTS, '2-ipad-synced.png') });


  /* 5b. Clean up and Archive (version 0.5) */
  var bigBefore = await A.textContent('#pcard .big');
  var doneA = await doneTitles(A);
  await A.click('#cleanup-btn');
  ok('clean up: ticked tasks leave the iPhone list', doneA.length > 0 && (await A.$$('.list-col .task.is-done')).length === 0, doneA.length);
  ok('clean up: the progress number stays the same', (await A.textContent('#pcard .big')) === bigBefore, bigBefore);
  ok('clean up: the toast offers Undo', await A.isVisible('#toast') && /moved to the Archive/.test(await A.textContent('#toast-text')));
  var nArch = Object.keys(remote(key).archive || {}).length;
  ok('clean up: archive entries are saved online, at least one per ticked task today', nArch >= doneA.length, nArch);
  ok('clean up: the iPad list hides them too', await until(async function () { return (await B.$$('.list-col .task.is-done')).length === 0; }));
  await B.click('#archive-btn'); await B.waitForSelector('#archive-body .alist li');
  ok('archive: the iPad shows every tidied task', (await B.$$('#archive-body .alist li')).length === nArch, nArch);
  await B.screenshot({ path: path.join(SHOTS, '5-ipad-archive.png') });
  var backTitle = await B.$eval('#archive-body .alist li .atitle', function (e) { return e.firstChild.textContent; });
  await B.click('#archive-body .aback'); await B.click('[data-action="archive-close"]');
  ok('put back on the iPad returns the task to the iPhone list, still ticked', await until(async function () { return (await doneTitles(A)).indexOf(backTitle) >= 0; }), backTitle);
  ok('put back removes it from the archive online', Object.keys(remote(key).archive || {}).length === nArch - 1);
  var nRows = (await A.$$('.list-col .task')).length;
  await A.click('#cleanup-btn'); await A.click('#toast-btn');
  ok('undo puts the tidied task straight back', (await A.$$('.list-col .task')).length === nRows && Object.keys(remote(key).archive || {}).length === nArch - 1);
  await A.screenshot({ path: path.join(SHOTS, '6-iphone-after-undo.png') });

  /* 5c. Pictures (version 0.8): a homework screenshot on the iPhone reaches the iPad */
  var picsOf = function () { return db.snapshot('/ocpics/' + key).val() || {}; };
  var picTask = function (title) { return findT(title); };
  var picId = function (title) { var ts = remote(key).tasks || {}; return Object.keys(ts).filter(function (k) { return ts[k].title === title; })[0]; };
  await A.click('.fab'); await A.fill('#task-title', 'Maths worksheet'); await A.check('#cat-school');
  ok('picture: the sheet shows Choose picture and no preview yet', await A.isVisible('[data-action="pic-choose"]') && !(await A.isVisible('#pic-prev')));
  await A.setInputFiles('#pic-file', { name: 'shot.png', mimeType: 'image/png', buffer: pngBuf(3000, 2000, true) });
  ok('picture: a preview appears after choosing a 3000x2000 file', await until(async function () { return await A.isVisible('#pic-thumb'); }));
  await A.screenshot({ path: path.join(SHOTS, '7-iphone-sheet-picture.png') });
  await A.click('#task-form button[type=submit]');
  var pid = null;
  ok('picture: the task and its picture are saved online', await until(async function () { pid = picId('Maths worksheet'); return pid && picsOf()[pid] && picTask('Maths worksheet').pic === picsOf()[pid].at; }), JSON.stringify(Object.keys(picsOf())));
  var stored = picsOf()[pid] || { d: '' };
  var shape = await A.evaluate(function (d) { return new Promise(function (res) { var i = new Image(); i.onload = function () { res([i.naturalWidth, i.naturalHeight]); }; i.src = d; }); }, stored.d);
  ok('picture: stored as a JPEG data URL of at most 300 KB', stored.d.indexOf('data:image/jpeg;base64,') === 0 && stored.d.length <= 300000, stored.d.length);
  ok('picture: longest side is at most 1400 px', Math.max(shape[0], shape[1]) <= 1400 && Math.max(shape[0], shape[1]) > 300, shape.join('x'));
  ok('picture: it is not stored under oncourse/', !JSON.stringify(remote(key)).includes('data:image'));
  ok('picture: the iPhone list row has a picture button', (await A.$$('.list-col .task:has-text("Maths worksheet") .picbtn')).length === 1);
  ok('picture: it reaches the iPad (marker and row button)', await until(async function () { return (await B.$$('.list-col .task:has-text("Maths worksheet") .picbtn')).length === 1; }));
  await B.click('.list-col .task:has-text("Maths worksheet") .picbtn');
  ok('picture: the iPad viewer shows the picture', await until(async function () { return await B.evaluate(function () { var i = document.getElementById('pic-full'); return !document.getElementById('pic-scrim').hidden && i.naturalWidth > 100 && i.src.indexOf('data:image/jpeg') === 0; }); }));
  await B.screenshot({ path: path.join(SHOTS, '8-ipad-viewer.png') });
  await B.keyboard.press('Escape');
  ok('picture: Escape closes the viewer', await B.evaluate(function () { return document.getElementById('pic-scrim').hidden; }));
  await B.click('.list-col .task:has-text("Maths worksheet") .picbtn'); await B.click('#pic-close');
  ok('picture: the Close button closes the viewer', await B.evaluate(function () { return document.getElementById('pic-scrim').hidden; }));
  /* an edit on the iPad keeps the picture */
  await B.click('.list-col .task:has-text("Maths worksheet") .edit');
  ok('picture: the iPad edit sheet shows the thumbnail', await until(async function () { return await B.isVisible('#pic-thumb'); }));
  await B.screenshot({ path: path.join(SHOTS, '9-ipad-sheet-thumb.png') });
  await B.fill('#task-title', 'Maths worksheet 2'); await B.click('#task-form button[type=submit]');
  ok('picture: an edit on the iPad keeps picture and marker', await until(async function () { var t = picTask('Maths worksheet 2'); return t && t.pic && picsOf()[pid] && picsOf()[pid].at === t.pic; }), JSON.stringify(picTask('Maths worksheet 2')));
  ok('picture: the iPhone still shows the picture button after the iPad edit', await until(async function () { return (await A.$$('.list-col .task:has-text("Maths worksheet 2") .picbtn')).length === 1; }));
  /* Paste picture: calm note when nothing is there, a preview when there is */
  await A.click('.list-col .task:has-text("Maths worksheet 2") .edit'); await A.click('[data-action="pic-remove"]');
  ok('picture: Remove hides the preview in the sheet', !(await A.isVisible('#pic-prev')));
  await A.click('[data-action="pic-paste"]');
  ok('picture: Paste with nothing on the clipboard shows a calm note', await until(async function () { return /No picture on the clipboard/.test(await A.textContent('#pic-note')); }), await A.textContent('#pic-note'));
  await A.evaluate(function (b) { window.__clipImg = b; }, pngBuf(1200, 700, false).toString('base64'));
  await A.click('[data-action="pic-paste"]');
  ok('picture: Paste with a picture on the clipboard shows the preview', await until(async function () { return await A.isVisible('#pic-thumb'); }));
  await A.click('[data-action="pic-remove"]'); await A.click('#task-form button[type=submit]');
  ok('picture: Remove then Save deletes it online and drops the marker', await until(async function () { var t = picTask('Maths worksheet 2'); return t && !t.pic && !picsOf()[pid]; }), JSON.stringify(picTask('Maths worksheet 2')));
  ok('picture: the iPad row loses the picture button', await until(async function () { return (await B.$$('.list-col .task:has-text("Maths worksheet 2") .picbtn')).length === 0; }));
  /* 0.8.1: Save while the picture is still being prepared keeps the sheet open, then saves task and picture */
  await A.click('.fab'); await A.fill('#task-title', 'History notes');
  /* the app's code is not reachable from here, so slow the shrink down from outside: a chosen picture (a blob: address) starts loading 700 ms late */
  await A.evaluate(function () { var d = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src'); window.__srcDesc = d; Object.defineProperty(HTMLImageElement.prototype, 'src', { configurable: true, enumerable: d.enumerable, get: d.get, set: function (v) { var el = this; if (String(v).indexOf('blob:') === 0) { setTimeout(function () { d.set.call(el, v); }, 700); } else { d.set.call(el, v); } } }); });
  await A.setInputFiles('#pic-file', { name: 'h.png', mimeType: 'image/png', buffer: pngBuf(800, 600, false) });
  await A.click('#task-form button[type=submit]');
  ok('picture: Save during Preparing shows a calm note and keeps the sheet open', /still being prepared/.test(await A.textContent('#form-err')) && await A.isVisible('#form-err') && await A.isVisible('#task-title'));
  ok('picture: Save during Preparing has not saved a task without its picture', !picId('History notes') && (await A.$$('.list-col .task:has-text("History notes")')).length === 0);
  ok('picture: the note goes away when the picture is ready', await until(async function () { return (await A.isVisible('#pic-thumb')) && !(await A.isVisible('#form-err')); }));
  await A.click('#task-form button[type=submit]');
  ok('picture: the second Save stores the task with its picture', await until(async function () { var id = picId('History notes'), t = picTask('History notes'); return id && t && t.pic && picsOf()[id] && picsOf()[id].at === t.pic; }));
  /* Remove while preparing does not block Save */
  await A.click('.list-col .task:has-text("History notes") .edit');
  await A.setInputFiles('#pic-file', { name: 'h2.png', mimeType: 'image/png', buffer: pngBuf(800, 600, false) });
  await A.click('[data-action="pic-remove"]'); await A.click('#task-form button[type=submit]');
  ok('picture: Remove while Preparing lets Save go through at once', await until(async function () { return !(await A.isVisible('#task-title')); }, 600));
  await A.evaluate(function () { Object.defineProperty(HTMLImageElement.prototype, 'src', window.__srcDesc); });
  await A.click('.list-col .task:has-text("History notes") .edit'); await A.click('#del-btn'); await A.click('#del-btn');
  await until(async function () { return !picTask('History notes'); });
  /* delete a task with a picture */
  await A.click('.list-col .task:has-text("Maths worksheet 2") .edit');
  await A.setInputFiles('#pic-file', { name: 'a.png', mimeType: 'image/png', buffer: pngBuf(800, 600, false) });
  await until(async function () { return await A.isVisible('#pic-thumb'); });
  await A.click('#task-form button[type=submit]');
  ok('picture: a picture added by editing is saved online', await until(async function () { var t = picTask('Maths worksheet 2'); return t && t.pic && picsOf()[pid] && picsOf()[pid].at === t.pic; }));
  await B.click('.list-col .task:has-text("Maths worksheet 2") .edit'); await B.click('#del-btn'); await B.click('#del-btn');
  ok('picture: deleting the task online also deletes its picture', await until(async function () { return !picTask('Maths worksheet 2') && !picsOf()[pid]; }), JSON.stringify(Object.keys(picsOf())));
  /* a picture added while the iPhone is offline stays on the iPhone, then is sent when it is back */
  await goOffline('uA', A);
  await A.click('.fab'); await A.fill('#task-title', 'Offline worksheet'); await A.check('#cat-school');
  await A.setInputFiles('#pic-file', { name: 'c.png', mimeType: 'image/png', buffer: pngBuf(800, 600, false) });
  await until(async function () { return await A.isVisible('#pic-thumb'); });
  await A.click('#task-form button[type=submit]');
  await A.click('.list-col .task:has-text("Offline worksheet") .picbtn');
  ok('picture offline: the viewer works from this device', await until(async function () { return await A.evaluate(function () { return document.getElementById('pic-full').naturalWidth > 100; }); }));
  await A.click('#pic-close'); await wait(300);
  ok('picture offline: nothing online yet', !picId('Offline worksheet') && Object.keys(picsOf()).length === 0, Object.keys(picsOf()).length);
  await goOnline('uA', A);
  var oid = null;
  ok('picture offline: after reconnecting the picture is online', await until(async function () { oid = picId('Offline worksheet'); return oid && picsOf()[oid] && picTask('Offline worksheet').pic === picsOf()[oid].at; }));
  ok('picture offline: it reaches the iPad', await until(async function () { return (await B.$$('.list-col .task:has-text("Offline worksheet") .picbtn')).length === 1; }));
  await B.click('.list-col .task:has-text("Offline worksheet") .picbtn');
  ok('picture offline: the iPad can open it', await until(async function () { return await B.evaluate(function () { return document.getElementById('pic-full').naturalWidth > 100; }); }));
  await B.click('#pic-close');
  await A.click('.list-col .task:has-text("Offline worksheet") .edit'); await A.click('#del-btn'); await A.click('#del-btn');
  ok('picture offline: removed again, nothing left online', await until(async function () { return !picTask('Offline worksheet') && Object.keys(picsOf()).length === 0; }));
  /* clean up removes the picture of a finished one-off task */
  await A.click('.fab'); await A.fill('#task-title', 'Reading page'); await A.check('#cat-school');
  await A.setInputFiles('#pic-file', { name: 'b.png', mimeType: 'image/png', buffer: pngBuf(800, 600, false) });
  await until(async function () { return await A.isVisible('#pic-thumb'); });
  await A.click('#task-form button[type=submit]');
  var rid = null;
  await until(async function () { rid = picId('Reading page'); return rid && picsOf()[rid]; });
  ok('picture: second task has a picture online', !!(rid && picsOf()[rid]));
  await A.click('.list-col .task:has-text("Reading page") .tick'); await A.click('#cleanup-btn');
  ok('picture: Clean up deletes the picture of the finished task', await until(async function () { var t = picTask('Reading page'); return t && !t.pic && !picsOf()[rid]; }), JSON.stringify(picTask('Reading page')));
  await A.click('#toast-btn');
  await A.click('.list-col .task:has-text("Reading page") .edit'); await A.click('#del-btn'); await A.click('#del-btn');
  ok('picture: pictures were not left under oncourse/', !JSON.stringify(remote(key)).includes('data:image'));

  /* 6. Offline on the iPhone: tick, close and reopen the app, come back online */
  await goOffline('uA', A);
  var second = await A.$eval('.list-col .task:not(.is-done) .t-title', function (e) { return e.textContent; });
  await A.click('.list-col .task:not(.is-done) .tick');
  await A.click('#syncbtn');
  ok('offline: iPhone shows Offline with 1 change waiting', await until(async function () { return (await state(A)) === 'warn'; }) && /1 change will be sent/.test(await A.textContent('.sstate')), await A.textContent('.sstate'));
  await A.click('[data-action="sync-close"]');
  await wait(400);
  ok('offline: the iPad does not have the tick yet', (await doneTitles(B)).indexOf(second) < 0);
  await A.reload(); await A.waitForSelector('.task');
  ok('offline: after reopening, the tick is still shown on the iPhone', (await doneTitles(A)).indexOf(second) >= 0);
  ok('offline: after reopening, the change is still queued', (await A.evaluate(function () { return JSON.parse(localStorage.getItem('oncourse-pending')).length; })) === 1);
  await A.screenshot({ path: path.join(SHOTS, '3-iphone-offline.png') });
  await goOnline('uA', A);
  ok('back online: the queued tick reaches the iPad', await until(async function () { return (await doneTitles(B)).indexOf(second) >= 0; }), second);
  ok('back online: the iPhone shows Synced and the queue is empty', await until(async function () { return (await state(A)) === 'ok'; }) && (await A.evaluate(function () { return JSON.parse(localStorage.getItem('oncourse-pending')).length; })) === 0);

  /* 7. A third device joins by pasting the code; clearing examples on the iPad reaches everyone */
  var C = await device('uC', { width: 375, height: 667 });
  await C.goto(BASE); await C.waitForSelector('.task');
  await C.click('#syncbtn'); await C.fill('#join-code', link.split('?j=')[1]); await C.click('[data-action="sync-join"]');
  ok('pasting the code joins the same list', await until(async function () { return (await state(C)) === 'ok' && JSON.stringify(await doneTitles(C)) === JSON.stringify(await doneTitles(A)); }));
  await B.click('[data-action="clear-ex"]');
  ok('clearing examples on the iPad empties the list everywhere', await until(async function () { return Object.keys(remote(key).tasks || {}).length === 0 && (await A.$$('.list-col .task')).length === 0; }));
  ok('clearing examples also empties their archive entries', Object.keys(remote(key).archive || {}).filter(function (k) { return remote(key).archive[k].ex; }).length === 0 && Object.keys(remote(key).arch || {}).length === 0);

  /* 8. The rules */
  var probe = function (pg, kind, p, v) { return pg.evaluate(function (a) { var r = window.firebase.database().ref(a.p); var pr = a.kind === 'get' ? r.once('value') : r.set(a.v); return pr.then(function () { return 'ALLOWED'; }, function (e) { return e.code; }); }, { kind: kind, p: p, v: v }); };
  ok('rules: nobody can list all lists', (await probe(A, 'get', 'oncourse')) === 'PERMISSION_DENIED');
  ok('rules: a short key is refused', (await probe(A, 'set', 'oncourse/short/tasks/x', { title: 'x', cat: 'school' })) === 'PERMISSION_DENIED');
  ok('rules: a task without a title is refused', (await probe(A, 'set', 'oncourse/' + key + '/tasks/x', { cat: 'school' })) === 'PERMISSION_DENIED');
  ok('rules: a done mark must be true on a real date', (await probe(A, 'set', 'oncourse/' + key + '/done/x/yesterday', true)) === 'PERMISSION_DENIED');

  ok('rules: an archive mark must be true on a real date', (await probe(A, 'set', 'oncourse/' + key + '/arch/x/2026-11-08', 'yes')) === 'PERMISSION_DENIED');
  ok('rules: an archive entry needs a title and a real date', (await probe(A, 'set', 'oncourse/' + key + '/archive/x', { cat: 'school', date: 'soon' })) === 'PERMISSION_DENIED');

  ok('rules: a picture that is not an image is refused', (await probe(A, 'set', 'ocpics/' + key + '/x', { d: 'hello', at: 1 })) === 'PERMISSION_DENIED');
  ok('rules: a picture over 400000 characters is refused', (await probe(A, 'set', 'ocpics/' + key + '/x', { d: 'data:image/jpeg;base64,' + new Array(400000).join('A'), at: 1 })) === 'PERMISSION_DENIED');
  ok('rules: a picture under a short key is refused', (await probe(A, 'set', 'ocpics/short/x', { d: 'data:image/jpeg;base64,AA', at: 1 })) === 'PERMISSION_DENIED');
  ok('rules: nobody can list all pictures', (await probe(A, 'get', 'ocpics')) === 'PERMISSION_DENIED');
  ok('rules: a small image is accepted', (await probe(A, 'set', 'ocpics/' + key + '/x', { d: 'data:image/jpeg;base64,AA', at: 1 })) === 'ALLOWED');
  /* 9. The question mark opens the guide in a page of its own; the app stays open (0.8.3) */
  var GUIDE = 'https://claude.ai/artifact/Kgs2Qe16j25Tkd8Pq7NXCs', guideReq = null;
  await A.context().route('https://claude.ai/**', function (r) { guideReq = r.request(); r.fulfill({ contentType: 'text/html', body: '<p>guide</p>' }); });
  var appUrl = A.url(), opened = A.context().waitForEvent('page', { timeout: 5000 }).catch(function () { return null; });
  await A.click('#helpbtn');
  var guidePg = await opened; if (guidePg) { await guidePg.waitForLoadState().catch(function () {}); }
  ok('the question mark opens the guide in its own page', !!guidePg && guidePg.url() === GUIDE, guidePg && guidePg.url());
  ok('the guide is not told which page it came from (the list link stays private)', !!guideReq && !guideReq.headers().referer, guideReq && guideReq.headers().referer);
  ok('the app itself stays where it was', A.url() === appUrl);
  if (guidePg) { await guidePg.close(); }
  await A.click('[data-action="next"]');   // 30 Nov - 6 Dec: a week across two months has the longest label
  var label = await A.textContent('#weeklabel');
  var sizeA = A.viewportSize(), wide = [], ws = [320, 360, 375, 393, 430, 1024, 1366];
  for (var wi = 0; wi < ws.length; wi++) {
    await A.setViewportSize({ width: ws[wi], height: 700 });
    if (await A.evaluate(function () { var r = document.getElementById('helpbtn').getBoundingClientRect(); return document.documentElement.scrollWidth > innerWidth || r.right > innerWidth || r.width < 36; })) { wide.push(ws[wi]); }
  }
  await A.setViewportSize(sizeA);
  await A.click('[data-action="today"]');
  ok('the top bar with the question mark fits on every screen size', /30 Nov/.test(label) && wide.length === 0, label + ' ' + wide.join(','));
  ok('no page errors', errs.length === 0, errs.join(' | '));
  await browser.close(); server.close();
  var bad = results.filter(function (r) { return !r.ok; });
  results.forEach(function (r) { console.log((r.ok ? 'PASS ' : 'FAIL ') + r.label + (r.ok || r.detail === undefined ? '' : '  [' + r.detail + ']')); });
  console.log('\n' + (results.length - bad.length) + ' of ' + results.length + ' checks passed (' + ENGINE + ')');
  process.exit(bad.length ? 1 : 0);
})().catch(function (e) { console.error(e); process.exit(2); });
