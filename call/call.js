// The phone's side of a call with the Echo. The other side is echod/internal/feature/handset, and the first
// half of this file is its seal.go and relay.go again; page_test.go holds the two together.

// Public relays that pass the first notes on; the Echo has the same list (relay.go says why there are several).
const RELAYS = ['wss://relay.snort.social', 'wss://relay.primal.net', 'wss://relay.nostr.net', 'wss://nostr.sathoarder.com', 'wss://nostr.data.haus'];
const KIND = 27483;
const STUN = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];
const FRESH = 90e3, GATHER = 2500, CONNECT = 20e3;

// ---- sealing ----

const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = b => { let s = ''; for (const c of new Uint8Array(b)) s += String.fromCharCode(c); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
const raw = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const hex = b => [...b].map(c => c.toString(16).padStart(2, '0')).join('');
const random = n => crypto.getRandomValues(new Uint8Array(n));
const newID = () => b64(random(12));

async function derive(key, what) {
  const k = await crypto.subtle.importKey('raw', key, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: enc.encode('jarvis-handset/1'), info: enc.encode(what) }, k, 256));
}
async function keysOf(key) {
  const aes = async w => crypto.subtle.importKey('raw', await derive(key, w), 'AES-GCM', false, ['encrypt', 'decrypt']);
  const topic = async w => hex((await derive(key, w)).slice(0, 20));
  return { toEcho: await topic('topic to echo'), toPhone: await topic('topic to phone'), sealEcho: await aes('seal to echo'), sealPhone: await aes('seal to phone') };
}
const pairedKey = (code, mine) => { const b = new Uint8Array(code.length + mine.length); b.set(code); b.set(mine, code.length); return derive(b, 'paired'); };
const through = async (b, t) => new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(t)).arrayBuffer());

async function seal(k, note) {
  const iv = random(12);
  const c = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, await through(enc.encode(JSON.stringify(note)), new CompressionStream('deflate-raw'))));
  const out = new Uint8Array(12 + c.length);
  out.set(iv); out.set(c, 12);
  return b64(out);
}
async function unseal(k, s) {
  const b = raw(s.trim());
  const z = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b.subarray(0, 12) }, k, b.subarray(12));
  return JSON.parse(dec.decode(await through(new Uint8Array(z), new DecompressionStream('deflate-raw'))));
}

// ---- the relays ----

// A relay takes only what is signed (BIP 340). The key is made up each time the page opens and stands for
// nobody; what counts is the seal inside. Don't use this arithmetic for a key that matters.
const signer = (() => {
  const P = 2n ** 256n - 2n ** 32n - 977n, N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
  const G = [0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n, 0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n];
  const mod = (a, m = P) => { a %= m; return a < 0n ? a + m : a; };
  const inverse = a => { let [r, s, x, y] = [mod(a), P, 1n, 0n]; while (s) { const q = r / s; [r, s, x, y] = [s, r - q * s, y, x - q * y]; } return mod(x); };
  const add = (a, b) => {
    if (!a) return b;
    if (!b) return a;
    if (a[0] === b[0] && a[1] !== b[1]) return null;
    const l = a[0] === b[0] ? mod(3n * a[0] * a[0] * inverse(2n * a[1])) : mod((b[1] - a[1]) * inverse(b[0] - a[0]));
    const x = mod(l * l - a[0] - b[0]);
    return [x, mod(l * (a[0] - x) - a[1])];
  };
  const times = k => { let r = null; for (let q = G; k; k >>= 1n, q = add(q, q)) if (k & 1n) r = add(r, q); return r; };
  const num = b => BigInt('0x' + hex(b)), bytes = n => Uint8Array.from(n.toString(16).padStart(64, '0').match(/../g), c => parseInt(c, 16));
  const sha = async (...parts) => new Uint8Array(await crypto.subtle.digest('SHA-256', await new Blob(parts).arrayBuffer()));
  const tagged = async (tag, ...parts) => { const t = await sha(enc.encode(tag)); return sha(t, t, ...parts); };
  let own;
  return async (topic, content) => {
    if (!own) {
      let d = num(random(32)) % (N - 1n) + 1n;
      const p = times(d);
      if (p[1] & 1n) d = N - d;
      own = { d, px: bytes(p[0]) };
    }
    const { d, px } = own, e = { pubkey: hex(px), created_at: Math.floor(Date.now() / 1000), kind: KIND, tags: [['x', topic]], content };
    const id = await sha(enc.encode(JSON.stringify([0, e.pubkey, e.created_at, e.kind, e.tags, e.content])));
    let k = num(await tagged('BIP0340/nonce', bytes(d ^ num(await tagged('BIP0340/aux', random(32)))), px, id)) % N;
    const r = times(k), rx = bytes(r[0]);
    if (r[1] & 1n) k = N - k;
    const s = bytes(mod(k + num(await tagged('BIP0340/challenge', rx, px, id)) * d, N));
    return { id: hex(id), ...e, sig: hex(rx) + hex(s) };
  };
})();

const NOWAY = () => new Said(navigator.onLine === false ? 'This phone is offline.' : "None of the free services that find the Echo is answering. Try again in a few minutes.");
const REFUSED = "The free services that find the Echo wouldn't pass the message on. Try again in a few minutes.";
const SILENT = "The Echo isn't answering. Check that it's on and connected to Wi-Fi.";

