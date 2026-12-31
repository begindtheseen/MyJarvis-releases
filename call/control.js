// The Echo done from the phone: alarms, reminders, timers, lists, music, and what is typed to Jarvis. The other side
// is echod/internal/feature/pocket. What the Echo answers to each thing is how things are then, and that is what is
// shown; nothing here asks again and again, because the notes go by relays that belong to other people.
import { $, Said, allowed, dial, newID, page, opened, reminds, remindsChosen } from './call.js';

const PAGES = { jarvis: '', alarms: 'clock', lists: 'lists', sound: 'sound' }; // and what each is about
let clock = null, lists = null, sound = null, ringing = null, came = 0; // came is when clock did
let list = '', asked = {};

const make = (tag, cls = '', text = '', more = {}) => Object.assign(document.createElement(tag), { className: cls, textContent: text }, more);
const button = (text, go, cls = '') => make('button', cls, text, { type: 'button', onclick: go });
const now = () => document.body.dataset.page;

// ---- to the Echo and back ----

let quiet = 0;
function say(words, long = 3500) {
  clearTimeout(quiet);
  $('says').textContent = words;
  $('says').hidden = !words;
  if (words) quiet = setTimeout(() => { $('says').hidden = true; }, long);
}

async function tell(what, d = {}, ms = 14e3) {
  const n = await dial({ t: 'do', a: what, d }, ms);
  if (n.m !== 'ok') throw new Said(n.w || "That didn't work. Try again.");
  take(n.d);
  return n.d;
}
// act is tell for a tap: what went wrong is said, and the page shows again what is so.
async function act(what, d, done) {
  try { await tell(what, d); if (done) say(done); return true; } catch (e) { say(words(e), 6000); draw(); return false; }
}
const words = e => { if (!(e instanceof Said)) console.error(e); return e instanceof Said ? e.message : "That didn't work. Try again."; };

function take(d) {
  if (!d) return;
  if (d.clock) { clock = d.clock; came = Date.now(); }
  if (d.lists) lists = d.lists;
  if (d.sound && !sliding) sound = d.sound;
  if (d.ring || d.quiet) ringing = d.ring || null;
  draw();
}

// look has a page's things be the Echo's, asked for at most every few seconds.
async function look(name) {
  const part = PAGES[name];
  if (!part || Date.now() - (asked[part] || 0) < 5000) return;
  asked[part] = Date.now();
  try { await tell('look.' + part); } catch (e) { asked[part] = 0; if (now() === name) say(words(e), 6000); }
}

function go(name) {
  say('');
  page(name);
  document.querySelector('main').scrollTop = 0;
  draw();
  look(name);
}

document.addEventListener('echo-can', () => {
  const can = !!allowed()?.ctl;
  document.body.classList.toggle('may', can);
  $('tabs').hidden = !can;
  if (!can) {
    clock = lists = sound = ringing = null; asked = {};
    $('talked').replaceChildren();
    if (now() in PAGES || now() === 'edit') page('home');
  } else {
    // A phone that takes notifications gets reminders without being asked, once: after that it is as it was chosen.
    if (allowed().rem === false && allowed().push && !remindsChosen() && !choosing && window.Notification?.permission === 'granted') choose(true, true);
    if (toAlarms && now() === 'home') go('alarms'); else if (now() in PAGES) look(now());
    toAlarms = false;
  }
  draw();
});
document.addEventListener('echo-now', e => take(e.detail));
for (const b of $('tabs').children) b.onclick = () => go(b.dataset.to);
// Leaving for a call and coming back, and going home by itself, have the right tab lit.
new MutationObserver(() => draw()).observe(document.body, { attributes: true, attributeFilter: ['data-page'] });

// ---- how it is said ----

