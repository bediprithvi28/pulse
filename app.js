// Pulse: personal Spotify remote and song finder. Sign-in (PKCE), now playing, controls, likes, queue, devices, modes.
{
const $ = id => document.getElementById(id);
const REDIRECT = location.origin + location.pathname.replace(/index\.html$/, '');
const SCOPES = [
  'user-read-playback-state', 'user-modify-playback-state', 'user-read-currently-playing',
  'user-top-read', 'user-read-recently-played', 'user-library-read', 'user-library-modify',
  'playlist-modify-private', 'playlist-modify-public'
].join(' ');
const API = 'https://api.spotify.com/v1';

// ---------- storage ----------
const store = {
  get: k => { try { return JSON.parse(localStorage.getItem('pulse.' + k)); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem('pulse.' + k, JSON.stringify(v)); } catch {} },
  del: k => { try { localStorage.removeItem('pulse.' + k); } catch {} }
};

// ---------- PKCE ----------
const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const randStr = n => { const a = new Uint8Array(n); crypto.getRandomValues(a); return b64url(a); };

async function login() {
  const cid = store.get('cid');
  if (!cid) return show('setup');
  const verifier = randStr(48);
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  // the verifier also rides in state, in case iOS opens the callback in a separate storage context
  const state = randStr(8) + '.' + verifier;
  store.set('pkce', { verifier, state });
  const p = new URLSearchParams({ client_id: cid, response_type: 'code', redirect_uri: REDIRECT, scope: SCOPES,
    code_challenge_method: 'S256', code_challenge: challenge, state });
  location.href = 'https://accounts.spotify.com/authorize?' + p;
}

async function tokenRequest(body) {
  const r = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body)
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error_description || j.error || 'Sign-in failed (' + r.status + ')');
  const t = { access: j.access_token, refresh: j.refresh_token || store.get('tok')?.refresh, exp: Date.now() + (j.expires_in - 60) * 1000, scope: j.scope || store.get('tok')?.scope || '' };
  store.set('tok', t);
  return t;
}

async function handleCallback() {
  const q = new URLSearchParams(location.search);
  if (!q.has('code') && !q.has('error')) return false;
  history.replaceState(null, '', REDIRECT);
  if (q.get('error')) { $('loginErr').textContent = 'Spotify said: ' + q.get('error'); return false; }
  const saved = store.get('pkce');
  const state = q.get('state') || '';
  const verifier = saved && saved.state === state ? saved.verifier : state.split('.').slice(1).join('.');
  try {
    await tokenRequest({ grant_type: 'authorization_code', code: q.get('code'), redirect_uri: REDIRECT, client_id: store.get('cid'), code_verifier: verifier });
    store.del('pkce');
    return true;
  } catch (e) { $('loginErr').textContent = e.message; return false; }
}

let refreshing = null;
async function token() {
  const t = store.get('tok');
  if (!t) throw new Error('signed-out');
  if (Date.now() < t.exp) return t.access;
  refreshing ||= tokenRequest({ grant_type: 'refresh_token', refresh_token: t.refresh, client_id: store.get('cid') }).finally(() => refreshing = null);
  return (await refreshing).access;
}

// ---------- API ----------
async function api(path, opts = {}) {
  let tok;
  try { tok = await token(); } catch { signOut(); throw new Error('Please connect Spotify again.'); }
  const r = await fetch(API + path, { ...opts, headers: { Authorization: 'Bearer ' + tok, ...(opts.body ? { 'Content-Type': 'application/json' } : {}) } });
  if (r.status === 204) return null;
  const j = await r.json().catch(() => null);
  if (r.ok) return j;
  const reason = j?.error?.reason || '';
  if (r.status === 401) { store.del('tok'); signOut(); throw new Error('Session expired. Connect again.'); }
  if (r.status === 404 && /NO_ACTIVE_DEVICE/.test(reason + (j?.error?.message || ''))) throw new Error('No active device. Open Spotify and play something.');
  if (r.status === 404) throw new Error('No active device. Open Spotify and play something.');
  if (r.status === 403 && /PREMIUM/.test(reason)) throw new Error('Spotify Premium is needed for this.');
  if (r.status === 403) throw new Error('Spotify refused this (' + (j?.error?.message || 'forbidden') + ').');
  if (r.status === 429) throw new Error(reason === 'QUOTA_EXCEEDED' ? 'Daily Spotify quota used up. Try later.' : 'Slow down a sec, too many requests.');
  throw new Error(j?.error?.message || 'Spotify error ' + r.status);
}