// A line is this phone's connections to them under one key: it listens for the Echo's notes on all of them,
// and writes to all of them. Any one that works is enough.
class Line {
  constructor(key, got) {
    this.got = got; this.seen = new Set(); this.waits = new Map(); this.keys = keysOf(key);
    this.on = new Map(); // by address: { ws, up }
    this.sent = []; // written lately, for a relay that is slow to open
    this.tries = {};
  }

  // open settles once any of them listens.
  open() {
    if (this.up) return this.up;
    this.up = this.keys.then(k => new Promise((yes, no) => {
      let left = RELAYS.length;
      for (const url of RELAYS) this.connect(url, k, yes, () => { if (!--left) no(new Error('no relay')); });
    }));
    this.up.catch(() => {});
    return this.up;
  }
  connect(url, k, yes, no) {
    if (this.closed) return no();
    let ws;
    try { ws = new WebSocket(url); } catch { return no(); }
    const own = { ws, up: false };
    this.on.set(url, own);
    ws.onopen = () => ws.send(JSON.stringify(['REQ', 'notes', { kinds: [KIND], '#x': [k.toPhone] }]));
    ws.onmessage = e => {
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      if (m[0] === 'EOSE' && !own.up) {
        own.up = true;
        this.tries[url] = 0;
        for (const s of this.sent) if (Date.now() - s.at < 12e3) this.put(ws, s);
        yes();
      }
      if (m[0] === 'EVENT' && typeof m[2]?.content === 'string') this.note(k, m[2].content);
      if (m[0] === 'OK') { const s = this.sent.find(s => s.event.id === m[1]); if (s) s[m[2] ? 'taken' : 'refused']++; }
      if (m[0] === 'OK' && !m[2] || m[0] === 'CLOSED' || m[0] === 'NOTICE') console.warn(url, m[0], m.at(-1));
      if (m[0] === 'CLOSED') ws.close();
    };
    ws.onclose = () => {
      no();
      if (this.on.get(url) !== own) return;
      this.on.delete(url);
      if (this.closed || !this.got) return;
      const n = this.tries[url] = (this.tries[url] || 0) + 1;
      setTimeout(() => { if (!document.hidden && !this.on.has(url)) this.connect(url, k, () => {}, () => {}); }, Math.min(60e3, 1000 * 2 ** n));
    };
  }
  put(ws, s) { ws.send(JSON.stringify(['EVENT', s.event])); s.put++; }
  drop() { const was = [...this.on.values()]; this.on.clear(); for (const o of was) o.ws.close(); }
  close() { this.closed = true; this.drop(); }
  // Again, because a phone that slept may have connections that are only thought to be there.
  renew() { this.up = null; this.drop(); return this.open(); }

  async note(k, s) {
    let n;
    try { n = await unseal(k.sealPhone, s); } catch { return; }
    const w = this.waits.get(n.i);
    if (w) { this.waits.delete(n.i); this.seen.add(n.i); w(n); return; }
    if (Math.abs(Date.now() - n.at) > FRESH || this.seen.has(n.i)) return;
    this.seen.add(n.i);
    this.got?.(n);
  }
  async write(body) {
    const s = { event: await signer((await this.keys).toEcho, body), at: Date.now(), put: 0, taken: 0, refused: 0 };
    this.sent = [...this.sent.slice(-9), s];
    const all = () => { for (const o of this.on.values()) if (o.up && o.ws.readyState === 1) this.put(o.ws, s); };
    all();
    if (s.put) return s;
    // Each that opens from here on is given it as it opens.
    const end = Date.now() + 9000;
    if (!this.on.size) await within(this.renew(), 9000, '').catch(() => {});
    while (!s.put && this.on.size && Date.now() < end) await new Promise(r => setTimeout(r, 50));
    if (!s.put) throw NOWAY();
    return s;
  }
  async say(note) { await this.write(await seal((await this.keys).sealEcho, { i: newID(), at: Date.now(), ...note })); }

  // ask is say, and waits for the note that answers it. Half way through it is written once more on new
  // connections; the Echo acts on the same note only once.
  async ask(note, ms) {
    const i = newID();
    const back = new Promise(r => this.waits.set(i, r));
    try {
      const body = await seal((await this.keys).sealEcho, { ...note, i, at: Date.now() });
      await this.write(body);
      try { return await within(back, ms / 2, SILENT); } catch {}
      await within(this.renew(), 9000, '').catch(() => { throw NOWAY(); });
      const s = await this.write(body);
      try { return await within(back, ms / 2, SILENT); } catch (e) { throw s.refused && !s.taken ? new Said(REFUSED) : e; }
    } finally { this.waits.delete(i); }
  }
}
class Said extends Error {} // an error in words for the person
const within = (p, ms, words) => { let t; return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(new Said(words)), ms); })]).finally(() => clearTimeout(t)); };

// ---- what is kept ----

const $ = id => document.getElementById(id);
const load = () => { try { return JSON.parse(localStorage.getItem('echo')); } catch { return null; } };
const save = e => localStorage.setItem('echo', JSON.stringify(e));
const used = () => { try { return JSON.parse(localStorage.getItem('used')) || []; } catch { return []; } };
let echo = load(), line = null, code = null, call = null, ringing = null, can = null;

