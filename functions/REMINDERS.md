# On Course reminders: one-time set-up

Each task with a time gets two reminders on every day it occurs: 1 hour before and on time.
No reminder for a task without a time, an example task, or a day already ticked.
A scheduled job in Firebase (`index.js` here) checks every minute and sends a web push to each device
that switched reminders on (Sync, Reminders on this device).

## Before it can run

1. Firebase console, project On Course: move to the Blaze plan (needs a payment card).
   Expected cost: one scheduler job, USD 0.10 a month beyond the 3 free jobs per billing account;
   about 43,000 runs a month, inside the free function allowance.
2. Terminal, in this folder (`~/Developer/on-course/functions`):
   - `npx -y firebase-tools@15 login`
   - `node setup-keys.mjs` (makes the push keys, stores them as Firebase secrets, puts the public one in index.html and renames the offline cache in sw.js so installed apps pick it up; the private key is never shown)
   - `npx -y firebase-tools@15 deploy --only functions,database` (from the folder above: `cd ..` first).
     The first deploy may ask to switch on Cloud Scheduler, Cloud Build, Artifact Registry and Secret Manager: answer yes.
3. Publish the app with the new public key in index.html (git push), then on each device:
   open On Course from the home screen, Sync, Turn on reminders, Allow.

## Tests

- `npm test` here: what is due when (time zones, clock changes, midnight, ticked days, no double sends).
- `../tools/reminders-test.js`: the Reminders block, the database rules and the service worker push handler.
