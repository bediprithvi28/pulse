// Pulse: personal Spotify remote. Phase 1: sign-in (PKCE), now playing, controls, devices, queue.
{
const $ = id => document.getElementById(id);
const REDIRECT = location.origin + location.pathname.replace(/index\.html$/, '');
const SCOPES = [
  'user-read-playback-state', 'user-modify-playback-state', 'user-read-currently-playing',
  'user-top-read', 'user-read-recently-played', 'user-library-read',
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
  const t = { access: j.access_token, refresh: j.refresh_token || store.get('tok')?.refresh, exp: Date.now() + (j.expires_in - 60) * 1000 };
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
function say(t) { $('msg').textContent = t || ''; clearTimeout(msgTimer); if (t) msgTimer = setTimeout(() => $('msg').textContent = '', 5000); }
const fmt = ms => { const s = Math.floor((ms || 0) / 1000); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let state = null, stamp = 0;
function draw() {
  const it = state?.item;
  $('title').textContent = it ? it.name : 'Open Spotify and play something';
  $('artist').textContent = it ? it.artists.map(a => a.name).join(', ') : 'Pulse controls the Spotify app on your phone.';
  const img = it?.album?.images?.[0]?.url || '';
  if ($('cover').getAttribute('src') !== img) {
    if (img) $('cover').src = img; else $('cover').removeAttribute('src');
    $('bg').style.backgroundImage = img ? `url("${img}")` : 'none';
  }
  $('devName').textContent = state?.device?.name || 'No device';
  const playing = !!state?.is_playing;
  $('icoPlay').hidden = playing; $('icoPause').hidden = !playing;
  tick();
}
function tick() {
  const it = state?.item; if (!it) { $('prog').style.width = '0'; $('tcur').textContent = $('tdur').textContent = '0:00'; return; }
  const pos = Math.min(it.duration_ms, (state.progress_ms || 0) + (state.is_playing ? Date.now() - stamp : 0));
  $('prog').style.width = (pos / it.duration_ms * 100) + '%';
  $('tcur').textContent = fmt(pos); $('tdur').textContent = fmt(it.duration_ms);
}

async function poll() {
  if (document.hidden || $('app').hidden) return;
  try { state = await api('/me/player'); stamp = Date.now(); draw(); }
  catch (e) { if (!/connect/i.test(e.message)) say(e.message); }
}

async function act(fn) {
  try { await fn(); setTimeout(poll, 350); }
  catch (e) { say(e.message); }
}

$('play').onclick = () => act(async () => {
  if (state?.is_playing) { await api('/me/player/pause', { method: 'PUT' }); state.is_playing = false; }
  else { await api('/me/player/play', { method: 'PUT' }); if (state) state.is_playing = true; }
  stamp = Date.now(); draw();
});
$('next').onclick = () => act(() => api('/me/player/next', { method: 'POST' }));
$('prev').onclick = () => act(() => api('/me/player/previous', { method: 'POST' }));

// devices
async function loadDevices() {
  $('devices').innerHTML = '<li><small>Loading…</small></li>';
  try {
    const d = (await api('/me/player/devices'))?.devices || [];
    $('devices').innerHTML = d.length ? d.map(x => `<li class="${x.is_active ? 'active' : ''}"><div class="t"><b>${esc(x.name)}</b><small>${esc(x.type)}</small></div><button class="mini" data-dev="${esc(x.id)}">Play here</button></li>`).join('')
      : '<li><small>No devices found.</small></li>';
  } catch (e) { $('devices').innerHTML = `<li><small>${esc(e.message)}</small></li>`; }
}
$('devBtn').onclick = () => { $('sheet').hidden = false; loadDevices(); };
$('devClose').onclick = () => $('sheet').hidden = true;
$('devRefresh').onclick = loadDevices;
$('sheet').onclick = e => { if (e.target === $('sheet')) $('sheet').hidden = true; };
$('devices').onclick = e => {
  const b = e.target.closest('button[data-dev]'); if (!b) return;
  act(async () => { await api('/me/player', { method: 'PUT', body: JSON.stringify({ device_ids: [b.dataset.dev], play: true }) }); $('sheet').hidden = true; });
};

// search + queue (Spotify returns at most 10 results)
$('searchForm').onsubmit = async e => {
  e.preventDefault();
  const q = $('q').value.trim(); if (!q) return;
  $('results').innerHTML = '<li><small>Searching…</small></li>';
  try {
    const r = await api('/search?' + new URLSearchParams({ q, type: 'track', limit: 10 }));
    const items = r?.tracks?.items || [];
    $('results').innerHTML = items.length ? items.map(t => `<li><img src="${esc(t.album?.images?.at(-1)?.url || '')}" alt=""><div class="t"><b>${esc(t.name)}</b><small>${esc(t.artists.map(a => a.name).join(', '))}</small></div><button class="mini" data-uri="${esc(t.uri)}">Queue</button></li>`).join('')
      : '<li><small>No results.</small></li>';
  } catch (err) { $('results').innerHTML = `<li><small>${esc(err.message)}</small></li>`; }
};
$('results').onclick = e => {
  const b = e.target.closest('button[data-uri]'); if (!b) return;
  act(async () => { await api('/me/player/queue?' + new URLSearchParams({ uri: b.dataset.uri }), { method: 'POST' }); b.textContent = 'Queued'; b.disabled = true; });
};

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
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  await handleCallback();
  if (!store.get('cid')) return show('setup');
  if (!store.get('tok')) return show('login');
  show('app');
  poll();
  setInterval(poll, 4000);
  setInterval(() => { if (!document.hidden) tick(); }, 500);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
})();
}
