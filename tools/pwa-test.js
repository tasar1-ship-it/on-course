// Home-screen test (version 0.3): manifest and icons load, the offline worker caches the app,
// the app starts with no connection (also from a ?j= link), the home-screen hint and the old-device message.
// Run:  NODE_PATH=../../commitment-board/tools/node_modules node pwa-test.js   (Chromium: Playwright's WebKit has no service workers)
var http = require('http'), fs = require('fs'), path = require('path');
var chromium = require('playwright').chromium;
var SITE = path.join(__dirname, '..'), SHOTS = path.join(__dirname, 'shots');
var results = [];
var APPV = fs.readFileSync(path.join(SITE, 'index.html'), 'utf8').match(/name="app-version" content="([^"]+)"/)[1];
var SWV = fs.readFileSync(path.join(SITE, 'sw.js'), 'utf8').match(/var VERSION = '([^']+)'/)[1];   // the current offline cache name
function ok(label, cond, detail) { results.push({ label: label, ok: !!cond, detail: detail }); }
var TYPES = { html: 'text/html; charset=utf-8', js: 'application/javascript', json: 'application/json', png: 'image/png' };

(async function () {
  if (!fs.existsSync(SHOTS)) { fs.mkdirSync(SHOTS, { recursive: true }); }
  var server = http.createServer(function (req, res) {
    var f = req.url.split('?')[0]; if (f === '/') { f = '/index.html'; }
    var full = path.join(SITE, f);
    if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) { res.writeHead(404); res.end('no'); return; }
    res.writeHead(200, { 'Content-Type': TYPES[f.split('.').pop()] || 'application/octet-stream' });
    res.end(fs.readFileSync(full));
  });
  await new Promise(function (r) { server.listen(0, '127.0.0.1', r); });
  var BASE = 'http://127.0.0.1:' + server.address().port + '/';
  var browser = await chromium.launch(), errs = [];

  /* 1. Manifest, icons and offline start */
  var ctx = await browser.newContext({ viewport: { width: 375, height: 667 } });
  var pg = await ctx.newPage();
  pg.on('pageerror', function (e) { errs.push('pageerror ' + e.message); });
  await pg.goto(BASE); await pg.waitForSelector('.task');
  var man = await pg.evaluate(async function () { var r = await fetch(document.querySelector('link[rel=manifest]').href); return r.json(); });
  ok('manifest: standalone, named On Course, no start_url', man.display === 'standalone' && man.name === 'On Course' && !('start_url' in man));
  var icons = await pg.evaluate(async function () {
    var out = [], srcs = ['icon-180.png', 'icon-192.png', 'icon-512.png'];
    for (var i = 0; i < srcs.length; i++) { var r = await fetch(srcs[i]); out.push(r.status); }
    return out;
  });
  ok('all three icons load', icons.join() === '200,200,200', icons.join());
  ok('apple-touch-icon is set', (await pg.getAttribute('link[rel=apple-touch-icon]', 'href')) === 'icon-180.png');
  await pg.evaluate(function () { return navigator.serviceWorker.ready; });
  await pg.reload(); await pg.waitForSelector('.task');
  ok('offline worker controls the page', await pg.evaluate(function () { return !!navigator.serviceWorker.controller; }));
  var cached = await pg.evaluate(async function (v) { var c = await caches.open(v); return (await c.keys()).length; }, SWV);
  ok('offline worker cached the 9 app files', cached === 9, cached);
  await ctx.setOffline(true);
  await pg.goto(BASE + '?j=someLinkCode'); await pg.waitForSelector('.task', { timeout: 5000 }).catch(function () {});
  ok('app starts with no connection, also from a ?j= link', (await pg.$$('.task')).length > 0);
  await ctx.setOffline(false);
  await ctx.close();

  /* 1b. A new version reaches a device that opened the old one minutes ago (0.8.5). The web host lets browsers keep
     files for 10 minutes, so without care the new offline worker stores the OLD page and keeps it. */
  var release = 'old';
  var host = http.createServer(function (req, res) {
    var f = req.url.split('?')[0]; if (f === '/') { f = '/index.html'; }
    var full = path.join(SITE, f);
    if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) { res.writeHead(404); res.end('no'); return; }
    var body = fs.readFileSync(full);
    if (f === '/index.html') { body = body.toString().replace(/(name="app-version" content=")[^"]*/, '$1' + release); }
    if (f === '/sw.js') { body = body.toString().replace(/var VERSION = '[^']+'/, "var VERSION = 'test-" + release + "'"); }
    res.writeHead(200, { 'Content-Type': TYPES[f.split('.').pop()] || 'application/octet-stream', 'Cache-Control': 'max-age=600' });
    res.end(body);
  });
  await new Promise(function (r) { host.listen(0, '127.0.0.1', r); });
  var HOST = 'http://127.0.0.1:' + host.address().port + '/';
  var ctxU = await browser.newContext({ viewport: { width: 375, height: 667 } });
  var settled = async function (p, name) {
    for (var i = 0; i < 80; i++) {
      if (await p.evaluate(async function (n) { var r = await navigator.serviceWorker.getRegistration(), k = await caches.keys(); return !!r && !!r.active && !r.installing && !r.waiting && k.length === 1 && k[0] === n; }, name)) { return true; }
      await p.waitForTimeout(100);
    }
    return false;
  };
  var pu = await ctxU.newPage(); await pu.goto(HOST); var s1 = await settled(pu, 'test-old'); await pu.close();
  release = 'new';
  pu = await ctxU.newPage(); await pu.goto(HOST); var s2 = await settled(pu, 'test-new'); await pu.close();
  pu = await ctxU.newPage(); await pu.goto(HOST); await pu.waitForSelector('.task');
  var shown = await pu.getAttribute('meta[name=app-version]', 'content');
  ok('a new version shows on the second opening, even minutes after the old one was opened', s1 && s2 && shown === 'new', 'settled ' + s1 + ' ' + s2 + ', shows ' + shown);
  await ctxU.setOffline(true); await pu.reload(); await pu.waitForSelector('.task', { timeout: 5000 }).catch(function () {});
  ok('and it still starts without a connection', (await pu.$$('.task')).length > 0);
  await ctxU.close(); host.close();

  /* 2. Home-screen hint on iPhone Safari (not yet on the home screen) */
  var ctx2 = await browser.newContext({ viewport: { width: 375, height: 667 }, hasTouch: true, serviceWorkers: 'block' });
  await ctx2.addInitScript('Object.defineProperty(navigator, "standalone", { value: false, configurable: true }); Object.defineProperty(navigator, "maxTouchPoints", { value: 5, configurable: true });');
  var p2 = await ctx2.newPage();
  p2.on('pageerror', function (e) { errs.push('pageerror ' + e.message); });
  await p2.goto(BASE); await p2.waitForSelector('.task');
  ok('home-screen hint shows in iPhone Safari', !!(await p2.$('#home-hint')));
  await p2.screenshot({ path: path.join(SHOTS, '4-iphone-home-hint.png') });
  await p2.click('[data-action="hide-hint"]'); await p2.reload(); await p2.waitForSelector('.task');
  ok('"Got it" hides the hint for good', !(await p2.$('#home-hint')));
  await ctx2.close();
  var ctx3 = await browser.newContext({ viewport: { width: 375, height: 667 }, serviceWorkers: 'block' });
  await ctx3.addInitScript('Object.defineProperty(navigator, "standalone", { value: true, configurable: true }); Object.defineProperty(navigator, "maxTouchPoints", { value: 5, configurable: true });');
  var p3 = await ctx3.newPage(); await p3.goto(BASE); await p3.waitForSelector('.task');
  ok('no hint when opened from the home screen', !(await p3.$('#home-hint')));
  await ctx3.close();

  /* 3. A device too old for the app gets a message, not a blank page */
  var ctx4 = await browser.newContext({ viewport: { width: 375, height: 667 }, serviceWorkers: 'block' });
  await ctx4.addInitScript('CSS.supports = function () { return false; };');
  var p4 = await ctx4.newPage(); await p4.goto(BASE); await p4.waitForSelector('.empty');
  ok('old device sees the update message', /needs iOS 16\.4/.test(await p4.textContent('#main')));
  await ctx4.close();

  /* 4. Saying a task (0.8.6): the app never listens itself, it points to the keyboard's microphone key */
  var micCases = [['a browser without speech recognition', 'delete window.webkitSpeechRecognition; delete window.SpeechRecognition;'],
    ['a browser with speech recognition', 'window.__made = 0; window.SpeechRecognition = window.webkitSpeechRecognition = function () { window.__made++; this.start = function () {}; this.stop = function () {}; };']];
  for (var mi = 0; mi < micCases.length; mi++) {
    var ctx5 = await browser.newContext({ viewport: { width: 375, height: 667 }, serviceWorkers: 'block' });
    await ctx5.addInitScript(micCases[mi][1]);
    var p5 = await ctx5.newPage(); p5.on('pageerror', function (e) { errs.push('pageerror ' + e.message); });
    await p5.goto(BASE); await p5.waitForSelector('.task');
    await p5.click('.fab'); await p5.click('#mic-btn');
    ok('microphone button in ' + micCases[mi][0] + ': points to the keyboard microphone and focuses the field',
      /microphone key on the keyboard/.test(await p5.textContent('#mic-hint')) && (await p5.evaluate(function () { return document.activeElement.id; })) === 'task-title');
    if (mi === 1) {
      ok('the app never starts speech recognition itself', (await p5.evaluate(function () { return window.__made; })) === 0);
      ok('no language switch is left in the sheet', (await p5.$$('[data-mic-lang]')).length === 0);
      await p5.click('#mic-btn'); await p5.click('#mic-btn');
      await p5.fill('#task-title', 'Return library book'); await p5.click('label.opt[data-cat="other"]'); await p5.click('#task-form button[type=submit]');
      ok('after tapping the microphone button three times, a typed task is still saved', (await p5.$$eval('.t-title', function (a) { return a.map(function (e) { return e.textContent; }); })).indexOf('Return library book') >= 0);
      await p5.click('.fab');
      ok('the hint is gone when the sheet opens again', await p5.isHidden('#mic-hint'));
      await p5.click('[data-action="close"]');
      var wide = [], ws = [320, 375, 430, 1024];
      for (var wi = 0; wi < ws.length; wi++) { await p5.setViewportSize({ width: ws[wi], height: 700 });
        if (await p5.evaluate(function () { return document.documentElement.scrollWidth > innerWidth; })) { wide.push(ws[wi]); } }
      ok('the page shows its version number and still fits every screen size', (await p5.textContent('#ver')) === 'On Course ' + APPV && wide.length === 0, (await p5.textContent('#ver')) + ' ' + wide.join());
    }
    await ctx5.close();
  }

  ok('no page errors', errs.length === 0, errs.join(' | '));
  await browser.close(); server.close();
  var bad = results.filter(function (r) { return !r.ok; });
  results.forEach(function (r) { console.log((r.ok ? 'PASS ' : 'FAIL ') + r.label + (r.ok || r.detail === undefined ? '' : '  [' + r.detail + ']')); });
  console.log('\n' + (results.length - bad.length) + ' of ' + results.length + ' checks passed (chromium)');
  process.exit(bad.length ? 1 : 0);
})().catch(function (e) { console.error(e); process.exit(2); });
