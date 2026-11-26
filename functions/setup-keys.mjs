// One-time set-up of the reminder keys. Run from the functions folder after `firebase login`:
//   node setup-keys.mjs
// Makes a new VAPID key pair, stores both halves as secrets in the Firebase project (the private
// one is never printed or saved to disk), writes the public one into ../index.html and renames the offline cache in ../sw.js.
// Running it again makes new keys: every device then has to turn reminders off and on again.
import { generateVAPIDKeys } from 'web-push';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const PROJECT = 'on-course-4923c';
const v = generateVAPIDKeys();

function setSecret(name, value) {
  const r = spawnSync('npx', ['-y', 'firebase-tools@15', 'functions:secrets:set', name, '--data-file', '-', '--project', PROJECT, '--force'],
    { input: value, stdio: ['pipe', 'inherit', 'inherit'] });
  if (r.status !== 0) { console.error(`\nCould not store ${name}. Nothing was changed in index.html.`); process.exit(1); }
}
setSecret('VAPID_PRIVATE', v.privateKey);
setSecret('VAPID_PUBLIC', v.publicKey);

const file = new URL('../index.html', import.meta.url);
const html = readFileSync(file, 'utf8');
const out = html.replace(/const VAPID_PUBLIC = '[^']*';/, `const VAPID_PUBLIC = '${v.publicKey}';`);
if (out === html) { console.error('VAPID_PUBLIC line not found in index.html.'); process.exit(1); }
writeFileSync(file, out);

// Installed apps serve index.html from their offline cache, so a new cache name makes them fetch the new key.
const swFile = new URL('../sw.js', import.meta.url);
const sw = readFileSync(swFile, 'utf8');
const m = sw.match(/var VERSION = 'on-course-v(\d+)';/);
if (!m) { console.error('VERSION line not found in sw.js: change it by hand before publishing.'); process.exit(1); }
writeFileSync(swFile, sw.replace(m[0], `var VERSION = 'on-course-v${+m[1] + 1}';`));
console.log(`Offline cache renamed to on-course-v${+m[1] + 1}.`);
console.log('\nDone. Both keys are stored in Firebase, and the public key is in index.html.');