const time = a => new Date(2024, 0, 1, a.h, a.m).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const DAY = Array.from({ length: 7 }, (_, i) => new Date(2023, 0, 1 + i)); // a Sunday
const short = i => DAY[i].toLocaleDateString([], { weekday: 'short' });
const day = s => new Date(s + 'T12:00');
function days(d) {
  if (d === 127) return 'Every day';
  if (d === 62) return 'Weekdays';
  if (d === 65) return 'Weekends';
  return DAY.map((_, i) => i).filter(i => d & 1 << i).map(short).join(', ');
}
function dated(s) {
  const away = Math.round((day(s) - day(clock.today)) / 864e5);
  return away === 0 ? 'Today' : away === 1 ? 'Tomorrow' : day(s).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
}
function until(s) {
  const m = Math.max(1, Math.round(s / 60)), h = Math.floor(m / 60);
  return h >= 48 ? `in ${Math.round(h / 24)} days` : h ? `in ${h} h${m % 60 ? ` ${m % 60} min` : ''}` : `in ${m} min`;
}
const left = s => { s = Math.max(0, Math.ceil(s)); const h = Math.floor(s / 3600), p = n => String(n).padStart(2, '0'); return h ? `${h}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}` : `${Math.floor(s / 60)}:${p(s % 60)}`; };
const since = () => (Date.now() - came) / 1000;

function draw() {
  for (const b of $('tabs').children) b.toggleAttribute('aria-current', false), b.dataset.to === (now() === 'edit' ? 'alarms' : now()) && b.setAttribute('aria-current', 'page');
  $('rings').hidden = !ringing;
  if (ringing) {
    $('ringname').textContent = ringing.n || (ringing.t ? 'Your timer is done' : 'Your alarm is ringing');
    $('ringsnooze').hidden = !!ringing.t;
  }
  drawWhere();
  if (now() === 'alarms') drawClock();
  if (now() === 'lists') drawLists();
  if (now() === 'sound') drawSound();
}

$('ringstop').onclick = () => act('ring.stop', {});
$('ringsnooze').onclick = () => act('ring.snooze', {}, 'Snoozed');

// ---- Jarvis ----

for (const s of ["What's on my calendar today?", 'What do I have coming up?', "What's the weather tomorrow?", 'Good night']) $('ideas').append(button(s, () => ask(s)));
let asking = false;
async function ask(q) {
  q = q.trim();
  if (!q || asking) return;
  asking = $('asks').disabled = true;
  const a = make('p', 'a', 'Thinking…'), box = make('div');
  box.append(make('p', 'q', q), a);
  $('talked').prepend(box);
  while ($('talked').children.length > 30) $('talked').lastChild.remove();
  try {
    const d = await tell('ask', { w: q }, 90e3);
    a.textContent = d.says;
    if ($('question').value.trim() === q) $('question').value = '';
  } catch (e) { a.textContent = words(e); a.classList.add('bad'); $('question').value ||= q; }
  asking = $('asks').disabled = false;
}
$('typed').onsubmit = e => { e.preventDefault(); $('question').blur(); ask($('question').value); };

// ---- where the Echo is ----

// Asked for once, when somebody taps it, and never by itself: this phone goes places that the Echo doesn't.
let town = '';
function drawWhere() {
  const at = allowed()?.plc;
  $('where').hidden = !allowed()?.ctl || at === undefined || !navigator.geolocation;
  if (!finding) $('wheresub').textContent = `For the weather at home. ${town || at ? `Now set to ${town || at}. ` : ''}Tap it while you're there.`;
}
let finding = false;
$('where').onclick = async () => {
  if (finding) return;
  finding = $('where').disabled = true;
  $('wheresub').textContent = 'Finding you…';
  try {
    const { coords: c } = await new Promise((yes, no) => navigator.geolocation.getCurrentPosition(yes, no, { timeout: 20e3, maximumAge: 6e4 })).catch(e => {
      throw new Said(e.code === 1 ? "Your iPhone doesn't let this page have your location. Allow it in Settings, under Privacy & Security, Location Services." : "Your iPhone couldn't tell where it is. Try again.");
    });
    town = (await tell('place', { la: Math.round(c.latitude * 1000) / 1000, lo: Math.round(c.longitude * 1000) / 1000 })).where;
    say(`The Echo's weather is now for ${town}`, 5000);
  } catch (e) { say(words(e), 8000); }
  finding = $('where').disabled = false;
  drawWhere();
};