// ---------- UI ----------
function show(which) {
  for (const id of ['setup', 'login', 'app']) $(id).hidden = id !== which;
}
let msgTimer;
function say(t) { if (t && $('v-now').hidden) toast(t); $('msg').textContent = t || ''; clearTimeout(msgTimer); if (t) msgTimer = setTimeout(() => $('msg').textContent = '', 5000); }
const fmt = ms => { const s = Math.floor((ms || 0) / 1000); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hasScope = s => (store.get('tok')?.scope || '').split(' ').includes(s);

// tabs
const VIEWS = ['now', 'search', 'modes'];
function tab(v) {
  VIEWS.forEach(x => $('v-' + x).hidden = x !== v);
  document.querySelectorAll('.tabs button').forEach(b => b.dataset.v === v ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  if (v === 'search') setTimeout(() => $('q').focus(), 50);
  if (v === 'now') loadQueue();
  if (v === 'modes') { drawModes(); drawTaste(); drawStats(); if (!lanesData) loadLanes(); loadDrops(); }
  window.scrollTo(0, 0);
}
document.querySelector('.tabs').onclick = e => { const b = e.target.closest('button[data-v]'); if (b) tab(b.dataset.v); };

// album colours -> aura
const root = document.documentElement.style;
function setAura(a1, a2) { root.setProperty('--a1', a1); root.setProperty('--a2', a2); document.querySelector('meta[name=theme-color]').content = '#07070a'; }
function pickColours(img) {
  try {
    const c = document.createElement('canvas'); c.width = c.height = 24;
    const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(img, 0, 0, 24, 24);
    const d = x.getImageData(0, 0, 24, 24).data, buckets = {};
    for (let i = 0; i < d.length; i += 4) {
      const [r, g, b] = [d[i], d[i + 1], d[i + 2]];
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b), sat = mx ? (mx - mn) / mx : 0;
      if (mx < 40 || sat < .25) continue;                     // skip dark and grey pixels
      const h = Math.round(hue(r, g, b) / 30) % 12;           // 12 hue buckets
      const k = buckets[h] ||= { n: 0, r: 0, g: 0, b: 0, w: 0 };
      const w = sat * mx; k.n++; k.w += w; k.r += r * w; k.g += g * w; k.b += b * w;
    }
    const top = Object.entries(buckets).sort((a, b) => b[1].w - a[1].w);
    if (!top.length) return setAura('#c8c4d4', '#6d6878');      // black-and-white cover: silver aura
    const col = k => boost(k.r / k.w, k.g / k.w, k.b / k.w);
    const first = top[0], second = top.find(([h]) => Math.abs(h - first[0]) >= 2 && Math.abs(h - first[0]) <= 10) || top[1] || first;
    setAura(col(first[1]), col(second[1]));
  } catch { /* cover blocked from reading: keep the last colours */ }
}
function hue(r, g, b) { const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn || 1;
  let h = mx === r ? (g - b) / d : mx === g ? 2 + (b - r) / d : 4 + (r - g) / d; return (h * 60 + 360) % 360; }
function boost(r, g, b) { // push towards a bright, saturated neon of the same hue
  const mx = Math.max(r, g, b) || 1, f = 235 / mx;
  return `rgb(${Math.min(255, r * f) | 0},${Math.min(255, g * f) | 0},${Math.min(255, b * f) | 0})`;
}
$('cover').onload = () => pickColours($('cover'));

// ---------- now playing ----------
let state = null, stamp = 0, seeking = false, lastTrack = '', liked = false;
function draw() {
  const it = state?.item;
  $('title').textContent = it ? it.name : 'Open Spotify and play something';
  $('artist').textContent = it ? it.artists.map(a => a.name).join(', ') : 'Pulse controls the Spotify app on your phone.';
  const img = it?.album?.images?.[0]?.url || '';
  if (($('cover').getAttribute('src') || '') !== img) { if (img) $('cover').src = img; else $('cover').removeAttribute('src'); }
  $('devName').textContent = state?.device?.name || 'Tap to connect';
  $('devDot').classList.toggle('on', !!state?.device);
  const playing = !!state?.is_playing;
  $('icoPlay').toggleAttribute('hidden', playing); $('icoPause').toggleAttribute('hidden', !playing);
  document.body.classList.toggle('playing', playing);
  document.body.classList.toggle('paused', !playing);
  $('shuffle').setAttribute('aria-pressed', !!state?.shuffle_state);
  const rep = state?.repeat_state || 'off';
  $('repeat').setAttribute('aria-pressed', rep !== 'off'); $('rep1').hidden = rep !== 'track';
  if (it && it.id !== lastTrack) { lastTrack = it.id; checkLiked(it); loadQueue(); drawRestBtn(it); watchSkips(it); endless(it); } else seen(it);
  tick();
}
function tick() {
  const it = state?.item, s = $('seek');
  if (!it) { s.value = 0; s.style.setProperty('--p', '0%'); $('tcur').textContent = $('tdur').textContent = '0:00'; return; }
  if (seeking) return;
  const pos = Math.min(it.duration_ms, (state.progress_ms || 0) + (state.is_playing ? Date.now() - stamp : 0));
  const f = pos / it.duration_ms;
  s.value = Math.round(f * 1000); s.style.setProperty('--p', f * 100 + '%');
  $('tcur').textContent = fmt(pos); $('tdur').textContent = fmt(it.duration_ms);
}

async function poll() {
  if (document.hidden || $('app').hidden) return;
  try { state = await api('/me/player'); stamp = Date.now(); draw(); if (!state?.device) autoConnect(); }
  catch (e) { if (!/connect/i.test(e.message)) say(e.message); }
}
async function act(fn) {
  try { await fn(); setTimeout(poll, 400); }
  catch (e) { if (!e.silent) say(e.message); }
}

$('play').onclick = () => act(async () => {
  if (state?.is_playing) { await api('/me/player/pause', { method: 'PUT' }); state.is_playing = false; }
  else { await playBody({}); if (state) state.is_playing = true; }
  stamp = Date.now(); draw();
});
$('next').onclick = () => act(() => api('/me/player/next', { method: 'POST' }));
$('prev').onclick = () => act(() => api('/me/player/previous', { method: 'POST' }));
$('shuffle').onclick = () => act(async () => {
  const on = !state?.shuffle_state;
  await api('/me/player/shuffle?state=' + on, { method: 'PUT' }); if (state) state.shuffle_state = on; draw();
});
$('repeat').onclick = () => act(async () => {
  const next = { off: 'context', context: 'track', track: 'off' }[state?.repeat_state || 'off'];
  await api('/me/player/repeat?state=' + next, { method: 'PUT' }); if (state) state.repeat_state = next; draw();
});

// seek bar
const seekEl = $('seek');
seekEl.oninput = () => {
  seeking = true; const it = state?.item; if (!it) return;
  seekEl.style.setProperty('--p', seekEl.value / 10 + '%');
  $('tcur').textContent = fmt(seekEl.value / 1000 * it.duration_ms);
};
seekEl.onchange = () => act(async () => {
  const it = state?.item; if (!it) { seeking = false; return; }
  const ms = Math.round(seekEl.value / 1000 * it.duration_ms);
  await api('/me/player/seek?position_ms=' + ms, { method: 'PUT' });
  state.progress_ms = ms; stamp = Date.now(); seeking = false; tick();
});

// like
async function checkLiked(it) {
  liked = false; $('like').setAttribute('aria-pressed', 'false');
  if (!hasScope('user-library-read')) return;
  try { const r = await api('/me/library/contains?' + new URLSearchParams({ uris: it.uri })); liked = !!r?.[0]; $('like').setAttribute('aria-pressed', liked); } catch {}
}
$('like').onclick = () => {
  const it = state?.item; if (!it) return;
  if (!hasScope('user-library-modify')) { say('Sign out and connect again once to turn on likes.'); return; }
  act(async () => {
    await api('/me/library?' + new URLSearchParams({ uris: it.uri }), { method: liked ? 'DELETE' : 'PUT' });
    liked = !liked; $('like').setAttribute('aria-pressed', liked);
  });
};

// up next
async function loadQueue() {
  if ($('v-now').hidden) return;
  try {
    const q = (await api('/me/player/queue'))?.queue || [];
    $('queue').innerHTML = q.slice(0, 5).map((t, i) => `<li data-skip="${i + 1}" data-name="${esc(t.name)}"><span class="n">${i + 1}</span><img src="${esc(t.album?.images?.at(-1)?.url || '')}" alt=""><div class="t"><b>${esc(t.name)}</b><small>${esc((t.artists || t.show && [t.show] || []).map(a => a.name).join(', '))}</small></div></li>`).join('');
  } catch { $('queue').innerHTML = ''; }
}
$('qRefresh').onclick = loadQueue;
// tap a song in Up next: skip ahead to it, keeping the rest of your queue
$('queue').onclick = e => {
  const li = e.target.closest('li[data-skip]'); if (!li) return;
  toast('Skipping to ' + li.dataset.name + '…');
  act(async () => { for (let k = 0; k < +li.dataset.skip; k++) await api('/me/player/next', { method: 'POST' }); toast('Playing ' + li.dataset.name); });
};

// devices
async function loadDevices() {
  $('devices').innerHTML = '<li><small>Looking for devices…</small></li>';
  try {
    const d = (await api('/me/player/devices'))?.devices || [];
    $('devices').innerHTML = d.length ? d.map(x => `<li class="${x.is_active ? 'active' : ''}"><div class="t"><b>${esc(x.name)}</b><small>${esc(x.type)}${x.is_active ? ' · playing' : ''}</small></div><button class="chip" data-dev="${esc(x.id)}">Play here</button></li>`).join('')
      : '<li><small>No devices found.</small></li>';
  } catch (e) { $('devices').innerHTML = `<li><small>${esc(e.message)}</small></li>`; }
}
$('devBtn').onclick = async () => { const d = await pickDevice().catch(() => null); if (!d && !state?.device) return showWake(); $('sheet').hidden = false; loadDevices(); };
$('devClose').onclick = () => $('sheet').hidden = true;
$('devRefresh').onclick = loadDevices;
$('sheet').onclick = e => { if (e.target === $('sheet')) $('sheet').hidden = true; };
$('devices').onclick = e => {
  const b = e.target.closest('button[data-dev]'); if (!b) return;
  act(async () => { await api('/me/player', { method: 'PUT', body: JSON.stringify({ device_ids: [b.dataset.dev], play: true }) }); $('sheet').hidden = true; });
};

// search + queue (Spotify returns at most 10 results)
let searchTimer;
async function search() {
  const q = $('q').value.trim(); if (!q) { $('results').innerHTML = ''; return; }
  try {
    const r = await api('/search?' + new URLSearchParams({ q, type: 'track', limit: 10 }));
    const items = r?.tracks?.items || [];
    $('results').innerHTML = items.length ? items.map(t => `<li data-play="${esc(t.uri)}" data-name="${esc(t.name)}"><img src="${esc(t.album?.images?.at(-1)?.url || '')}" alt=""><div class="t"><b>${esc(t.name)}</b><small>${esc(t.artists.map(a => a.name).join(', '))}</small></div><button class="chip" data-uri="${esc(t.uri)}">Queue</button></li>`).join('')
      : '<li><small>No results.</small></li>';
  } catch (err) { $('results').innerHTML = `<li><small>${esc(err.message)}</small></li>`; }
}
$('q').oninput = () => { clearTimeout(searchTimer); searchTimer = setTimeout(search, 450); };
$('searchForm').onsubmit = e => { e.preventDefault(); clearTimeout(searchTimer); search(); $('q').blur(); };
$('results').onclick = e => {
  const b = e.target.closest('button[data-uri]');
  if (!b) { const li = e.target.closest('li[data-play]'); if (li) act(async () => { await playUris([li.dataset.play]); toast('Playing ' + li.dataset.name); }); return; }
  act(async () => { await api('/me/player/queue?' + new URLSearchParams({ uri: b.dataset.uri }), { method: 'POST' }); b.textContent = 'Queued'; b.disabled = true; });
};

// ---------- taste engine adapters ----------
// Deezer has no CORS, so it is read with JSONP; calls are paced to stay under its 50-per-5s limit.
let dzSeq = 0, dzLast = 0;
const dzGate = [];
async function dzSlot() { const wait = Math.max(0, dzLast + 120 - Date.now()); dzLast = Math.max(Date.now(), dzLast + 120); if (wait) await new Promise(r => setTimeout(r, wait)); }
function dzOnce(path) {
  return new Promise((res, rej) => {
    const cb = '__dz' + (++dzSeq), s = document.createElement('script');
    const done = () => { clearTimeout(to); window[cb] = () => {}; s.remove(); }; // a late reply after a timeout must not throw
    const to = setTimeout(() => { done(); rej(new Error('Deezer timed out')); }, 12000);
    window[cb] = d => { done(); d && d.error ? rej(Object.assign(new Error(d.error.message || 'Deezer error'), { code: d.error.code })) : res(d); };
    s.onerror = () => { done(); rej(new Error('Deezer unreachable')); };
    s.src = 'https://api.deezer.com/' + path + (path.includes('?') ? '&' : '?') + 'output=jsonp&callback=' + cb;
    document.head.appendChild(s);
  });
}
async function deezer(path) {
  for (let i = 0; ; i++) {
    await dzSlot();
    try { return await dzOnce(path); }
    catch (e) { if (i < 2 && (e.code === 4 || /quota|timed out/i.test(e.message))) { await new Promise(r => setTimeout(r, 1500 * (i + 1))); continue; } throw e; }
  }
}
async function recco(path) {
  const r = await fetch('https://api.reccobeats.com' + path, { headers: { Accept: 'application/json' } });
  if (!r.ok) throw new Error('ReccoBeats ' + r.status);
  return r.json();
}
// prune engine cache older than 90 days so storage never fills up
try { for (const k of Object.keys(localStorage)) if (k.startsWith('pulse.c.')) { const v = JSON.parse(localStorage.getItem(k)); if (!v || Date.now() - v.t > 90 * 864e5) localStorage.removeItem(k); } } catch {}
const engine = PulseEngine.createEngine({ spotify: api, deezer, recco, store, log: (...a) => console.warn('[pulse]', ...a) });

let toastTimer;
function toast(t) {
  let el = document.querySelector('.toast');
  if (!el) { el = document.createElement('div'); el.className = 'toast'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
  el.textContent = t; el.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => el.hidden = true, 2600);
}

// play a list of songs, waking a device if none is active
// ---------- always find a place to play ----------
// Spotify on the phone is the speaker. If it's asleep, Pulse wakes it and finishes the play when you come back.
const silent = msg => Object.assign(new Error(msg), { silent: true });
let pendingPlay = null;
async function pickDevice() {
  const d = (await api('/me/player/devices'))?.devices || [];
  return d.find(x => x.is_active) || d.find(x => x.type === 'Smartphone') || d.find(x => x.type === 'Computer') || d[0] || null;
}
async function playBody(obj) {
  const body = Object.keys(obj).length ? JSON.stringify(obj) : undefined;
  try { await api('/me/player/play', { method: 'PUT', body }); }
  catch (e) {
    if (!/No active device/.test(e.message)) throw e;
    const dev = await pickDevice();
    if (!dev) { pendingPlay = obj; showWake(); throw silent('waking'); }
    await api('/me/player/play?device_id=' + encodeURIComponent(dev.id), { method: 'PUT', body });
  }
  setTimeout(poll, 700);
}
function playUris(uris, offset = 0, positionMs = 0) { return playBody({ uris, offset: { position: offset }, ...(positionMs ? { position_ms: positionMs } : {}) }); }
function showWake() { $('wake').hidden = false; }
$('wakeClose').onclick = () => { $('wake').hidden = true; pendingPlay = null; };
// back from Spotify: finish what you tapped
async function resumePending() {
  if (!pendingPlay || document.hidden) return;
  $('wake').hidden = true;
  for (let i = 0; i < 4 && pendingPlay; i++) {
    await new Promise(r => setTimeout(r, 900 + i * 700));
    const dev = await pickDevice().catch(() => null);
    if (!dev) continue;
    const obj = pendingPlay; pendingPlay = null;
    try { await api('/me/player/play?device_id=' + encodeURIComponent(dev.id), { method: 'PUT', body: Object.keys(obj).length ? JSON.stringify(obj) : undefined }); toast('Playing'); setTimeout(poll, 600); }
    catch (e) { toast(e.message); }
    return;
  }
  if (pendingPlay) { showWake(); }
}
document.addEventListener('visibilitychange', resumePending);
// open Spotify automatically when Pulse opens and Spotify isn't running, so it's ready to play
let lastWakeTry = 0;
async function autoWake() {
  if (store.get('autoWake') === false || document.hidden || $('app').hidden) return;
  if (Date.now() - lastWakeTry < 5 * 6e4) return;
  const dev = await pickDevice().catch(() => undefined);
  if (dev !== null) return; // Spotify is awake somewhere (or we couldn't check)
  lastWakeTry = Date.now();
  toast('Opening Spotify so it\'s ready. Tap ◀ Pulse at the top left to come back.');
  setTimeout(() => {
    location.href = 'spotify:';
    // if iPhone didn't switch apps, offer the button instead
    setTimeout(() => { if (!document.hidden) showWake(); }, 1500);
  }, 900);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && !pendingPlay) autoWake(); });