const page = name => { document.body.dataset.page = name; };
const tell = words => { $('line').textContent = words; };
const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) || navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;

function readCode(s) {
  const m = /#p=([\w-]{43})(?![\w-])/.exec(s || '');
  return m && raw(m[1]);
}

function home(words = '') {
  ringing = null;
  $('echo').textContent = echo.name;
  tell(words);
  $('bell').hidden = rings() === 'on' || rings() === 'never';
  offer();
  page('home');
}

// rings is whether the Echo can ring this phone with the page closed, and if not, what is in the way: nobody
// was asked yet, it was turned down, or on an iPhone the page is in Safari, which takes no notifications there.
function rings() {
  if (apple && !standalone) return 'safari';
  if (!('PushManager' in window) || !('Notification' in window)) return 'never';
  if (Notification.permission === 'denied') return 'denied';
  return Notification.permission === 'granted' && echo.push ? 'on' : 'ask';
}
const BELLSAY = {
  ask: 'Tap Allow when your phone asks. Then it rings here even when Jarvis is closed.',
  denied: 'Notifications are off for Jarvis, so it only rings while Jarvis is open. Turn them on in Settings, Notifications, Jarvis. Then open Jarvis again.',
  safari: 'In Safari it only rings while this page is open. To change that, tap Pair a phone on the Echo, point the Camera at the new code, and add Jarvis to your Home Screen.',
};
function bells() {
  localStorage.setItem('belled', '1');
  $('bellsay').textContent = BELLSAY[rings()] || BELLSAY.ask;
  $('allow').hidden = rings() !== 'ask';
  $('allow').disabled = false;
  $('later').textContent = rings() === 'ask' ? 'Not now' : 'OK';
  page('bells');
}
// Asked once by itself: after pairing, or the next time a phone paired before is opened.
const unasked = () => rings() === 'ask' && !localStorage.getItem('belled');

function listen() {
  line?.close();
  line = new Line(raw(echo.key), n => {
    if (n.t === 'ring') ring({ c: n.c, n: n.n, at: n.at });
    if (n.t === 'ringoff' && ringing?.c === n.c) home('Missed call');
    if (n.t === 'moved' && !call && !ringing) sight(n.c);
    if (n.t === 'now') document.dispatchEvent(new CustomEvent('echo-now', { detail: n.d }));
  });
  line.open().then(ask).catch(() => {});
}

// ---- beside calls: what this Echo and this phone can do ----

// ask learns it. An Echo from before there was more than calls does not answer, and nothing more is offered.
// Tapped again and again, it asks once every few seconds: the relays are other people's.
let asked = 0, again = 0;
async function ask() {
  const l = line, wait = asked + 4000 - Date.now();
  if (wait > 0) { again ||= setTimeout(() => { again = 0; if (line) ask(); }, wait); return; }
  asked = Date.now();
  try {
    const n = await l.ask({ t: 'state' }, 9000);
    if (l === line) allow(n);
  } catch {}
}
function allow(n) {
  if (n.t !== 'state' || !n.f) return;
  can = n.f;
  if (ringing && can.ring && can.ring !== ringing.c) home('Missed call'); // an Echo from before this says nothing of it
  if (!can.push && echo.push) { echo.push = ''; save(echo); keepRinging(); } // the Echo has lost where to ring
  offer();
  document.dispatchEvent(new CustomEvent('echo-can'));
}
const OFFWHY = { muted: "The Echo's mute button is on, so its camera is off", closed: "The Echo's camera cover is closed", none: 'The Echo has no camera to use' };
const HOWTO = 'Allow it on the Echo first: Calls, then Your phones';
function offer() {
  document.body.classList.toggle('more', !!can);
  $('more').hidden = !can;
  $('which').hidden = !!can;
  if (!can) return;
  if (document.activeElement !== $('from')) $('from').value = echo.me ?? can.me ?? '';
  $('look').querySelector('small').textContent = can.look ? 'See and hear the room, with no chime' : HOWTO;
  $('out').setAttribute('aria-checked', !!can.out);
  $('outsub').textContent = !can.alerts ? HOWTO : can.out ? OFFWHY[can.why] || "You'll get a picture if something moves" : 'Get a picture if something moves at home';
  $('latest').hidden = !can.alerts;
  $('latest').textContent = 'What moved lately';
}

async function toggleOut() {
  if (!can.alerts) { tell(''); $('outsub').textContent = `${HOWTO}.`; return ask(); }
  const on = !can.out;
  try {
    if (on) { // only a phone that takes notifications can be told
      if (!('Notification' in window) || await Notification.requestPermission() !== 'granted') throw new Said('Notifications are off for Jarvis, so it could not tell you. Turn them on in Settings.');
      $('outsub').textContent = 'One moment…';
      echo.push = ''; // told again, in case the Echo has lost it
      await subscribe();
      $('bell').hidden = true;
    }
    allow(await line.ask({ t: 'out', o: on }, 10e3));
    if (on && can.out && !can.why) $('outsub').textContent = 'Watching starts in 2 minutes';
  } catch (e) { offer(); $('outsub').textContent = e instanceof Said ? e.message : 'That did not work. Try again.'; }
}

