// What is due: pure functions, no Firebase, so they can be tested on their own.
//
// Every task with a time gets two reminders on each day it occurs:
//   'b' = 1 hour before, 't' = on time.
// No reminder for a task without a time, an example task, or a day already ticked or tidied away.
// Times are the bare HH:MM the app stores, read in the device's own time zone (stored with its
// push subscription), so a 00:30 task has its 1-hour reminder on the evening before, and days
// when the clocks change still come out right.

export const KINDS = { b: 60 * 60 * 1000, t: 0 };   // how long before the task each reminder goes
export const WINDOW = 10 * 60 * 1000;               // a reminder up to 10 minutes late is still sent

const pad = n => String(n).padStart(2, '0');

// Offset of a time zone from UTC at a given instant, in milliseconds.
function tzOffset(ms, tz) {
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const p = {}; f.formatToParts(new Date(ms)).forEach(x => { p[x.type] = x.value; });
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000;
}

// The instant of local date ds (YYYY-MM-DD) at time hm (HH:MM) in zone tz.
export function instant(ds, hm, tz) {
  const [y, m, d] = ds.split('-').map(Number), [h, mi] = hm.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, h, mi);
  let t = guess - tzOffset(guess, tz);
  const t2 = guess - tzOffset(t, tz);          // second pass settles the days the clocks change
  if (t2 !== t) t = t2;
  return t;
}

// Local date (YYYY-MM-DD) of an instant in zone tz, shifted by n days.
export function localDate(ms, tz, n = 0) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
  const [y, m, d] = f.format(new Date(ms)).split('-').map(Number);
  const x = new Date(Date.UTC(y, m - 1, d + n));
  return x.getUTCFullYear() + '-' + pad(x.getUTCMonth() + 1) + '-' + pad(x.getUTCDate());
}

// Monday = 0 ... Sunday = 6, as in the app.
const dow = ds => { const [y, m, d] = ds.split('-').map(Number); return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7; };
const list = v => (v ? Object.values(v) : null);

// Same rule as occurs() in index.html.
export function occurs(task, ds) {
  const wd = list(task.weekdays);
  if (wd) return ds >= (task.from || '') && wd.map(Number).includes(dow(ds));
  return (list(task.dates) || []).includes(ds);
}

export function validTz(tz) {
  try { new Intl.DateTimeFormat('en-GB', { timeZone: tz }); return true; } catch (e) { return false; }
}

// Reminders due now for one list on one device.
// list = the list's data {tasks, done, arch}; sent = this device's markers {"<id>_<ds>_<HHMM>_<kind>": ms}.
// Returns [{key, id, ds, kind, title, time, at}].
export function dueReminders(listData, tz, now, sent = {}) {
  if (!validTz(tz)) return [];
  const tasks = listData.tasks || {}, done = listData.done || {}, arch = listData.arch || {};
  const out = [];
  for (const id of Object.keys(tasks)) {
    const t = tasks[id];
    if (!t || t.ex || !/^\d{2}:\d{2}$/.test(t.time || '')) continue;
    for (const n of [-1, 0, 1, 2]) {              // the 1-hour reminder of a task just after midnight falls on the day before
      const ds = localDate(now, tz, n);
      if (!occurs(t, ds) || (done[id] && done[id][ds]) || (arch[id] && arch[id][ds])) continue;
      const at = instant(ds, t.time, tz);
      for (const kind of Object.keys(KINDS)) {
        const fire = at - KINDS[kind], key = id + '_' + ds + '_' + t.time.replace(':', '') + '_' + kind;   // a changed time gets fresh reminders
        if (fire <= now && fire > now - WINDOW && !sent[key]) out.push({ key, id, ds, kind, title: String(t.title || ''), time: t.time, at });
      }
    }
  }
  // If both are due at once (a task added less than an hour before), send only the on-time one.
  return out.filter(r => !(r.kind === 'b' && out.some(o => o.kind === 't' && o.id === r.id && o.ds === r.ds)));
}

// What the phone shows.
export function message(r) {
  return {
    title: r.kind === 'b' ? 'In 1 hour: ' + r.title : 'Now: ' + r.title,
    body: r.kind === 'b' ? 'At ' + r.time + '. Tap to open On Course.' : 'It is ' + r.time + '. Tick it off when it is done.',
    tag: r.id + '_' + r.ds        // the on-time reminder replaces the 1-hour one on the screen
  };
}