$('autoWake').checked = store.get('autoWake') !== false;
$('autoWake').onchange = () => store.set('autoWake', $('autoWake').checked);
// connect on open: if Spotify is awake on your phone but idle, make it the active speaker so everything just works
let lastAuto = 0;
async function autoConnect() {
  if (Date.now() - lastAuto < 20000) return; lastAuto = Date.now();
  try {
    const dev = await pickDevice(); if (!dev || dev.is_active) return;
    await api('/me/player', { method: 'PUT', body: JSON.stringify({ device_ids: [dev.id], play: false }) });
    setTimeout(poll, 800);
  } catch {}
}

// ---------- modes ----------
const EQ = {
  gym: '<b>EQ for the gym:</b> Hip-Hop or Bass Booster.',
  walk: '<b>EQ for walks:</b> Lounge, or Flat with headphones.',
  dial: '',
  focus: '<b>EQ for focus:</b> Treble Reducer, softer on the ears.',
  swipe: '', like: '',
  aux: '<b>EQ on a car or speaker:</b> Loudness, or Small Speakers on a Bluetooth speaker.'
};
const EQ_HOW = ' In Spotify: your profile picture, Settings and privacy, Playback, Equalizer.';
let mode = store.get('mode') || 'gym', laneSel = store.get('lane') || {}, lanesData = null, building = false;
const modeBtns = [...document.querySelectorAll('#modes .mode')];
function drawModes() {
  modeBtns.forEach(b => b.setAttribute('aria-checked', b.dataset.mode === mode));
  $('build').textContent = mode === 'swipe' ? 'Start swiping' : (engine.state().sessions[mode] ? 'New ' : 'Build ') + engine.MODES[mode].name + ' session';
  drawLanes(); drawSession();
}
$('modes').onclick = e => { const b = e.target.closest('[data-mode]'); if (!b || building) return; mode = b.dataset.mode; store.set('mode', mode); drawModes(); };