// reminds has reminders come to this phone too, or not. What was chosen is kept, so that it is asked for only once
// by itself (control.js).
export async function reminds(on) {
  if (on) {
    if (!('Notification' in window) || !('PushManager' in window)) throw new Said('Add this page to your Home Screen first. Only then can an iPhone be notified.');
    if (await Notification.requestPermission() !== 'granted') throw new Said('Notifications are off for Jarvis. Turn them on in Settings.');
    echo.push = ''; // told again, in case the Echo has lost it
    await subscribe();
    $('bell').hidden = true;
  }
  allow(await line.ask({ t: 'reminds', o: on }, 10e3));
  echo.rem = on;
  save(echo);
}
export const remindsChosen = () => echo?.rem !== undefined;

// naming keeps the name announcements are from. One that was cleared is the Echo's guess again.
function naming() {
  const me = $('from').value.trim();
  if (me) echo.me = me; else delete echo.me;
  save(echo);
}

let sending = 0;
async function announce(e) {
  e.preventDefault();
  const w = $('words').value.trim();
  if (!w || sending) return;
  const me = $('from').value.trim();
  if (!me) { $('sent').textContent = 'Add your name, so Jarvis can say who sent it.'; $('from').focus(); return; }
  naming();
  sending = 1;
  $('send').disabled = true;
  $('sent').textContent = 'Sending…';
  try {
    const n = await line.ask({ t: 'say', w, n: me }, 12e3);
    $('sent').textContent = n.m === 'aloud' ? 'Jarvis is saying it now' : "It's on the Echo's screen. It wasn't said aloud, because the Echo is set to be quiet.";
    $('words').value = '';
    $('words').blur();
  } catch (x) { $('sent').textContent = x instanceof Said ? x.message : 'That did not work. Try again.'; }
  sending = 0;
  $('send').disabled = false;
}

// sight shows what moved: the one asked for, or the latest.
let picked = '';
async function sight(id) {
  const l = line, img = $('sightpic');
  picked = id || '';
  img.hidden = true;
  $('sightat').textContent = '';
  $('earlier').textContent = '';
  $('sightline').textContent = 'Getting the picture…';
  page('sight');
  const here = () => l === line && document.body.dataset.page === 'sight' && picked === (id || '');
  const at = t => new Date(t).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
  try {
    const list = (await l.ask({ t: 'sights' }, 12e3)).l || [];
    if (!here()) return;
    const it = list.find(s => s.i === id) || !id && list[0];
    for (const s of list) if (s !== it) {
      const b = document.createElement('button');
      b.className = 'plain';
      b.textContent = at(s.at);
      b.onclick = () => sight(s.i);
      $('earlier').append(b);
    }
    if (!it) { $('sightline').textContent = id ? 'The Echo no longer has that picture. It keeps them for a day, or until it restarts.' : 'Nothing has moved while you were out.'; return; }
    $('sightat').textContent = at(it.at);
    const n = await l.ask({ t: 'sight', c: it.i }, 15e3);
    if (!here()) return;
    $('sightline').textContent = n.j ? '' : 'There is no picture of it.';
    if (n.j) {
      if (img.src) URL.revokeObjectURL(img.src);
      img.src = URL.createObjectURL(new Blob([raw(n.j)], { type: 'image/jpeg' }));
      img.hidden = false;
    }
  } catch (e) { if (here()) $('sightline').textContent = e instanceof Said ? e.message : 'That did not work. Try again.'; }
}

export const opened = location.hash; // what a notification opened the page on: start takes it away
function start() {
  const h = location.hash, r = /^#r=(.+)/.exec(h), m = /^#m=([\w-]+)$/.exec(h);
  code = readCode(h);
  if (code && echo && used().includes(b64(code))) code = null; // the icon keeps the link it was made from
  if (code) {
    if (apple && !standalone) return page('install');
    return askName();
  }
  if (!echo) return page('nocode');
  if (h) history.replaceState(null, '', location.pathname);
  listen();
  home();
  if (m) sight(m[1]);
  if (r) try { ring(JSON.parse(decodeURIComponent(r[1]))); } catch {}
  keepRinging().then(() => { if (document.body.dataset.page === 'home' && !r && !m && unasked()) bells(); });
}

function askName() {
  $('name').value ||= apple ? (/iPad|Mac/.test(navigator.platform) ? 'My iPad' : 'My iPhone') : 'My phone';
  $('pair').disabled = false;
  $('pair').textContent = 'Pair';
  page('pair');
}

// ---- pairing ----