// ---- alarms, reminders and timers ----

function toggle(on, name, flip) {
  const b = button('', flip);
  b.setAttribute('role', 'switch'); b.setAttribute('aria-checked', !!on); b.setAttribute('aria-label', name);
  b.append(make('i'));
  return b;
}

function drawClock() {
  $('reminds').hidden = !('rem' in (allowed() || {}));
  if (!choosing) $('reminds').setAttribute('aria-checked', !!allowed()?.rem);
  const all = $('alarmlist'), t = $('timerlist');
  if (!clock) { all.replaceChildren(make('p', 'empty', 'Asking the Echo…')); t.replaceChildren(); $('alloff').hidden = true; return; }
  $('alloff').hidden = !clock.off;
  const gone = since(), next = a => a.zz || a.in || Infinity;
  all.replaceChildren(...[...clock.al].sort((a, b) => next(a) - next(b) || a.h - b.h || a.m - b.m).map(a => {
    const row = make('div', 'item' + (a.on && !(clock.off && !a.r) ? '' : ' off')), open = button('', () => edit(a), 'open'), about = [];
    if (a.r) about.push(time(a));
    about.push(a.d ? days(a.d) : a.dt ? dated(a.dt) : 'Once');
    if (!a.r && a.w) about.unshift(a.w);
    if (a.zz) about.push('snoozed, rings ' + until(a.zz - gone));
    else if (a.skip) about.push(`skips ${dated(a.skip)}`);
    else if (a.on && a.in) about.push(until(a.in - gone));
    if (a.r) open.classList.add('say');
    open.append(make('b', '', a.r ? a.w : time(a)), make('small', '', about.join(' · ')));
    row.append(open, toggle(a.on, `${a.r ? 'Reminder' : 'Alarm'} ${a.w || ''} ${time(a)}`, () => { a.on = !a.on; draw(); act('alarm.on', { i: a.i, on: a.on }); }));
    return row;
  }));
  if (!clock.al.length) all.append(make('p', 'empty', 'Nothing is set.'));
  t.replaceChildren(...clock.tm.map(c => {
    const box = make('div', 'count'), b = make('b', '', left(c.left - (c.on ? gone : 0)));
    b.dataset.left = c.on ? c.left : '';
    box.append(b, make('small', '', (c.n || 'Timer') + (c.on ? '' : ', paused')));
    if (c.own) {
      const keys = make('div');
      keys.append(button(c.on ? 'Pause' : 'Resume', () => act(c.on ? 'timer.pause' : 'timer.resume', { i: c.i })),
        button('+1 min', () => act('timer.add', { i: c.i, secs: 60 })), button('Cancel', () => act('timer.cancel', { i: c.i })));
      box.append(keys);
    }
    return box;
  }));
}
setInterval(() => { // the counting is done here
  if (now() !== 'alarms' || !clock || document.hidden) return;
  const gone = since();
  for (const b of $('timerlist').querySelectorAll('b')) if (b.dataset.left) {
    const s = b.dataset.left - gone;
    b.textContent = left(s);
    if (s < -2 && !ringing) look('alarms'); // it has ended, and the Echo's word of that was lost
  }
}, 500);

let choosing = false, toAlarms = opened === '#a';
async function choose(on, itself) {
  choosing = true;
  $('reminds').setAttribute('aria-checked', on);
  try { await reminds(on); } catch (e) { if (!itself) say(words(e), 6000); }
  choosing = false;
  draw();
}
$('reminds').onclick = () => { if (!choosing) choose(!allowed().rem); };
navigator.serviceWorker?.addEventListener('message', e => { if (e.data?.alarms && allowed()?.ctl && now() !== 'talk') go('alarms'); });

$('allon').onclick = () => act('alarm.all', { on: true });