const initials = n => esc(String(n).replace(/[^\p{L}\p{N} ]/gu, '').trim().slice(0, 1).toUpperCase() || '♪');
// Gym and Aux pick by feel; Walk and Focus use the lanes learned from your history
const STYLE_SETS = {
  gym: { title: 'Feel', note: 'what you feel like today', list: ['rage', 'rap', 'spanish', 'techhouse'], mix: 'Your mix', def: 'style:rage' },
  aux: { title: 'Style', note: 'what the room wants', list: ['techhouse', 'house', 'techno', 'melodic', 'dance'], def: 'style:techhouse' },
  focus: { title: 'Feel', note: 'stays in the background', list: ['chillrap', 'lofi', 'chillvibes'], mix: 'Your mix', def: 'style:chillrap' },
  swipe: { title: 'Find from', note: 'where the new songs come from', list: ['rage', 'rap', 'spanish', 'techhouse', 'house', 'techno', 'melodic'], mix: 'Your mix', def: 'mix', mixFirst: true }
};
function drawStyles() {
  const ST = engine.STYLES, set = STYLE_SETS[mode];
  let cur = laneSel[mode]; if (!(cur === 'mix' && set.mix) && !set.list.some(k => cur === 'style:' + k)) cur = set.def;
  $('lanesTitle').textContent = set.title; $('lanesNote').textContent = set.note;
  const mixChip = set.mix ? `<button class="lane txt" role="radio" data-lane="mix" aria-checked="${cur === 'mix'}">${esc(set.mix)}</button>` : '';
  $('lanes').innerHTML = (set.mixFirst ? mixChip : '') + set.list.map(k => `<button class="lane txt" role="radio" data-lane="style:${k}" aria-checked="${cur === 'style:' + k}">${esc(ST[k].name)}</button>`).join('') +
    (set.mixFirst ? '' : mixChip);
}
function drawLanes() {
  if (STYLE_SETS[mode]) return drawStyles();
  $('lanesTitle').textContent = 'Your lanes';
  if (!lanesData) { $('lanesNote').textContent = ''; $('lanes').innerHTML = '<span class="skel"></span><span class="skel"></span><span class="skel"></span>'; return; }
  let cur = laneSel[mode]; if (cur !== 'mix' && !lanesData.lanes.some(l => l.id === cur)) cur = lanesData.lanes[0]?.id || 'mix';
  const chip = (id, label, arts) => `<button class="lane" role="radio" data-lane="${esc(id)}" aria-checked="${cur === id}"><span class="av">${arts.slice(0, 2).map(a => a.img ? `<img src="${esc(a.img)}" alt="">` : `<i>${initials(a.name)}</i>`).join('')}</span>${esc(label)}</button>`;
  $('lanes').innerHTML = lanesData.lanes.map(l => chip(l.id, laneLabel(l), l.artists)).join('') +
    (lanesData.lanes.length > 1 ? chip('mix', 'Mix of all', lanesData.lanes.map(l => l.artists[0])) : '');
  $('lanesNote').textContent = 'from your top artists';
}
const laneLabel = l => l.artists.length > 2 ? l.artists[0].name + ' + ' + (l.artists.length - 1) + ' more' : l.name;
$('lanes').onclick = e => { const b = e.target.closest('[data-lane]'); if (!b || building) return; laneSel[mode] = b.dataset.lane; store.set('lane', laneSel); drawLanes(); };

async function loadLanes(force) {
  if ((!lanesData || force) && !STYLE_SETS[mode]) $('lanes').innerHTML = '<span class="skel"></span><span class="skel"></span><span class="skel"></span>';
  try { lanesData = await engine.lanes(force); drawLanes(); }
  catch (e) { if (!STYLE_SETS[mode]) $('lanes').innerHTML = `<small class="err">${esc(e.message)}</small>`; }
}