let half = null; // the same one for every try with one code, so a lost answer costs nothing
async function pair() {
  $('pair').disabled = true;
  $('pair').textContent = 'Pairing…';
  half ||= random(32);
  const l = new Line(code);
  try {
    let n;
    for (let i = 0; !n; i++) try {
      n = await l.ask({ t: 'pair', k: b64(half), n: $('name').value.trim() }, 8000);
    } catch (e) { if (i) throw e; }
    echo = { key: b64(await pairedKey(code, half)), name: n.n || 'Jarvis', signer: n.v || '' };
    save(echo);
    const icon = readCode(location.hash);
    localStorage.setItem('used', JSON.stringify([b64(code), icon && b64(icon)]));
    code = half = null;
    if (!standalone) history.replaceState(null, '', location.pathname);
    listen();
    home('Paired');
    localStorage.removeItem('belled');
    if (unasked()) bells();
  } catch (e) {
    $('pair').disabled = false;
    $('pair').textContent = 'Try again';
    if (!(e instanceof Said)) console.error(e);
    alertLine(e instanceof Said ? (e.message === SILENT ? `${e.message} Its code works for one phone, for ten minutes.` : e.message) : `That did not work (${e.name}: ${e.message}).`);
  } finally { l.close(); }
}
function alertLine(words) {
  let p = document.querySelector('[data-for=pair] p') || $('pair').insertAdjacentElement('beforebegin', document.createElement('p'));
  p.setAttribute('role', 'alert');
  p.textContent = words;
}

// ---- being rung ----

const worker = 'serviceWorker' in navigator ? navigator.serviceWorker.register('sw.js').catch(() => null) : Promise.resolve(null);

async function subscribe() {
  const reg = await worker && await navigator.serviceWorker.ready;
  if (!reg || !echo.signer) throw new Said("This browser can't be rung.");
  let s = await reg.pushManager.getSubscription();
  // One made for another Echo, or this one before it was paired again, is signed with a key it no longer has.
  if (s && s.options?.applicationServerKey && b64(s.options.applicationServerKey) !== echo.signer) { await s.unsubscribe(); s = null; }
  s ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: raw(echo.signer) });
  const mark = `${s.endpoint} ${new Date().toDateString()}`; // told again once a day, in case the Echo has lost it
  if (echo.push === mark) return;
  await line.ask({ t: 'push', pu: { e: s.endpoint, p: b64(s.getKey('p256dh')), a: b64(s.getKey('auth')) } }, 8000);
  echo.push = mark;
  save(echo);
}
async function keepRinging() {
  if ('Notification' in window && Notification.permission === 'granted') try { await subscribe(); $('bell').hidden = true; if (document.body.dataset.page === 'bells') home('The Echo can ring this phone now'); } catch (e) { console.warn('ringing', e); }
}

function ring(r) {
  if (!echo || call || !r?.c || Date.now() - r.at > 60e3) return;
  ringing = r;
  asked = 0;
  if (line) ask(); // it may be over: a phone that slept hears of a call, and not always of its end
  $('who').textContent = r.n || echo.name;
  page('ring');
  clearTimeout(ring.t);
  ring.t = setTimeout(() => { if (ringing === r) home('Missed call'); }, 45e3);
  navigator.vibrate?.([400, 200, 400]);
}

// ---- a call ----

// Tones while the Echo rings: made here, so that they need no file.
class Tone {
  constructor() { this.ctx = new (window.AudioContext || window.webkitAudioContext)(); this.ctx.resume(); }
  note(hz, at, long, loud = .12) {
    const o = this.ctx.createOscillator(), g = this.ctx.createGain(), t = this.ctx.currentTime + at;
    o.frequency.value = hz;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(loud, t + .03); g.gain.exponentialRampToValueAtTime(.0008, t + long);
    o.connect(g).connect(this.ctx.destination); o.start(t); o.stop(t + long);
  }
  ring() { const go = () => { this.note(523, 0, .9); this.note(659, .18, 1.1); }; go(); this.t = setInterval(go, 2600); }
  quiet() { clearInterval(this.t); this.t = 0; }
  close() { this.quiet(); this.ctx.close().catch(() => {}); }
}

const WHY = { muted: "The Echo's camera is off while its mute button is on", closed: "The Echo's camera cover is closed", off: 'The camera was hidden on the Echo', none: 'The Echo has no picture to send' };
const LOST = 'The connection was lost';
const OVER = { nolook: "Pet or baby view isn't allowed for this phone. Allow it on the Echo, under Calls, Your phones.", busy: 'The Echo is on another call', quiet: "The Echo is on Do Not Disturb, so it didn't ring", declined: 'Declined on the Echo', missed: 'No answer', bye: 'Call ended' };

const ENDED = { busy: 'Another phone is looking in already', quiet: 'The Echo is on Do Not Disturb, so nobody can look in', bye: 'Stopped on the Echo' }; // of a quiet look

const HEAR = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
const see = facing => ({ facingMode: facing, width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 15 } });