let key = '';
async function startTimer(secs, w = '') {
  key ||= newID(); // the same until it is set, so that a lost answer does not set two
  if (await act('timer.start', { secs, w, k: key }, 'Timer started')) { key = ''; $('minutes').value = $('timername').value = ''; }
}
for (const m of [5, 10, 15, 20, 30]) $('lengths').append(button(`${m} min`, () => { key = ''; startTimer(m * 60, $('timername').value.trim()); }));
$('minutes').oninput = $('timername').oninput = () => { key = ''; };
$('timer').onsubmit = e => {
  e.preventDefault();
  const m = Number($('minutes').value);
  if (!(m > 0)) { say('How many minutes?'); $('minutes').focus(); return; }
  document.activeElement?.blur();
  startTimer(Math.round(m * 60), $('timername').value.trim());
};

// ---- one alarm or reminder ----

let it = null, mask = 0;
DAY.forEach((d, i) => $('days').append(Object.assign(button(d.toLocaleDateString([], { weekday: 'narrow' }), () => { mask ^= 1 << i; drawDays(); }), { ariaLabel: d.toLocaleDateString([], { weekday: 'long' }) })));
for (const [m, w] of [[10, '10 min'], [30, '30 min'], [60, '1 hour'], [120, '2 hours']]) $('soons').append(button(w, () => keep({ in: m })));
$('weekdays').onclick = () => { mask = 62; drawDays(); };
$('everyday').onclick = () => { mask = 127; drawDays(); };
$('once').onclick = () => { mask = 0; drawDays(); };

function drawDays() {
  [...$('days').children].forEach((b, i) => b.setAttribute('aria-pressed', !!(mask & 1 << i)));
  $('weekdays').setAttribute('aria-pressed', mask === 62);
  $('everyday').setAttribute('aria-pressed', mask === 127);
  $('once').setAttribute('aria-pressed', !mask);
  $('on').hidden = !!mask;
}

function edit(a) {
  it = a;
  const p = n => String(n).padStart(2, '0');
  $('edittitle').textContent = `${a.i ? 'Change' : 'New'} ${a.r ? 'reminder' : 'alarm'}`;
  $('whatlabel').textContent = a.r ? 'Remind me to' : 'Name (optional)';
  $('what').value = a.w || '';
  $('what').placeholder = a.r ? 'Take the trash out' : 'Work';
  $('soon').hidden = !a.r || !!a.i;
  $('at').value = 'h' in a ? `${p(a.h)}:${p(a.m)}` : '';
  mask = a.d || 0;
  $('date').min = clock?.today || '';
  $('date').value = a.dt || '';
  $('snoozes').hidden = !!a.r;
  const own = clock?.s || 10;
  $('snooze').replaceChildren(...[0, 5, 10, 15, 20, 30, a.s || 0].filter((m, i, l) => l.indexOf(m) === i).map(m => make('option', '', m ? `${m} minutes` : `As usual, ${own} minutes`, { value: m })));
  $('snooze').value = a.s || 0;
  $('skip').hidden = !a.can;
  $('skip').textContent = a.skip ? `Ring ${dated(a.skip)} after all` : 'Skip only the next one';
  $('delete').hidden = !a.i;
  $('delete').textContent = 'Delete';
  $('editsays').textContent = '';
  drawDays();
  page('edit');
  document.querySelector('main').scrollTop = 0;
}