const STEPS = ['Reading your listening history', 'Finding your lanes', 'Finding fresh songs in your lane', 'Matching songs on Spotify', 'Checking tempo and energy'];
$('build').onclick = async () => {
  if (building) return;
  if (mode === 'swipe') unlockAudio();
  building = true; $('build').disabled = true; $('buildErr').textContent = '';
  const st = $('steps'); st.hidden = false;
  st.innerHTML = STEPS.map(x => `<li>${esc(x)}</li>`).join('');
  const mark = step => { const i = STEPS.indexOf(step); [...st.children].forEach((li, j) => li.className = j < i ? 'done' : j === i ? 'now' : ''); };
  try {
    const lane = $('lanes').querySelector('[aria-checked=true]')?.dataset.lane || laneSel[mode] || 'mix';
    const s = await engine.build({ mode, laneId: lane, onStep: mark });
    if (!s.tracks.length) throw new Error('Couldn\'t find songs for this one. Try Mix of all.');
    if (!lanesData) loadLanes();
    if (mode === 'swipe') openSwipe(s);
    else { drawSession(); $('session').scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  } catch (e) { $('buildErr').textContent = e.message; }
  finally { building = false; $('build').disabled = false; st.hidden = true; drawModes(); }
};

const ago = t => { const m = Math.round((Date.now() - t) / 6e4); return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : m < 1440 ? Math.round(m / 60) + ' h ago' : Math.round(m / 1440) + ' d ago'; };
function curSession() { return engine.state().sessions[mode]; }
function drawSession() {
  const s = mode === 'swipe' ? null : curSession();
  $('session').hidden = !s; if (!s) return;
  const nNew = s.tracks.filter(t => t.isNew).length;
  $('sTitle').textContent = engine.MODES[mode].name + ' · ' + s.lane;
  const extra = (s.more || []).length;
  $('sMeta').textContent = `${s.tracks.length} songs · ${nNew} new to you${extra ? ' · ' + extra + ' more lined up after' : ''} · made ${ago(s.at)}`;
  $('sEq').innerHTML = EQ[mode] + EQ_HOW;
  const fbk = store.get('fb') || {};
  $('sTracks').innerHTML = s.tracks.map((t, i) => {
    const f = fbk[t.id];
    const meta = [t.bpm && t.bpm + ' bpm', t.src].filter(Boolean).join(' · ');
    return `<li data-i="${i}" class="${f === 'never' ? 'gone' : ''}"><img src="${esc(t.img)}" alt="" loading="lazy"><div class="t"><b>${t.isNew ? '<span class="tag">NEW</span>' : '<span class="tag fav">YOURS</span>'}${esc(t.name)}</b><small>${esc(t.artist)}${meta ? ' · ' + esc(meta) : ''}</small></div>
      <div class="fb"><button data-fb="love" aria-label="More like this" aria-pressed="${f === 'love'}">♥</button><button data-fb="less" aria-label="Less like this" aria-pressed="${f === 'less'}">↓</button><button data-fb="never" aria-label="Never play this" aria-pressed="${f === 'never'}">⊘</button></div></li>`;
  }).join('');
}
const playable = s => s.tracks.filter(t => (store.get('fb') || {})[t.id] !== 'never');
// endless: Play sends the session plus everything lined up behind it; near the end Pulse finds more
const fullList = s => [...s.tracks, ...(s.more || [])].filter(t => (store.get('fb') || {})[t.id] !== 'never').slice(0, 100);
function goLive(s, list) { store.set('live', { mode: s.mode, laneId: s.laneId, energy: s.energy, near: s.near, ids: list.map(t => t.id) }); }
let topping = false;
async function endless(it) {
  const live = store.get('live'); if (!live || !it) return;
  let idx = live.ids.lastIndexOf(it.id); if (idx < 0 && it.linked_from?.id) idx = live.ids.lastIndexOf(it.linked_from.id);
  if (idx < 0) { store.del('live'); return; } // you moved on to something else
  if (live.ids.length - 1 - idx > 3 || topping) return;
  topping = true;
  try {
    const s = await engine.build({ mode: live.mode, laneId: live.laneId, energy: live.energy ?? undefined, near: live.near });
    const have = new Set(live.ids);
    const add = fullList(s).filter(t => !have.has(t.id)).slice(0, 20);
    for (const t of add) await api('/me/player/queue?' + new URLSearchParams({ uri: t.uri }), { method: 'POST' });
    live.ids.push(...add.map(t => t.id)); store.set('live', live);
    if (add.length) toast('Lined up ' + add.length + ' more ' + engine.MODES[live.mode].name + ' songs');
    if (mode === live.mode) drawSession();
  } catch (e) { console.warn('[pulse] endless', e); }
  finally { topping = false; }
}
$('sPlay').onclick = () => act(async () => { const s = curSession(), list = fullList(s); await playUris(list.map(t => t.uri)); goLive(s, list); toast('Playing ' + engine.MODES[mode].name + ', non-stop'); });
$('sQueue').onclick = () => act(async () => {
  const b = $('sQueue'), list = playable(curSession()); b.disabled = true;
  try { for (let i = 0; i < list.length; i++) { b.textContent = `Adding ${i + 1}/${list.length}`; await api('/me/player/queue?' + new URLSearchParams({ uri: list[i].uri }), { method: 'POST' }); } toast('Added ' + list.length + ' songs to your queue'); }
  finally { b.disabled = false; b.textContent = 'Add to queue'; }
});
$('sSave').onclick = () => act(async () => {
  const s = curSession(), b = $('sSave'); b.disabled = true; b.textContent = 'Saving…';
  try {
    const d = new Date(s.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
    const pl = await api('/me/playlists', { method: 'POST', body: JSON.stringify({ name: `Pulse · ${engine.MODES[mode].name} · ${d}`, public: false, description: `Made by Pulse from your ${s.lane} lane.` }) });
    await api(`/playlists/${pl.id}/items`, { method: 'POST', body: JSON.stringify({ uris: playable(s).map(t => t.uri) }) });
    toast('Saved to your Spotify playlists'); b.textContent = 'Saved';
  } catch (e) { b.disabled = false; b.textContent = 'Save playlist'; throw e; }
});
$('sTracks').onclick = e => {
  const li = e.target.closest('li[data-i]'); if (!li) return;
  const s = curSession(), t = s.tracks[+li.dataset.i];
  const fb = e.target.closest('button[data-fb]');
  if (fb) {
    const kind = fb.dataset.fb, all = store.get('fb') || {};
    if (all[t.id] === kind) { delete all[t.id]; if (kind === 'never') engine.unblockTrack(t.id); toast('Undone'); }
    else {
      all[t.id] = kind; engine.feedback(t, kind);
      if (kind === 'love' && hasScope('user-library-modify')) api('/me/library?' + new URLSearchParams({ uris: t.uri }), { method: 'PUT' }).catch(() => {});
      toast({ love: 'Got it, more like ' + t.artist, less: 'Got it, less like this', never: 'Won\'t play this again' }[kind]);
    }
    store.set('fb', all); drawSession(); drawTaste(); return;
  }
  const list = fullList(s), idx = list.findIndex(x => x.id === t.id);
  if (idx < 0) return;
  li.classList.add('tapped'); setTimeout(() => li.classList.remove('tapped'), 600); toast('Starting ' + t.name + '…');
  act(async () => { await playUris(list.map(x => x.uri), idx); goLive(s, list); });
};

// ---------- vibe dial ----------
const ZONES = [
  { name: 'Chill', sub: 'low-key, keeps you locked in', lane: 'dial', energy: .4, c1: '#5ec8ff', c2: '#7c5cff' },
  { name: 'Smooth', sub: 'easy groove, nothing loud', lane: 'dial', energy: .55, c1: '#5ef2d0', c2: '#5ec8ff' },
  { name: 'Yours', sub: 'your usual, all your lanes', lane: 'dial', energy: .7, c1: '#c77dff', c2: '#ff4fb8' },
  { name: 'Hype', sub: 'rap that hits hard', lane: 'dial', energy: .8, c1: '#ff9f1c', c2: '#ff4fb8' },
  { name: 'Rage', sub: 'full send', lane: 'dial', energy: .93, c1: '#ff3b30', c2: '#ff9f1c' }
];
{
  const wrap = $('dialWrap'), knob = $('knob2'), card = $('dialCard'), N = 31, SWEEP = 270;
  let val = (store.get('dial') ?? 2) / 4, zone = Math.round(val * 4), dragging = false, timer = null, tuning = false, startA = 0, startV = 0;
  // LED ring: 31 segments over a 270 degree sweep, coloured from icy blue to red
  const ledCol = i => { const t = i / (N - 1); const stops = [[94, 200, 255], [124, 92, 255], [199, 125, 255], [255, 79, 184], [255, 159, 28], [255, 59, 48]];
    const f = t * (stops.length - 1), k = Math.min(stops.length - 2, Math.floor(f)), r = f - k; return `rgb(${stops[k].map((c, j) => Math.round(c + (stops[k + 1][j] - c) * r)).join(',')})`; };
  $('leds').innerHTML = Array.from({ length: N }, (_, i) => `<i style="--r:${-135 + i * SWEEP / (N - 1)}deg;--c:${ledCol(i)}"></i>`).join('');
  $('zLabels').innerHTML = ZONES.map((z, i) => `<button data-z="${i}" style="--r:${-135 + i * SWEEP / 4}deg"><span>${z.name.toUpperCase()}</span></button>`).join('');
  const leds = [...$('leds').children];
  function paint(v, live) {
    const zi = Math.round(v * 4), z = ZONES[zi];
    knob.style.transform = `rotate(${-135 + v * SWEEP}deg)`;
    const lit = Math.round(v * (N - 1));
    leds.forEach((l, i) => l.classList.toggle('on', i <= lit));
    card.style.setProperty('--d1', z.c1); card.style.setProperty('--d2', z.c2);
    card.className = 'dialcard z' + zi + (tuning ? ' tuning' : '');
    const nm = $('dialName'); nm.textContent = z.name.toUpperCase(); nm.dataset.text = z.name.toUpperCase();
    $('dialSub').textContent = tuning ? '// re-tuning your queue…' : '// ' + z.sub;
    $('zLabels').querySelectorAll('button').forEach(b => b.classList.toggle('on', +b.dataset.z === zi));
    if (live && zi !== zone) { zone = zi; card.classList.remove('hit'); void card.offsetWidth; card.classList.add('hit'); }
  }
  const angle = e => { const r = wrap.getBoundingClientRect(); return Math.atan2(e.clientX - (r.left + r.width / 2), -(e.clientY - (r.top + r.height / 2))) * 180 / Math.PI; };
  knob.addEventListener('pointerdown', e => { dragging = true; knob.setPointerCapture(e.pointerId); startA = angle(e); startV = val; clearTimeout(timer); knob.classList.add('grab'); });
  knob.addEventListener('pointermove', e => {
    if (!dragging) return;
    let d = angle(e) - startA; if (d > 180) d -= 360; if (d < -180) d += 360;
    val = Math.max(0, Math.min(1, startV + d / SWEEP)); if (Math.abs(d) > 90) { startA = angle(e); startV = val; }
    paint(val, true);
  });
  const release = () => { if (!dragging) return; dragging = false; knob.classList.remove('grab'); commit(Math.round(val * 4)); };
  knob.addEventListener('pointerup', release); knob.addEventListener('pointercancel', release);
  $('zLabels').onclick = e => { const b = e.target.closest('button[data-z]'); if (b) { val = +b.dataset.z / 4; paint(val, true); commit(+b.dataset.z); } };
  function commit(zi) { val = zi / 4; zone = zi; store.set('dial', zi); paint(val); clearTimeout(timer); timer = setTimeout(() => retune(zi), 500); }
  async function retune(z) {
    if (tuning) return; tuning = true; paint(val);
    try {
      const Z = ZONES[z];
      const s = await engine.build({ mode: 'dial', laneId: Z.lane, energy: Z.energy, near: state?.item?.artists?.[0]?.name, onStep: x => { $('dialSub').textContent = '// ' + x.toLowerCase() + '…'; } });
      const list = fullList(s); if (!list.length) throw new Error('No songs found for ' + Z.name + ' right now.');
      const it = state?.item;
      if (it && state.is_playing) {
        const pos = (state.progress_ms || 0) + (Date.now() - stamp);
        const all = [{ id: it.id, uri: it.uri }, ...list.filter(t => t.id !== it.id)];
        await playUris(all.map(t => t.uri), 0, pos); goLive(s, all);
        toast(Z.name + ' mode: your next ' + list.length + ' songs are re-tuned');
      } else { await playUris(list.map(t => t.uri)); goLive(s, list); toast('Playing ' + Z.name); }
    } catch (e) { if (!e.silent) toast(e.message); }
    finally { tuning = false; paint(val); }
  }
  paint(val);
}

// ---------- hidden gems (beta) ----------
$('gems').value = Math.round((store.get('gems') ?? .5) * 100);
const gemsLabel = () => { const v = +$('gems').value; $('gemsVal').textContent = v < 35 ? 'Leaning well-known' : v > 65 ? 'Leaning underground' : 'Balanced'; $('gems').style.setProperty('--p', v + '%'); };
$('gems').oninput = gemsLabel; $('gems').onchange = () => { store.set('gems', +$('gems').value / 100); toast('Next sessions will use this'); };
gemsLabel();

// ---------- weekly stats ----------
function drawStats() {
  const s = engine.stats();
  const tops = l => l.length ? l.map(([a, n]) => `<span>${esc(a)} <i>${n}</i></span>`).join('') : '<span class="dimmed">Nothing yet</span>';
  $('statsBody').innerHTML = `<div class="nums">
    <div><b>${s.plays}</b><small>plays</small></div><div><b>${s.newPlays}</b><small>new finds played</small></div>
    <div><b>${s.saved}</b><small>loved</small></div><div><b>${s.passed}</b><small>passed</small></div></div>
    <h4>Most played artists</h4><div class="tops">${tops(s.topArtists)}</div>
    <h4>Top new finds</h4><div class="tops">${tops(s.topNew)}</div>
    ${s.topSong ? `<h4>On repeat</h4><p class="hint">${esc(s.topSong[0])} · ${s.topSong[1]} plays</p>` : ''}`;
}

// ---------- swipe ----------
const audio = new Audio(); audio.preload = 'auto'; audio.setAttribute('playsinline', '');
let deck = [], di = 0, picks = [], unlocked = false, swLane = 'mix';
const pvP = {}, pvUrl = {};
function prefetch(i) {
  for (const t of deck.slice(i, i + 6)) if (t && !pvP[t.id]) pvP[t.id] = engine.preview(t.dzid).then(u => (pvUrl[t.id] = u || '', u));
}
function openSwipe(s) {
  swLane = s.laneId || 'mix';
  deck = [...s.tracks, ...(s.more || [])]; di = 0; picks = [];
  $('swipe').hidden = false; $('swEnd').hidden = true; $('card').hidden = false;
  if (state?.is_playing) api('/me/player/pause', { method: 'PUT' }).then(() => setTimeout(poll, 400)).catch(() => {});
  prefetch(0);
  if (!unlocked) { $('swStart').hidden = false; $('swStart').disabled = true; pvP[deck[0]?.id]?.finally(() => $('swStart').disabled = false); }
  showCard();
}
function showCard() {
  const c = $('card'); c.style.transition = 'none'; c.style.transform = ''; c.querySelectorAll('.stamp').forEach(x => x.style.opacity = 0);
  $('swProg').style.width = '0';
  $('swCount').textContent = `${picks.length} saved · ${Math.min(di + 1, deck.length)} of ${deck.length}`;
  if (di >= deck.length) return endSwipe();
  const t = deck[di];
  $('swImg').src = t.big || t.img || ''; $('swTitle').textContent = t.name; $('swArtist').textContent = t.artist;
  $('swSrc').textContent = [t.src, t.bpm && t.bpm + ' bpm'].filter(Boolean).join(' · ');
  prefetch(di);
  // decide() already started this clip inside your swipe; only start it here if it isn't going yet
  const go = u => {
    if (deck[di] !== t) return;
    if (!u) { audio.pause(); $('swSrc').textContent = 'No preview for this one, swipe on feel'; return; }
    if (audio.src !== u) audio.src = u;
    if (unlocked && audio.paused) playClip();
  };
  if (pvUrl[t.id] !== undefined) go(pvUrl[t.id]); else pvP[t.id].then(go);
}
// iPhone lets a page make sound only after a tap. Playing a silent clip inside the tap that starts a round
// unlocks this player for the rest of the round, so every next clip can start by itself.
const SILENT = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';
function unlockAudio() { if (unlocked) return; try { audio.src = SILENT; const p = audio.play(); unlocked = true; p && p.catch(() => {}); } catch {} }
// iPhone only lets sound start from a tap; if it refuses, show a big tap-to-play button instead of staying silent
function playClip() {
  audio.play().then(() => { $('swStart').hidden = true; }).catch(() => { $('swStart').textContent = 'Tap to hear it'; $('swStart').disabled = false; $('swStart').hidden = false; });
}
audio.ontimeupdate = () => { $('swProg').style.width = (audio.duration ? audio.currentTime / audio.duration * 100 : 0) + '%'; };
$('swStart').onclick = () => { unlocked = true; $('swStart').hidden = true; const u = pvUrl[deck[di]?.id]; if (u) { if (audio.src !== u) audio.src = u; playClip(); } };
function decide(yes) {
  const t = deck[di]; if (!t) return;
  if (!unlocked) { unlocked = true; $('swStart').hidden = true; }
  engine.markSeen(t.id);
  if (yes) {
    picks.push(t); engine.feedback(t, 'love');
    if (hasScope('user-library-modify')) api('/me/library?' + new URLSearchParams({ uris: t.uri }), { method: 'PUT' }).catch(() => {});
  } else engine.feedback(t, 'pass');
  // start the next preview right inside the tap/swipe, so iPhone allows the sound
  const nx = deck[di + 1]; if (nx && pvUrl[nx.id]) { audio.src = pvUrl[nx.id]; playClip(); } else audio.pause();
  const c = $('card'); c.style.transition = 'transform .25s ease-in'; c.style.transform = `translateX(${yes ? 140 : -140}%) rotate(${yes ? 18 : -18}deg)`;
  setTimeout(() => { di++; showCard(); }, 230);
}
function endSwipe() {
  audio.pause(); $('card').hidden = true; $('swEnd').hidden = false; $('swStart').hidden = true;
  $('swEndT').textContent = picks.length ? `You saved ${picks.length} song${picks.length > 1 ? 's' : ''}` : 'Nothing saved this round';
  $('swEndP').textContent = picks.length ? 'They\'re in your Liked Songs. Pulse will lean toward these artists from now on.' : 'Pulse will steer away from those. Try another source.';
  $('swPlay').hidden = $('swSave').hidden = !picks.length; $('swSave').disabled = false; $('swSave').textContent = 'Save picks as playlist';
}
// drag
{
  const c = $('card'); let x0 = null, dx = 0;
  c.addEventListener('pointerdown', e => { x0 = e.clientX; dx = 0; c.setPointerCapture(e.pointerId); c.style.transition = 'none'; });
  c.addEventListener('pointermove', e => {
    if (x0 === null) return; dx = e.clientX - x0;
    c.style.transform = `translateX(${dx}px) rotate(${dx / 18}deg)`;
    c.querySelector('.stamp.yes').style.opacity = Math.max(0, Math.min(1, dx / 90));
    c.querySelector('.stamp.no').style.opacity = Math.max(0, Math.min(1, -dx / 90));
  });
  const up = () => { if (x0 === null) return; x0 = null;
    if (Math.abs(dx) < 6) { const t = deck[di]; if (t) { audio.pause(); act(async () => { await playUris([t.uri]); toast('Playing the full song in Spotify'); }); } return; }
    if (Math.abs(dx) > 90) decide(dx > 0); else { c.style.transition = 'transform .2s'; c.style.transform = ''; c.querySelectorAll('.stamp').forEach(x => x.style.opacity = 0); } };
  c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
}
$('swYes').onclick = () => decide(true);
$('swNo').onclick = () => decide(false);
$('swReplay').onclick = () => { if (!audio.src) return; unlocked = true; $('swStart').hidden = true; audio.currentTime = 0; audio.play().catch(() => {}); };
$('swClose').onclick = () => { audio.pause(); $('swipe').hidden = true; };
$('swPlay').onclick = () => act(async () => { await playUris(picks.map(t => t.uri)); audio.pause(); $('swipe').hidden = true; toast('Playing your picks'); });
$('swSave').onclick = () => act(async () => {
  const b = $('swSave'); b.disabled = true; b.textContent = 'Saving…';
  try {
    const d = new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
    const pl = await api('/me/playlists', { method: 'POST', body: JSON.stringify({ name: `Pulse · Swipe picks · ${d}`, public: false, description: 'Songs you swiped right on in Pulse.' }) });
    await api(`/playlists/${pl.id}/items`, { method: 'POST', body: JSON.stringify({ uris: picks.map(t => t.uri) }) });
    b.textContent = 'Saved'; toast('Saved to your Spotify playlists');
  } catch (e) { b.disabled = false; b.textContent = 'Save picks as playlist'; throw e; }
});
$('swMore').onclick = async () => {
  unlockAudio(); const b = $('swMore'); b.disabled = true; b.textContent = 'Finding more…';
  try { openSwipe(await engine.build({ mode: 'swipe', laneId: swLane })); }
  catch (e) { toast(e.message); }
  finally { b.disabled = false; b.textContent = 'Swipe more'; }
};
document.addEventListener('keydown', e => { if ($('swipe').hidden) return; if (e.key === 'ArrowRight') decide(true); if (e.key === 'ArrowLeft') decide(false); if (e.key === 'Escape') $('swClose').click(); });

// ---------- new drops ----------
let dropsList = [], dropsAt = 0;
async function loadDrops(force) {
  if (!force && Date.now() - dropsAt < 6e5 && dropsList.length) return;
  try {
    dropsList = await engine.drops(force); dropsAt = Date.now();
    $('drops').innerHTML = dropsList.length ? dropsList.map((d, i) => `<li data-d="${i}"><img src="${esc(d.img)}" alt="" loading="lazy"><div class="t"><b>${d.yours ? '' : '<span class="tag fav">NEAR</span>'}${esc(d.title)}</b><small>${esc(d.artist)} · ${esc(d.type || 'release')} · ${ago(d.at)}${d.via ? ' · like ' + esc(d.via) : ''}</small></div><button class="chip" data-play="${i}">Play</button></li>`).join('')
      : '<li><small>Nothing new from your artists in the last 6 weeks.</small></li>';
  } catch (e) { $('drops').innerHTML = `<li><small>${esc(e.message)}</small></li>`; }
}
$('drops').onclick = e => {
  const li = e.target.closest('li[data-d]'); if (!li) return;
  const d = dropsList[+li.dataset.d], b = li.querySelector('button');
  act(async () => {
    b.textContent = '…';
    try {
      const a = await engine.findAlbum(d);
      if (!a) throw new Error('Couldn\'t find "' + d.title + '" on Spotify yet.');
      await playBody({ context_uri: a.uri });
      toast('Playing ' + d.title);
    } finally { b.textContent = 'Play'; }
  });
};

// ---------- taste panel ----------
function drawTaste() {
  const st = engine.state();
  const rest = Object.entries(st.rest).filter(([, r]) => r.until > Date.now()).sort((a, b) => b[1].until - a[1].until);
  const left = r => Math.max(1, Math.ceil((r.until - Date.now()) / 864e5)) + ' days left';
  $('restList').innerHTML = rest.map(([id, r]) => `<li><div class="t"><b>${esc(r.name || 'A song you played ' + r.plays + ' times')}</b><small>${esc([r.artist, r.auto ? 'auto, you played it ' + r.plays + ' times in 2 weeks' : 'you rested it', left(r)].filter(Boolean).join(' · '))}</small></div><button class="chip" data-unrest="${esc(id)}">Bring back</button></li>`).join('');
  const nv = [...Object.entries(st.never.tracks).map(([id, t]) => ({ k: 't', id, label: t.name, sub: t.artist })), ...Object.entries(st.never.artists).map(([id, n]) => ({ k: 'a', id: n, label: n, sub: 'artist' }))];
  $('neverList').innerHTML = nv.map(x => `<li><div class="t"><b>${esc(x.label)}</b><small>${esc(x.sub)}</small></div><button class="chip" data-unnever="${x.k}:${esc(x.id)}">Allow</button></li>`).join('');
  $('tasteSum').textContent = `${rest.length} resting · ${nv.length} blocked`;
}
$('restList').onclick = e => { const b = e.target.closest('[data-unrest]'); if (!b) return; engine.rest({ id: b.dataset.unrest }, false); drawTaste(); toast('Back in rotation'); };
$('neverList').onclick = e => {
  const b = e.target.closest('[data-unnever]'); if (!b) return;
  const [k, ...rest] = b.dataset.unnever.split(':'), id = rest.join(':');
  if (k === 't') { engine.unblockTrack(id); const all = store.get('fb') || {}; delete all[id]; store.set('fb', all); } else engine.blockArtist(id, false);
  drawTaste(); drawSession();
};
$('relearn').onclick = async () => { $('relearn').disabled = true; try { await engine.taste(true); await loadLanes(true); toast('Taste updated from your latest listening'); } catch (e) { toast(e.message); } finally { $('relearn').disabled = false; } };

// more like the song playing now: build around it and play non-stop
$('likeThis').onclick = async () => {
  const it = state?.item, b = $('likeThis'); if (!it || b.disabled) { if (!it) say('Play a song first.'); return; }
  b.disabled = true; const txt = $('likeThisTxt');
  try {
    const s = await engine.build({ mode: 'like', song: { id: it.id, name: it.name, artists: it.artists.map(a => a.name) }, onStep: x => txt.textContent = x + '…' });
    const list = fullList(s); if (!list.length) throw new Error('Couldn\'t find songs like this one yet.');
    // keep the current song going; the new ones follow it
    const pos = (state.progress_ms || 0) + (state.is_playing ? Date.now() - stamp : 0);
    const all = [{ id: it.id, uri: it.uri }, ...list.filter(t => t.id !== it.id)];
    await playUris(all.map(t => t.uri), 0, pos); goLive(s, all);
    toast(list.length + ' songs like ' + it.name + ' are up next, non-stop');
  } catch (e) { say(e.message); }
  finally { b.disabled = false; txt.textContent = 'More like this song'; }
};

// rest the song that's playing now, and skip it
$('restBtn').onclick = () => {
  const it = state?.item; if (!it) return;
  engine.rest({ id: it.id, name: it.name, artists: it.artists });
  $('restBtn').setAttribute('aria-pressed', 'true');
  toast('Resting "' + it.name + '" for 3 weeks');
  act(() => api('/me/player/next', { method: 'POST' }));
  drawTaste();
};
function drawRestBtn(it) { $('restBtn').setAttribute('aria-pressed', !!(it && engine.state().rest[it.id])); }

// learn from skips: a Pulse song skipped in its first 30 seconds counts a little against its artist
let lastSeen = null;
function watchSkips(it) {
  const prev = lastSeen;
  lastSeen = it ? { id: it.id, name: it.name, artist: it.artists?.[0]?.name || '', pos: state.progress_ms || 0 } : null;
  if (!prev || !it || prev.id === it.id || prev.pos > 30000) return;
  const s = engine.state().sessions;
  const inSession = Object.values(s).some(x => x.tracks.some(t => t.id === prev.id && t.isNew));
  if (inSession) engine.feedback(prev, 'skip');
}
function seen(it) { if (lastSeen && it && lastSeen.id === it.id) lastSeen.pos = state.progress_ms || 0; }

// setup + auth buttons
$('redir').textContent = REDIRECT;
$('copyRedir').onclick = async () => { try { await navigator.clipboard.writeText(REDIRECT); $('copyRedir').textContent = 'Copied'; } catch { $('copyRedir').textContent = 'Select and copy'; } };
$('saveCid').onclick = () => {
  const v = $('cid').value.trim();
  if (!/^[0-9a-f]{32}$/i.test(v)) { $('setupErr').textContent = 'That doesn\'t look like a Client ID (32 letters and numbers).'; return; }
  store.set('cid', v); login();
};
$('loginBtn').onclick = login;
$('resetCid').onclick = () => { store.del('cid'); show('setup'); };
function signOut() { store.del('tok'); show(store.get('cid') ? 'login' : 'setup'); }
$('logout').onclick = signOut;

// ---------- boot ----------
(async () => {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(r => r.update()).catch(() => {});
    // when a new version takes over, reload once so you see it straight away
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (!reloaded && navigator.serviceWorker.controller) { reloaded = true; location.reload(); } });
  }
  await handleCallback();
  if (!store.get('cid')) return show('setup');
  if (!store.get('tok')) return show('login');
  show('app');
  poll();
  setInterval(poll, 4000);
  setInterval(() => { if (!document.hidden) tick(); }, 500);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
  engine.syncHistory();
  setTimeout(autoWake, 1200);
  setInterval(() => { if (!document.hidden) engine.syncHistory(); }, 10 * 6e4);
})();
}