class Call {
  // Everything the browser only allows inside a tap is here, before anything is waited for.
  constructor(mode, id) {
    this.mode = mode; this.id = id;
    this.quiet = mode === 'look'; // it only looks and listens, all the way through
    this.up = false; this.facing = 'user';
    // From the start, or an iPhone goes from only playing to also hearing in the middle of it.
    if (navigator.audioSession && !this.quiet) try { navigator.audioSession.type = 'play-and-record'; } catch {}
    this.tone = new Tone();
    const pc = this.pc = new RTCPeerConnection({ iceServers: STUN });
    this.sound = pc.addTransceiver('audio', { direction: 'sendrecv' });
    const some = RTCRtpReceiver.getCapabilities?.('audio')?.codecs.filter(c => /G722|PCMU/i.test(c.mimeType)).sort((a, b) => /G722/i.test(b.mimeType) - /G722/i.test(a.mimeType));
    if (some?.length) this.sound.setCodecPreferences?.(some);
    this.words = pc.createDataChannel('c');
    this.pics = pc.createDataChannel('v', { ordered: false, maxPacketLifeTime: 250 });
    this.pics.binaryType = 'arraybuffer';
    this.words.onmessage = e => { try { this.heard(JSON.parse(e.data)); } catch (x) { console.warn(x); } };
    this.words.onclose = () => this.end(this.quiet ? LOST : 'Call ended');
    this.pics.onmessage = e => this.draw(e.data);
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed') this.end(this.met ? LOST : "Found the Echo, but this network won't let the two connect. Try Wi-Fi.");
      if (pc.connectionState === 'disconnected') this.state('Reconnecting…');
      if (pc.connectionState === 'connected' && this.met) this.state(this.last || '');
    };
    const a = $('voice');
    a.srcObject = new MediaStream([this.sound.receiver.track]);
    a.play().catch(() => {});
    $('peer').textContent = echo.name;
    $('talk').className = '';
    this.buttons();
    this.state(mode === 'drop' ? 'Dropping in…' : 'Connecting…');
    $('mic').hidden = $('cam').hidden = this.quiet;
    $('end').lastElementChild.textContent = this.quiet ? 'Stop' : 'End';
    page('talk');
    navigator.wakeLock?.request('screen').then(l => { if (this.over) l.release(); else this.lock = l; }).catch(() => {});
  }
  state(words) { $('state').textContent = words; }
  buttons() {
    $('mic').setAttribute('aria-pressed', !!this.talking);
    $('mic').lastElementChild.textContent = this.mode === 'drop' && !this.mic ? 'Talk' : this.talking ? 'Mic on' : 'Muted';
    $('cam').setAttribute('aria-pressed', !!this.seen);
    $('flip').hidden = !this.seen;
    $('me').hidden = !this.seen;
  }

  async run() {
    try {
      // A call has the microphone and camera from the start. A drop-in only looks and listens until Talk.
      if (this.mode !== 'drop' && !this.quiet) {
        await this.both();
      }
      if (this.over) return;
      await this.pc.setLocalDescription(await this.pc.createOffer());
      await new Promise(r => {
        const done = () => this.pc.iceGatheringState === 'complete' && r();
        this.pc.addEventListener('icegatheringstatechange', done); done(); setTimeout(r, GATHER);
      });
      if (this.over) return;
      const back = await line.ask({ t: 'offer', m: this.mode, c: this.id, s: this.pc.localDescription.sdp }, 12e3);
      if (this.over) return;
      await this.pc.setRemoteDescription({ type: 'answer', sdp: back.s });
      if (back.n && back.n !== echo.name) { echo.name = back.n; save(echo); $('peer').textContent = back.n; }
      setTimeout(() => { if (!this.met) this.end("Found the Echo, but this network won't let the two connect. Try Wi-Fi."); }, CONNECT);
    } catch (e) {
      if (!(e instanceof Said)) console.error(e);
      this.end(e instanceof Said ? e.message : 'That did not work. Try again.');
    }
  }

  heard(w) {
    this.met = true;
    if (w.s === 'ringing') {
      if (this.mode !== 'drop') { this.state(this.last ||= 'Ringing…'); if (!this.tone.t) this.tone.ring(); }
    } else if (w.s === 'nodrop') {
      this.mode = 'call';
      this.state(this.last = "Ringing. Drop in isn't allowed for this phone yet; you can allow it on the Echo, under Calls.");
      this.tone.ring();
      this.talk(true).catch(() => {});
    } else if (w.s === 'up') {
      this.up = true;
      this.tone.quiet();
      this.tone.note(784, 0, .5);
      this.last = '';
      this.state(this.why ? WHY[this.why] : '');
      this.send();
    } else if (w.s === 'cam') {
      this.why = w.why;
      if (w.why) $('talk').classList.remove('seen');
      if (this.up) this.state(this.last = WHY[w.why] || '');
    } else if (OVER[w.s]) this.end(this.quiet && ENDED[w.s] || OVER[w.s]);
  }

  async draw(b) {
    if (this.drawing || this.over) return;
    this.drawing = true;
    try {
      const p = await createImageBitmap(new Blob([b], { type: 'image/jpeg' })), c = $('room');
      if (c.width !== p.width || c.height !== p.height) { c.width = p.width; c.height = p.height; }
      c.getContext('2d').drawImage(p, 0, 0);
      p.close();
      this.shown = (this.shown || 0) + 1;
      if (!this.why) $('talk').classList.add('seen');
    } catch (e) { console.warn('picture', e); }
    this.drawing = false;
  }

  // both asks for the microphone and the camera at once: one question to the person, and on an iPhone the
  // second of two can take the sound off the first. A call without a picture is still a call.
  async both() {
    let s = null;
    try { s = await navigator.mediaDevices.getUserMedia({ audio: HEAR, video: see(this.facing) }); } catch {}
    if (!s) return this.talk(true);
    if (this.over) { s.getTracks().forEach(t => t.stop()); return; }
    await this.talk(true, s.getAudioTracks()[0]);
    await this.show(true, this.facing, s.getVideoTracks()[0]);
  }

  async listen() {
    try {
      return (await navigator.mediaDevices.getUserMedia({ audio: HEAR })).getAudioTracks()[0];
    } catch { throw new Said('Jarvis needs the microphone for this. Allow it when asked, or in Settings, under Jarvis or Safari.'); }
  }

  async talk(on, track) {
    if (on && !this.mic) {
      const mic = track || await this.listen();
      if (this.over) { mic.stop(); return; }
      this.mic = mic;
      await this.sound.sender.replaceTrack(mic);
      $('voice').play().catch(() => {}); // Safari may stop it when the microphone starts
      this.hears();
    }
    if (this.mic) this.mic.enabled = on;
    this.talking = on;
    this.buttons();
  }

  // hears looks after the microphone. An iPhone can give one that is on, says so, and holds no sound at all,
  // most of all in a second call: not quiet, but nothing. Such a one is taken anew.
  async hears() {
    if (this.minding) return;
    this.minding = true;
    let was = null, dead = 0, again = 0;
    while (!this.over) {
      await new Promise(r => setTimeout(r, 1000));
      if (this.over || !this.up || !this.talking) { was = null; dead = 0; continue; }
      let is = null;
      try { (await this.sound.sender.getStats()).forEach(r => { if (r.type === 'media-source' && r.totalAudioEnergy !== undefined) is = r.totalAudioEnergy; }); } catch {}
      const gone = this.mic.readyState === 'ended' || this.mic.muted;
      dead = gone || is !== null && was !== null && is - was < 1e-9 ? dead + 1 : 0;
      was = is;
      if (dead < 2) { if (!dead && this.deaf) { this.deaf = false; this.state(this.last || ''); } continue; }
      dead = 0; was = null;
      if (again++ < 4) {
        console.log('the microphone gives nothing; taking it anew', again);
        try {
          this.mic.stop();
          const mic = await this.listen();
          if (this.over) { mic.stop(); return; }
          mic.enabled = this.talking;
          this.mic = mic;
          await this.sound.sender.replaceTrack(mic);
          $('voice').play().catch(() => {});
        } catch (e) { console.warn(e); }
      } else if (!this.deaf) {
        this.deaf = true;
        this.state("Your phone isn't giving Jarvis any sound. Close other apps that use the microphone, then call again.");
      }
    }
  }

  async show(on, facing = this.facing, track) {
    this.eye?.stop(); // a phone has one camera open at a time
    this.eye = null;
    if (on) {
      const s = track ? new MediaStream([track]) : await navigator.mediaDevices.getUserMedia({ video: see(facing) });
      this.eye = s.getVideoTracks()[0];
      if (this.over) { this.eye.stop(); return; }
      this.facing = facing;
      const v = $('me');
      v.srcObject = s;
      v.classList.toggle('front', facing === 'user');
      this.seen = true;
      this.buttons();
      v.play().catch(() => {});
      this.send();
    } else {
      this.seen = false;
      $('me').srcObject = null;
      this.buttons();
      this.word('nopic');
    }
  }
  word(s) { if (this.words.readyState === 'open') this.words.send(JSON.stringify({ s })); }

  // send has the phone's picture go out, twelve times a second at most and fewer when the way is slow.
  async send() {
    if (this.sending) return;
    this.sending = true;
    const c = document.createElement('canvas'), v = $('me');
    let across = 640;
    while (this.up && this.seen && !this.over) {
      const began = performance.now();
      if (v.videoWidth && this.pics.readyState === 'open' && this.pics.bufferedAmount < 30e3) {
        const by = Math.min(1, across / Math.max(v.videoWidth, v.videoHeight));
        c.width = v.videoWidth * by & ~1; c.height = v.videoHeight * by & ~1;
        c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
        const b = await new Promise(r => c.toBlob(r, 'image/jpeg', .55));
        if (b && b.size > 58e3) across = Math.max(320, across - 80);
        else if (b && this.seen && this.pics.readyState === 'open') {
          const a = await b.arrayBuffer();
          if (this.seen) try { this.pics.send(a); } catch {}
        }
      }
      await new Promise(r => setTimeout(r, Math.max(10, 83 - (performance.now() - began))));
    }
    this.sending = false;
  }

  end(words) {
    if (this.over) return;
    this.over = true;
    if (this.quiet && this.up && words === LOST) { // somebody counts on it: not in silence
      const t = new Tone();
      for (let i = 0; i < 3; i++) { t.note(880, i * .7, .3, .3); t.note(660, i * .7 + .3, .3, .3); }
      setTimeout(() => t.close(), 2600);
      navigator.vibrate?.([300, 150, 300, 150, 300]);
      words = 'The view stopped: the connection was lost';
    }
    this.word('bye');
    this.mic?.stop();
    this.eye?.stop();
    this.tone.close();
    if (navigator.audioSession) try { navigator.audioSession.type = 'auto'; } catch {}
    this.lock?.release();
    $('me').srcObject = $('voice').srcObject = null;
    setTimeout(() => this.pc.close(), 300);
    if (call === this) { call = null; home(words); }
  }
}