let keeping = false;
async function keep(more) {
  if (keeping) return;
  const w = $('what').value.trim();
  if (it.r && !w) { $('editsays').textContent = 'What should the reminder say?'; $('what').focus(); return; }
  if (!more && !$('at').value) { $('editsays').textContent = 'Choose a time first.'; return; }
  keeping = $('keep').disabled = true;
  $('editsays').textContent = 'Saving…';
  try {
    await tell('alarm.save', { i: it.i || '', r: !!it.r, w, at: $('at').value.slice(0, 5), d: more ? 0 : mask, dt: more || mask ? '' : $('date').value, s: Number($('snooze').value), ...more });
    if (now() === 'edit') go('alarms');
    say(it.r ? 'The reminder is set' : 'The alarm is set');
  } catch (e) { $('editsays').textContent = words(e); }
  keeping = $('keep').disabled = false;
}
$('what').oninput = $('at').oninput = () => { $('editsays').textContent = ''; };
$('edit').onsubmit = e => { e.preventDefault(); document.activeElement?.blur(); keep(); };
$('newalarm').onclick = () => edit({ h: 7, m: 0 });
$('newremind').onclick = () => edit({ r: true });
$('cancel').onclick = () => go('alarms');
$('skip').onclick = async () => { if (await act('alarm.skip', { i: it.i, on: !it.skip }, it.skip ? 'It rings after all' : 'The next one is skipped') && now() === 'edit') go('alarms'); };
let sure = 0;
$('delete').onclick = async () => {
  if (Date.now() - sure > 4000) { sure = Date.now(); $('delete').textContent = 'Tap again to delete'; return; }
  sure = 0;
  if (await act('alarm.delete', { i: it.i }, 'Deleted') && now() === 'edit') go('alarms');
};

// ---- lists ----

function drawLists() {
  const l = lists?.find(l => l.i === list) || lists?.[0];
  $('add').hidden = !l;
  if (!l) { $('items').replaceChildren(make('p', 'empty', 'Asking the Echo…')); return; }
  list = l.i;
  $('listnames').replaceChildren(...lists.map(o => { const b = button(o.it.length ? `${o.n} ${o.it.length}` : o.n, () => { list = o.i; draw(); }); b.setAttribute('aria-pressed', o === l); return b; }));
  $('item').placeholder = `Add to ${l.n}`;
  $('item').setAttribute('aria-label', `Add to ${l.n}`);
  $('items').replaceChildren(...l.it.map(o => {
    const row = make('div', 'item' + (o.gone ? ' gone' : '')), b = button('', () => { if (!o.gone) { o.gone = true; draw(); act('list.done', { l: l.i, i: o.i }).then(ok => { if (!ok) { o.gone = false; draw(); } }); } });
    b.append(make('i'), make('span', '', o.t));
    b.setAttribute('aria-label', `Take ${o.t} off the list`);
    row.append(b);
    return row;
  }));
  if (!l.it.length) $('items').append(make('p', 'empty', 'Nothing on it.'));
  $('undo').hidden = !l.u;
  $('undo').textContent = `Put ${l.u} back`;
}
$('undo').onclick = () => act('list.undo', { l: list });
$('add').onsubmit = async e => {
  e.preventDefault();
  const w = $('item').value.trim();
  if (!w) return;
  $('item').value = ''; // for the next one, typed while this goes
  if (!await act('list.add', { l: list, w })) $('item').value ||= w;
};

// ---- music and volume ----

let sliding = false, sent = 0;
function drawSound() {
  const s = sound?.song;
  $('songname').textContent = !sound ? 'Asking the Echo…' : s ? s.t : 'Nothing is playing';
  $('songby').textContent = s?.a || '';
  for (const id of ['prev', 'play', 'next']) $(id).disabled = !s;
  $('play').setAttribute('aria-label', s?.on ? 'Pause' : 'Play');
  $('playicon').setAttribute('d', s?.on ? 'M8 5v14M16 5v14' : 'M7 4v16l13-8z');
  $('volume').disabled = !sound;
  if (!sound || sliding) return;
  $('volume').value = sound.mu ? 0 : sound.v;
  level();
}
function level() {
  $('volumeis').textContent = `${$('volume').value}%`;
  $('volume').style.setProperty('--is', `${$('volume').value}%`);
}
$('volume').oninput = () => { sliding = true; level(); };
$('volume').onchange = async () => { // once it is let go of
  const n = ++sent;
  await act('sound.volume', { v: Number($('volume').value) });
  if (n === sent) { sliding = false; sound && (sound.v = Number($('volume').value), sound.mu = false); draw(); }
};
$('play').onclick = () => act(sound.song.on ? 'sound.pause' : 'sound.resume', {});
$('prev').onclick = () => act('sound.previous', {});
$('next').onclick = () => act('sound.next', {});

if (allowed()) document.dispatchEvent(new CustomEvent('echo-can'));