function begin(mode, id) {
  if (call) return;
  clearTimeout(ring.t);
  ringing = null;
  call = new Call(mode, id);
  call.run();
}

// ---- buttons ----

$('here').onclick = askName;
$('pair').onclick = pair;
$('name').onkeydown = e => { if (e.key === 'Enter') e.target.blur(); };
$('paste').onclick = async () => {
  let s = '';
  try { s = await navigator.clipboard.readText(); } catch {}
  code = readCode(s);
  if (code) askName(); else $('paste').textContent = "That isn't the Echo's link. Try again";
};
$('call').onclick = () => begin('call');
$('drop').onclick = () => begin('drop');
$('look').onclick = () => { if (can?.look) begin('look'); else { $('look').querySelector('small').textContent = `${HOWTO}.`; ask(); } };
$('out').onclick = () => toggleOut();
$('say').onsubmit = announce;
$('from').onchange = naming;
$('from').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); } };
$('latest').onclick = () => sight();
$('now').onclick = () => { if (can?.look) begin('look'); else begin('drop'); };
$('back').onclick = () => home();
$('yes').onclick = () => { if (ringing) begin('join', ringing.c); };
$('no').onclick = () => { if (ringing) line.say({ t: 'decline', c: ringing.c }).catch(() => {}); clearTimeout(ring.t); home(); };
$('end').onclick = () => call?.end(call.quiet ? '' : 'Call ended');
$('mic').onclick = () => call?.talk(!call.talking).catch(e => call?.state(e.message));
$('cam').onclick = () => call?.show(!call.seen).catch(() => call?.state('Jarvis needs the camera for this. Allow it in Settings, under Jarvis or Safari.'));
$('flip').onclick = () => { const c = call; c?.show(true, c.facing === 'user' ? 'environment' : 'user').catch(() => c.show(true).catch(() => {})); };
$('bell').onclick = bells;
$('allow').onclick = async () => {
  $('allow').disabled = true;
  try {
    if (await Notification.requestPermission() !== 'granted') return bells();
    await subscribe();
    home('The Echo can ring this phone now');
  } catch (e) { $('allow').disabled = false; $('bellsay').textContent = e instanceof Said ? e.message : 'That did not work. Try again.'; }
};
$('later').onclick = () => home();
let sure = 0;
$('forget').onclick = async () => {
  if (Date.now() - sure > 4000) { sure = Date.now(); $('forget').textContent = 'Tap again to unpair'; setTimeout(() => { $('forget').textContent = 'Unpair this phone'; }, 4000); return; }
  try { await (await (await worker)?.pushManager.getSubscription())?.unsubscribe(); } catch {}
  line.close();
  echo = line = can = null;
  document.dispatchEvent(new CustomEvent('echo-can'));
  localStorage.removeItem('echo');
  page('nocode');
};
navigator.serviceWorker?.addEventListener('message', e => { if (e.data?.ring) ring(e.data.ring); if (e.data?.moved && line && !call) sight(e.data.moved); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && line && !call) line.renew().then(() => { if (ringing) asked = 0; ask(); return keepRinging(); }).catch(() => {}); });
addEventListener('pagehide', () => call?.word('bye'));
addEventListener('hashchange', () => { if (!call) start(); });

// ---- the orb ----

{
  const c = $('orb'), g = c.getContext('2d'), still = matchMedia('(prefers-reduced-motion: reduce)').matches, N = 620;
  const dots = Array.from({ length: N }, (_, i) => { const y = 1 - 2 * (i + .5) / N, r = Math.sqrt(1 - y * y), a = i * 2.39996; return [Math.cos(a) * r, y, Math.sin(a) * r]; });
  let last = 0;
  const frame = t => {
    if (!still) requestAnimationFrame(frame);
    if (document.body.dataset.page === 'talk' && $('talk').classList.contains('seen') || t - last < 30) return;
    last = t;
    const s = c.clientWidth * Math.min(devicePixelRatio, 2);
    if (c.width !== s) c.width = c.height = s;
    const live = /ring|talk/.test(document.body.dataset.page), a = t / 5200, beat = live ? 1 + .05 * Math.sin(t / 260) : 1 + .012 * Math.sin(t / 1400), R = s * .36 * beat;
    g.clearRect(0, 0, s, s);
    const glow = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    glow.addColorStop(0, live ? '#ff9a4466' : '#ff8a3a40'); glow.addColorStop(.6, '#ff6a2414'); glow.addColorStop(1, '#ff6a2400');
    g.fillStyle = glow; g.fillRect(0, 0, s, s);
    for (const [x, y, z] of dots) {
      const X = x * Math.cos(a) + z * Math.sin(a), Z = z * Math.cos(a) - x * Math.sin(a), near = (Z + 1) / 2;
      g.fillStyle = `rgba(255,${130 + 90 * near | 0},${60 + 90 * near | 0},${.12 + .8 * near * near})`;
      g.beginPath(); g.arc(s / 2 + X * R, s / 2 + y * R, s * (.0022 + .0042 * near), 0, 7); g.fill();
    }
  };
  requestAnimationFrame(frame);
}

start();

// For control.js, which has the Echo do things.
export { $, Said, home, newID, page };
export const allowed = () => can;
export const dial = (note, ms) => line.ask(note, ms);
