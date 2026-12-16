// Pulse taste engine.
// Learns taste from Spotify history, splits it into lanes, finds fresh songs via Deezer
// (related artists + artist radio), matches them on Spotify, reads tempo/energy from
// ReccoBeats, and builds mode sessions. All network access is injected, so it runs in
// the browser and in tests.
(function (root) {
'use strict';

const DAY = 864e5;
const MODES = {
  gym:   { name: 'Gym',   energy: [.65, 1, .85], dance: [.4, 1, .7],  speech: [0, 1, .2],  tempo: [120, 175], order: 'rise',   newShare: .75 },
  walk:  { name: 'Walk',  energy: [.35, .8, .58], dance: [.5, 1, .68], speech: [0, .6, .12], tempo: [95, 130],  order: 'steady', newShare: .7 },
  focus: { name: 'Focus', energy: [.2, .65, .42], dance: [.3, .9, .6], speech: [0, .2, .06], tempo: [80, 130],  order: 'steady', newShare: .65 },
  swipe: { name: 'Swipe', energy: [.3, 1, .7], dance: [0, 1, .6], speech: [0, 1, .15], tempo: [70, 180], order: 'steady', newShare: 1 },
  dial:  { name: 'Dial', energy: [.3, 1, .7], dance: [0, 1, .6], speech: [0, 1, .15], tempo: [70, 180], order: 'steady', newShare: .75 },
  like:  { name: 'Like this', energy: [.3, 1, .7], dance: [0, 1, .6], speech: [0, 1, .1], tempo: [70, 180], order: 'steady', newShare: .85 },
  aux:   { name: 'Aux',   energy: [.6, 1, .8],  dance: [.62, 1, .8],  speech: [0, .5, .12], tempo: [100, 160], order: 'build',  newShare: .6 }
};
// Aux is a dance thing: pick a style. Seeds are your own artists in that style first, then these.
const STYLES = {
  chillrap:  { name: 'Chill rap', tempo: [70, 150], energy: [.25, .68, .45], speech: [0, .45, .15], seeds: ['Lucki', 'Larry June', 'Isaiah Rashad', 'MAC MILLER', 'Smino', 'Earl Sweatshirt', 'Autumn!', 'Joey Bada$$'] },
  lofi:      { name: 'Lo-fi beats', tempo: [65, 100], energy: [.1, .5, .3], speech: [0, .15, .04], seeds: ['Nujabes', 'Idealism', 'Tomppabeats', 'Jinsang', 'J Dilla'] },
  chillvibes:{ name: 'Chill vibes', tempo: [70, 130], energy: [.2, .62, .4], speech: [0, .3, .07], seeds: ['Brent Faiyaz', 'Daniel Caesar', 'Steve Lacy', 'Frank Ocean', 'Joji', 'd4vd', 'Kali Uchis', 'Dijon'] },
  rage:      { name: 'Rage', tempo: [140, 175], energy: [.7, 1, .9], seeds: ['Ken Carson', 'Destroy Lonely', 'Homixide Gang', 'Yeat', 'xtsy*', 'Nettspend', 'OsamaSon', 'LAZER DIM 700', 'che', 'Playboi Carti'] },
  rap:       { name: 'Rap', tempo: [125, 165], energy: [.6, .95, .8], seeds: ['Playboi Carti', 'Don Toliver', 'Travis Scott', 'Lil Uzi Vert', 'Future', '21 Savage', 'Destroy Lonely', 'Yeat'] },
  spanish:   { name: 'Spanish', tempo: [88, 150], energy: [.6, 1, .82], seeds: ['Eladio Carrion', 'Anuel AA', 'Myke Towers', 'Bryant Myers', 'Young Miko', 'Quevedo', 'Bad Bunny', 'Arcangel'] },
  techhouse: { name: 'Tech house', dance: true, tempo: [124, 132], energy: [.7, 1, .88], seeds: ['Mau P', 'Fisher', 'Chris Lorenzo', 'ANOTR', 'Cloonee', 'James Hype', 'Odd Mob', 'PAWSA', 'Dennis Cruz', 'Max Dean'] },
  house:     { name: 'House', dance: true, tempo: [118, 128], energy: [.55, .95, .78], seeds: ['Dom Dolla', 'John Summit', 'Chris Lake', 'MK', 'Disclosure', 'Purple Disco Machine', 'Fred again..', 'Peggy Gou'] },
  techno:    { name: 'Techno', dance: true, tempo: [128, 150], energy: [.7, 1, .9], seeds: ['Charlotte de Witte', 'Amelie Lens', 'I Hate Models', 'Sara Landry', 'Indira Paganotto', 'Reinier Zonneveld', 'Adam Beyer', 'Klangkuenstler', 'Funk Tribu'] },
  melodic:   { name: 'Melodic & afro', dance: true, tempo: [118, 128], energy: [.5, .9, .72], seeds: ['Anyma', 'Tale Of Us', 'Argy', 'Mathame', 'Keinemusik', '&ME', 'Black Coffee', 'Innellea'] }
};
STYLES.dance = { name: 'All dance', dance: true, tempo: [118, 145], energy: [.6, 1, .85], seeds: ['techhouse', 'house', 'techno', 'melodic'].flatMap(k => STYLES[k].seeds.slice(0, 3)) };
const REST_PLAYS = 6;        // plays in the window that make a song "overplayed"
const REST_WINDOW = 14 * DAY;
const REST_FOR = 21 * DAY;

// You never want Bollywood. Film songs on Spotify are titled 'Song (From "Movie")'; these are the big playback singers.
const BOLLY = new Set(['arijitsingh','shreyaghoshal','nehakakkar','atifaslam','jubinnautiyal','pritam','vishalshekhar','arrahman','sonunigam','shaan',
  'armaanmalik','darshanraval','tulsikumar','sunidhichauhan','kkk','kk','mohitchauhan','shankarmahadevan','vishaldadlani','salimsulaimanmerchant','salimsulaiman',
  'amitmishra','javedali','palakmuchhal','monalithakur','asheeskaur','sachetparampara','sachettandon','parampara','tanishkbagchi','mithoon','amaalmallik',
  'sachinjigar','vishalmishra','jasleenroyal','ankittiwari','kumarsanu','udit narayan','uditnarayan','alkayagnik','latamangeshkar','kishorekumar','mohammedrafi',
  'ashabhosle','himeshreshammiya','meetbros','shankarehsaanloy','amittrivedi','sukhwindersingh','benny dayal','bennydayal','neetimohan','dhvanibhanushali']);
const isBolly = (title, artists) => /\(from\s+["“]|from the (film|movie)|\bost\b/i.test(title || '') || (artists || []).some(a => BOLLY.has(String(a).toLowerCase().replace(/[^a-z0-9]+/g, '')));

// ---------- helpers ----------
const norm = s => String(s || '').toLowerCase()
  .replace(/\s*[\(\[].*?(feat|ft|with|prod|remix|version|edit|remaster).*?[\)\]]/g, '')
  .replace(/\s+-\s+(.*remaster.*|.*version.*|.*edit.*)$/g, '')
  .replace(/[^a-z0-9À-ɏऀ-ॿ ]+/g, ' ').replace(/\s+/g, ' ').trim();
const nameKey = s => String(s || '').toLowerCase().replace(/[^a-z0-9À-ɏऀ-ॿ]+/g, '');
const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const chunk = (a, n) => { const o = []; for (let i = 0; i < a.length; i += n) o.push(a.slice(i, i + n)); return o; };
function shuffle(a, rnd = Math.random) { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
// how well x sits in [lo, hi] with ideal t: 1 at t, ~.6 at the edges, falling off outside
function fit(x, [lo, hi, t]) {
  if (x == null) return .5;
  if (x < lo) return clamp(.6 - (lo - x) * 3);
  if (x > hi) return clamp(.6 - (x - hi) * 3);
  const span = Math.max(t - lo, hi - t) || 1;
  return 1 - .4 * Math.abs(x - t) / span;
}
// tempo detectors often read half or double: take the best of the three
function tempoFit(bpm, [lo, hi]) {
  if (!bpm) return .5;
  let best = 0;
  for (const t of [bpm, bpm / 2, bpm * 2]) {
    const d = t < lo ? lo - t : t > hi ? t - hi : 0;
    best = Math.max(best, clamp(1 - d / 25));
  }
  return best;
}
const vec = f => [f.energy ?? .5, f.danceability ?? .5, Math.min(1, (f.speechiness ?? .1) * 3), f.valence ?? .5, f.acousticness ?? .2];
const dist = (a, b) => Math.sqrt(a.reduce((s, x, i) => s + (x - b[i]) ** 2, 0));
const mean = vs => vs.length ? vs[0].map((_, i) => vs.reduce((s, v) => s + v[i], 0) / vs.length) : null;

// ---------- engine ----------
function createEngine({ spotify, deezer, recco, store, now = () => Date.now(), log = () => {} }) {
  const cache = {
    get(k, maxAge) { const v = store.get('c.' + k); return v && (!maxAge || now() - v.t < maxAge) ? v.v : undefined; },
    set(k, v) { store.set('c.' + k, { t: now(), v }); }
  };

  // ----- learning state (persisted) -----
  const S = () => store.get('engine') || { plays: [], rest: {}, never: { tracks: {}, artists: {} }, artistBias: {}, sessions: {} };
  const save = s => store.set('engine', s);

  // ----- history -----
  async function syncHistory() {
    const s = S();
    let r;
    try { r = await spotify('/me/player/recently-played?limit=50'); } catch (e) { log('recent failed', e); return s; }
    const seen = new Set(s.plays.map(p => p.at));
    for (const it of r?.items || []) {
      const at = Date.parse(it.played_at);
      if (!seen.has(at) && it.track?.id) s.plays.push({ id: it.track.id, at, a: it.track.artists?.[0]?.name || '', n: it.track.name });
    }
    s.plays = s.plays.filter(p => now() - p.at < 90 * DAY).sort((a, b) => a.at - b.at).slice(-3000);
    autoRest(s);
    save(s);
    return s;
  }
  function autoRest(s) {
    const counts = {}, last = {};
    for (const p of s.plays) if (now() - p.at < REST_WINDOW) { counts[p.id] = (counts[p.id] || 0) + 1; last[p.id] = p; }
    for (const [id, n] of Object.entries(counts)) {
      // a song you brought back stays out of auto-rest for a while
      if (n >= REST_PLAYS && !s.rest[id] && !(s.keep?.[id] > now())) s.rest[id] = { until: now() + REST_FOR, auto: true, plays: n, name: last[id].n || '', artist: last[id].a || '' };
    }
    for (const [id, r] of Object.entries(s.rest)) if (r.until < now()) delete s.rest[id];
  }
  function logPlay(track) { // called by the app when it sees a new song playing
    const s = S(); s.plays.push({ id: track.id, at: now(), a: track.artists?.[0]?.name || '', n: track.name });
    autoRest(s); save(s);
  }
  function rest(track, on = true) {
    const s = S();
    if (on) s.rest[track.id] = { until: now() + REST_FOR, auto: false, name: track.name, artist: track.artists?.[0]?.name || track.artist || '' };
    else { delete s.rest[track.id]; (s.keep ||= {})[track.id] = now() + REST_WINDOW; }
    save(s);
  }
  function feedback(t, kind) { // kind: love | less | pass | never | skip
    const s = S(), a = nameKey(t.artist);
    (s.log ||= []).push({ k: kind, at: now(), a: t.artist || '', id: t.id }); s.log = s.log.filter(e => now() - e.at < 60 * DAY);
    const d = { love: .25, less: -.25, pass: -.12, skip: -.08, never: -1 }[kind] || 0;
    s.artistBias[a] = clamp((s.artistBias[a] || 0) + d, -1, 1);
    if (kind === 'never') s.never.tracks[t.id] = { name: t.name, artist: t.artist };
    save(s);
  }
  function blockArtist(name, on = true) { const s = S(); if (on) s.never.artists[nameKey(name)] = name; else delete s.never.artists[nameKey(name)]; save(s); }
  function unblockTrack(id) { const s = S(); delete s.never.tracks[id]; save(s); }

  // ----- taste: top tracks + artists -----
  async function taste(force) {
    const hit = !force && cache.get('taste', DAY);
    if (hit) return hit;
    const get = p => spotify(p).catch(e => { log('taste part failed', p, e); return null; });
    const [ts, tm, as, am] = await Promise.all([
      get('/me/top/tracks?limit=50&time_range=short_term'), get('/me/top/tracks?limit=50&time_range=medium_term'),
      get('/me/top/artists?limit=30&time_range=short_term'), get('/me/top/artists?limit=30&time_range=medium_term')]);
    const tracks = new Map(), artists = new Map();
    const addT = (list, w) => (list?.items || []).forEach((t, i) => {
      const k = t.id; const o = tracks.get(k) || { id: t.id, uri: t.uri, name: t.name, artist: t.artists?.[0]?.name || '', artists: (t.artists || []).map(a => a.name), img: t.album?.images?.at(-1)?.url || '', w: 0 };
      o.w += w * (1 - i / 60); tracks.set(k, o);
      (t.artists || []).slice(0, 2).forEach((a, j) => { const ao = artists.get(nameKey(a.name)) || { name: a.name, w: 0 }; ao.w += w * (j ? .4 : 1) * (1 - i / 60); artists.set(nameKey(a.name), ao); });
    });
    addT(ts, 1.3); addT(tm, 1);
    const addA = (list, w) => (list?.items || []).forEach((a, i) => { const ao = artists.get(nameKey(a.name)) || { name: a.name, w: 0 }; ao.w += w * 2 * (1 - i / 40); ao.img = a.images?.at(-1)?.url || ao.img; artists.set(nameKey(a.name), ao); });
    addA(as, 1.3); addA(am, 1);
    const out = { tracks: [...tracks.values()].sort((a, b) => b.w - a.w), artists: [...artists.values()].sort((a, b) => b.w - a.w) };
    if (!out.tracks.length && !out.artists.length) throw new Error('Spotify has no listening history for you yet. Play some music, then try again.');
    cache.set('taste', out);
    return out;
  }

  // ----- audio features (ReccoBeats, cached forever) -----
  async function features(ids) {
    const out = {}, need = [];
    for (const id of ids) { const c = cache.get('f.' + id); if (c !== undefined) out[id] = c; else need.push(id); }
    for (const part of chunk([...new Set(need)], 40)) {
      try {
        const r = await recco('/v1/audio-features?ids=' + part.join(','));
        const got = {};
        for (const f of r?.content || []) { const id = (f.href || '').split('/').pop(); if (id) got[id] = { energy: f.energy, danceability: f.danceability, speechiness: f.speechiness, valence: f.valence, acousticness: f.acousticness, instrumentalness: f.instrumentalness, tempo: f.tempo }; }
        for (const id of part) { out[id] = got[id] || null; cache.set('f.' + id, out[id]); }
      } catch (e) { log('features failed', e); for (const id of part) out[id] = null; }
    }
    return out;
  }

  // ----- Deezer -----
  async function dzArtist(name) {
    const k = 'dza.' + nameKey(name); const c = cache.get(k, 30 * DAY); if (c !== undefined) return c;
    let a = null;
    try {
      const r = await deezer('search/artist?q=' + encodeURIComponent(name) + '&limit=5');
      const list = r?.data || [];
      a = list.find(x => nameKey(x.name) === nameKey(name)) || null;
      a = a && { id: a.id, name: a.name, fans: a.nb_fan };
    } catch (e) { log('dz artist failed', e); return null; }
    cache.set(k, a); return a;
  }
  async function dzRelated(id) {
    const k = 'dzr.' + id; const c = cache.get(k, 14 * DAY); if (c !== undefined) return c;
    try { const r = await deezer(`artist/${id}/related?limit=20`); const v = (r?.data || []).map(x => ({ id: x.id, name: x.name, fans: x.nb_fan })); cache.set(k, v); return v; }
    catch (e) { log('dz related failed', e); return []; }
  }
  async function dzRadio(id) {
    const k = 'dzq2.' + id; const c = cache.get(k, 3 * DAY); if (c !== undefined) return c;
    try { const r = await deezer(`artist/${id}/radio?limit=40`); const v = (r?.data || []).map(dzTrack); cache.set(k, v); return v; }
    catch (e) { log('dz radio failed', e); return []; }
  }
  async function dzTop(id) {
    const k = 'dzt2.' + id; const c = cache.get(k, 7 * DAY); if (c !== undefined) return c;
    try { const r = await deezer(`artist/${id}/top?limit=8`); const v = (r?.data || []).map(dzTrack); cache.set(k, v); return v; }
    catch (e) { log('dz top failed', e); return []; }
  }
  const dzTrack = t => ({ title: t.title_short || t.title, artist: t.artist?.name || '', rank: t.rank || 0, explicit: !!t.explicit_lyrics, dzid: t.id, cover: t.album?.cover_xl || t.album?.cover_big || '' });

  // ----- lanes: group your artists by how Deezer links them -----
  async function lanes(force) {
    const hit = !force && cache.get('lanes', 3 * DAY);
    if (hit) return hit;
    const t = await taste(force);
    const seeds = t.artists.slice(0, 16);
    const info = await Promise.all(seeds.map(async a => {
      const dz = await dzArtist(a.name);
      const rel = dz ? await dzRelated(dz.id) : [];
      return { ...a, key: nameKey(a.name), dz, rel: new Set(rel.map(r => nameKey(r.name))) };
    }));
    // union-find over linked artists
    const parent = info.map((_, i) => i), find = i => parent[i] === i ? i : (parent[i] = find(parent[i]));
    for (let i = 0; i < info.length; i++) for (let j = i + 1; j < info.length; j++) {
      const A = info[i], B = info[j];
      const direct = A.rel.has(B.key) || B.rel.has(A.key);
      let shared = 0; for (const x of A.rel) if (B.rel.has(x)) shared++;
      if (direct || shared >= 2) parent[find(i)] = find(j);
    }
    // feature centroid per artist, from your top tracks
    const f = await features(t.tracks.map(x => x.id));
    const artistVec = {};
    for (const tr of t.tracks) { const v = f[tr.id]; if (!v) continue; for (const a of tr.artists.slice(0, 2)) (artistVec[nameKey(a)] ||= []).push(vec(v)); }
    const groups = {};
    info.forEach((a, i) => (groups[find(i)] ||= []).push(a));
    let L = Object.values(groups).map(g => ({ artists: g, vec: mean(g.flatMap(a => artistVec[a.key] || [])) }));
    // artists Deezer couldn't link (tiny or unknown): join the lane whose sound is closest
    const linked = L.filter(l => l.artists.length > 1 || l.artists[0].rel.size);
    const loners = L.filter(l => !linked.includes(l));
    for (const l of loners) {
      const a = l.artists[0], v = l.vec;
      let best = null, bd = Infinity;
      if (v) for (const m of linked) if (m.vec) { const d = dist(v, m.vec); if (d < bd) { bd = d; best = m; } }
      if (best && bd < .45) best.artists.push(a); else linked.push(l);
    }
    L = linked.map(l => {
      const w = l.artists.reduce((s, a) => s + a.w, 0);
      const arts = l.artists.sort((a, b) => b.w - a.w);
      return { id: arts.map(a => a.key).slice(0, 2).join('+'), name: arts.slice(0, 2).map(a => a.name).join(' & '), artists: arts.map(a => ({ name: a.name, key: a.key, dz: a.dz, w: a.w, img: a.img })), w,
        vec: mean(arts.flatMap(a => artistVec[a.key] || [])) };
    }).sort((a, b) => b.w - a.w);
    // keep lanes that matter; fold crumbs into an "other" pool
    const total = L.reduce((s, l) => s + l.w, 0) || 1;
    const big = L.filter((l, i) => i < 4 && l.w / total > .08);
    const out = { lanes: big.length ? big : L.slice(0, 1), all: L };
    cache.set('lanes', out);
    return out;
  }

  // ----- Spotify matching -----
  async function matchOnSpotify(c) {
    const k = 'sm.' + nameKey(c.artist) + '.' + nameKey(c.title); const hit = cache.get(k, 60 * DAY); if (hit !== undefined) return hit;
    let m = null;
    try {
      const q = `track:${norm(c.title)} artist:${c.artist}`;
      const r = await spotify('/search?' + new URLSearchParams({ q, type: 'track', limit: 5 }));
      const items = r?.tracks?.items || [];
      const want = nameKey(c.artist), wt = norm(c.title);
      const ok = items.find(t => t.artists.some(a => nameKey(a.name) === want) && norm(t.name).startsWith(wt.slice(0, 12)))
        || items.find(t => t.artists.some(a => nameKey(a.name) === want));
      if (ok) m = { id: ok.id, uri: ok.uri, name: ok.name, artist: ok.artists[0].name, artists: ok.artists.map(a => a.name), img: ok.album?.images?.at(-1)?.url || '', big: ok.album?.images?.[0]?.url || '', ms: ok.duration_ms, explicit: ok.explicit };
    } catch (e) { log('match failed', e); return null; } // don't cache failures
    cache.set(k, m); return m;
  }

  // ----- swipe: fresh 30s previews from Deezer (preview links expire, so fetch them when needed) -----
  async function preview(dzid) {
    if (!dzid) return null;
    try { const t = await deezer('track/' + dzid); return t?.preview || null; } catch (e) { return null; }
  }
  function markSeen(id) { const s = S(); (s.seen ||= {})[id] = now(); for (const [k, v] of Object.entries(s.seen)) if (now() - v > 120 * DAY) delete s.seen[k]; save(s); }

  // ----- weekly stats -----
  function stats() {
    const s = S(), wk = now() - 7 * DAY;
    const plays = s.plays.filter(p => p.at > wk);
    const found = new Set(); Object.values(s.sessions || {}).forEach(x => [...(x.tracks || []), ...(x.more || [])].forEach(t => t.isNew && found.add(t.id)));
    const newPlays = plays.filter(p => found.has(p.id));
    const by = (list, f) => { const c = {}; list.forEach(x => { const k = f(x); if (k) c[k] = (c[k] || 0) + 1; }); return Object.entries(c).sort((a, b) => b[1] - a[1]); };
    const log = (s.log || []).filter(e => e.at > wk);
    return {
      plays: plays.length, songs: new Set(plays.map(p => p.id)).size, newPlays: newPlays.length,
      saved: log.filter(e => e.k === 'love').length, passed: log.filter(e => e.k === 'pass' || e.k === 'less' || e.k === 'never').length,
      topArtists: by(plays, p => p.a).slice(0, 3), topNew: by(newPlays, p => p.a).slice(0, 3),
      topSong: by(plays, p => p.n && p.n + ' · ' + p.a)[0] || null, resting: Object.keys(s.rest).length
    };
  }

  // ----- new drops: fresh releases from your artists and the ones next to them -----
  async function drops(force) {
    const hit = !force && cache.get('drops', 12 * 36e5); if (hit) return hit;
    const t = await taste();
    const mine = t.artists.slice(0, 25);
    const blockedA = S().never.artists;
    const people = new Map();
    const dzMine = await Promise.all(mine.map(a => dzArtist(a.name)));
    dzMine.forEach((dz, i) => dz && people.set(dz.id, { dz, yours: true, name: mine[i].name }));
    for (const dz of dzMine.filter(Boolean).slice(0, 8)) for (const r of (await dzRelated(dz.id)).slice(0, 4)) if (!people.has(r.id)) people.set(r.id, { dz: r, yours: false, name: r.name, via: dz.name });
    const since = now() - 45 * DAY, out = [], seen = new Set();
    await Promise.all([...people.values()].map(async p => {
      if (blockedA[nameKey(p.name)]) return;
      let r; try { r = await deezer(`artist/${p.dz.id}/albums?limit=12`); } catch (e) { return; }
      for (const a of r?.data || []) {
        const at = Date.parse(a.release_date); const k = nameKey(p.name) + '|' + norm(a.title).split(' ').slice(0, 3).join(' ');
        if (!(at >= since) || at > now() + DAY || seen.has(k) || isBolly(a.title, [p.name])) continue;
        seen.add(k);
        out.push({ title: a.title, artist: p.dz.name || p.name, at, type: a.record_type, img: a.cover_medium || '', yours: p.yours, via: p.via || '' });
      }
    }));
    out.sort((a, b) => b.at - a.at);
    const v = out.slice(0, 30); cache.set('drops', v); return v;
  }
  async function findAlbum(d) { // a drop -> Spotify album uri
    const k = 'sa.' + nameKey(d.artist) + '.' + nameKey(d.title); const hit = cache.get(k, 30 * DAY); if (hit !== undefined) return hit;
    const r = await spotify('/search?' + new URLSearchParams({ q: `album:${norm(d.title)} artist:${d.artist}`, type: 'album', limit: 5 }));
    const want = nameKey(d.artist);
    const a = (r?.albums?.items || []).find(x => x.artists?.some(y => nameKey(y.name) === want));
    const v = a ? { uri: a.uri, url: a.external_urls?.spotify || '' } : null; cache.set(k, v); return v;
  }

  // ----- build a session -----
  async function build({ mode, laneId, size = 25, onStep = () => {}, rnd = Math.random, song, energy, gems, near: nearArtist }) {
    if (gems == null) gems = store.get('gems') ?? .5;
    // "more like this song": seeds are the song's artists plus their circle; targets come from the song itself
    // vibe dial: start from YOUR artists whose songs sit at that energy, add a few scene picks only at the extremes
    if (mode === 'dial' && energy != null && (!laneId || laneId === 'dial')) {
      onStep('Reading your listening history'); await syncHistory();
      const t = await taste(); const f = await features(t.tracks.map(x => x.id));
      const en = {};
      for (const tr of t.tracks) { const v = f[tr.id]; if (v?.energy == null) continue; for (const a of tr.artists.slice(0, 2)) (en[nameKey(a)] ||= []).push(v.energy); }
      onStep('Finding your lanes');
      const { lanes: LS0, all } = await lanes();
      // stay in the lane of what's playing now (rap stays rap, tech house stays dance); else your main lane
      const nk = nearArtist ? nameKey(nearArtist) : '';
      const lane = (nk && all.find(l => l.artists.some(a => a.key === nk))) || LS0[0] || all[0];
      const danceKeys = new Set(['techhouse', 'house', 'techno', 'melodic'].flatMap(k => STYLES[k].seeds.map(nameKey)));
      const isDance = lane.artists.filter(a => danceKeys.has(a.key)).length * 2 >= lane.artists.length && lane.artists.some(a => danceKeys.has(a.key));
      const avg = vs => vs.reduce((x, y) => x + y, 0) / vs.length;
      const laneE = avg(lane.artists.flatMap(a => en[a.key] || [])) || .65;
      const mine = lane.artists.filter(a => a.dz).map(a => ({ ...a, e: en[a.key] ? avg(en[a.key]) : laneE }))
        .sort((x, y) => Math.abs(x.e - energy) - Math.abs(y.e - energy));
      const near = mine.filter(a => Math.abs(a.e - energy) < .2).slice(0, 5).map(a => ({ ...a, w: 1 }));
      const sceneKey = isDance
        ? (energy < .5 ? ['melodic'] : energy < .62 ? ['house', 'melodic'] : energy > .88 ? ['techno'] : energy > .75 ? ['techhouse'] : [])
        : (energy < .5 ? ['chillrap', 'chillvibes'] : energy < .62 ? ['chillrap'] : energy > .88 ? ['rage'] : energy > .75 ? ['rap'] : []);
      let scene = [];
      if (near.length < 4 && sceneKey.length) {
        const names = shuffle(sceneKey.flatMap(k => STYLES[k].seeds), rnd).filter(n => !near.some(a => a.key === nameKey(n))).slice(0, 5 - Math.min(near.length, 3));
        scene = (await Promise.all(names.map(async n => { const dz = await dzArtist(n); return dz && { name: dz.name, key: nameKey(n), dz, w: 0 }; }))).filter(Boolean);
      }
      const arts = [...near, ...scene];
      if (arts.length < 3) arts.push(...mine.filter(a => !arts.some(x => x.key === a.key)).slice(0, 4 - arts.length).map(a => ({ ...a, w: 1 })));
      const M2 = { ...MODES.dial, newShare: .55, energy: [Math.max(0, energy - .16), Math.min(1, energy + .12), energy] };
      return buildCore({ mode: 'dial', laneId: 'dial', size, onStep, rnd, gems, energy, M: M2,
        pick: { id: 'dial', near: nearArtist, name: 'Vibe dial · ' + (isDance ? 'dance' : 'rap'), artists: arts, vec: null, style: true, seedMine: 5 } });
    }
    if (song || String(laneId || '').startsWith('song:')) {
      song ||= S().songSeeds?.[laneId.slice(5)];
      if (!song) throw new Error('Play the song again, then tap More like this.');
      const st0 = S(); (st0.songSeeds ||= {})[song.id] = song; save(st0);
      const f = (await features([song.id]))[song.id];
      const dzs = (await Promise.all(song.artists.slice(0, 2).map(n => dzArtist(n)))).filter(Boolean);
      if (!dzs.length) throw new Error('Couldn\'t find ' + song.artists[0] + ' on Deezer, so no matches yet.');
      const rel = (await dzRelated(dzs[0].id)).slice(0, 5);
      const arts = [...dzs.map(d => ({ name: d.name, key: nameKey(d.name), dz: d, w: 1 })), ...rel.map(r => ({ name: r.name, key: nameKey(r.name), dz: r, w: 0 }))];
      if (rel.length < 2) { // tiny artist Deezer can't link: borrow the lane they sit in on your side
        const { all } = await lanes();
        const home = all.find(l => l.artists.some(a => dzs.some(d => a.key === nameKey(d.name))));
        for (const a of home?.artists || []) if (a.dz && !arts.some(x => x.key === a.key)) arts.push({ ...a, w: 0 });
      }
      const M2 = { ...MODES.like, ...(f ? { energy: [Math.max(0, f.energy - .2), Math.min(1, f.energy + .2), f.energy], tempo: f.tempo ? [f.tempo - 12, f.tempo + 12] : MODES.like.tempo } : {}) };
      return buildCore({ mode: 'like', laneId: 'song:' + song.id, size, onStep, rnd, gems, M: M2, pick: { id: 'song:' + song.id, name: song.name, artists: arts, vec: f ? vec(f) : null, style: true, song: true } });
    }
    return buildCore({ mode, laneId, size, onStep, rnd, energy, gems });
  }
  async function buildCore({ mode, laneId, size, onStep, rnd, M: forcedM, pick: forcedPick, energy, gems = .5 }) {
    const style = String(laneId || '').startsWith('style:') ? STYLES[laneId.slice(6)] : null;
    let M = forcedM ? forcedM : style ? { ...MODES[mode], tempo: style.tempo, energy: style.energy, ...(style.speech ? { speech: style.speech } : style.dance ? { speech: [0, .3, .06] } : {}) } : MODES[mode];
    if (!M) throw new Error('Unknown mode');
    if (energy != null && !forcedM) M = { ...M, energy: [Math.max(0, energy - .25), Math.min(1, energy + .2), energy] };
    onStep('Reading your listening history');
    const s = await syncHistory();
    const t = await taste();
    onStep('Finding your lanes');
    const { lanes: LS, all } = await lanes();
    let pick = forcedPick || (laneId === 'mix' || !laneId ? null : (all.find(l => l.id === laneId) || LS[0]));
    if (style && !forcedPick) {
      onStep('Finding fresh songs in your lane');
      const yours = all.flatMap(l => l.artists);
      const seedKeys = new Set(style.seeds.map(nameKey));
      // your own artists who belong to this style come first, so it still sounds like you
      const mine = yours.filter(a => a.dz && seedKeys.has(a.key));
      const rest = (await Promise.all(style.seeds.filter(n => !mine.some(a => a.key === nameKey(n))).map(async n => {
        const dz = await dzArtist(n); return dz && { name: dz.name, key: nameKey(n), dz, w: 0 };
      }))).filter(Boolean);
      pick = { id: laneId, name: style.name, artists: [...mine, ...rest], vec: null, style: true };
    }
    const laneArtists = pick ? pick.artists : LS.flatMap(l => l.artists.slice(0, 5));
    const laneKeys = new Set(laneArtists.map(a => a.key));
    const target = pick?.song ? pick.vec : pick?.style ? null : pick?.vec || mean(LS.map(l => l.vec).filter(Boolean));

    // what you already know
    const known = new Set([...t.tracks.map(x => x.id), ...s.plays.map(p => p.id)]);
    const knownNames = new Set(t.tracks.map(x => nameKey(x.artist) + '|' + norm(x.name)));
    const blockedA = s.never.artists, blockedT = s.never.tracks;

    // candidates: radio of your lane artists + top songs of their related artists
    onStep('Finding fresh songs in your lane');
    // seeds: in Mix, take turns across lanes so every side of your taste gets airtime
    let seeds;
    if (pick?.style) { const m = laneArtists.filter(a => a.w > 0), o = shuffle(laneArtists.filter(a => !(a.w > 0)), rnd); seeds = [...m.slice(0, pick.seedMine || 3), ...o].slice(0, 7); }
    else if (pick) seeds = laneArtists.filter(a => a.dz).slice(0, 6);
    else {
      const per = LS.map(l => l.artists.filter(a => a.dz)); seeds = [];
      for (let r = 0; seeds.length < 8 && per.some(p => p[r]); r++) for (const p of per) if (p[r] && seeds.length < 8) seeds.push(p[r]);
    }
    const cand = new Map();
    const add = (tr, src, w, seed) => {
      const k = nameKey(tr.artist) + '|' + norm(tr.title);
      if (!tr.title || knownNames.has(k) || blockedA[nameKey(tr.artist)] || isBolly(tr.title, [tr.artist])) return;
      const o = cand.get(k); if (o) { o.w = Math.max(o.w, w) + .1; return; }
      cand.set(k, { ...tr, src, w, seed });
    };
    await Promise.all(seeds.map(async (a, i) => {
      const rad = await dzRadio(a.dz.id);
      rad.forEach((tr, j) => add(tr, a.name + ' radio', (1 - i * .04) * (1 - j / 80), i));
      const rel = (await dzRelated(a.dz.id)).slice(0, 5);
      await Promise.all(rel.map(async (r, k) => {
        const top = await dzTop(r.id);
        top.slice(0, 4).forEach((tr, j) => add(tr, 'like ' + a.name, (.75 - i * .03 - k * .04) * (1 - j / 20), i));
      }));
    }));
    // drop your lane artists' own songs that you already know; keep their unknown ones (deep cuts)
    // take turns between seeds so one big artist's radio can't crowd out the rest; max 3 per artist
    const bySeed = seeds.map((_, i) => [...cand.values()].filter(c => c.seed === i).sort((a, b) => b.w - a.w));
    const per = {}, list = [];
    for (let r = 0; list.length < 70 && bySeed.some(b => b[r]); r++) for (const b of bySeed) {
      const c = b[r]; if (!c || list.length >= 70) continue;
      if ((per[nameKey(c.artist)] = (per[nameKey(c.artist)] || 0) + 1) <= 3) list.push(c);
    }

    onStep('Matching songs on Spotify');
    const matched = [];
    for (const part of chunk(list, 6)) {
      const r = await Promise.all(part.map(async c => ({ c, m: await matchOnSpotify(c) })));
      for (const { c, m } of r) if (m && !known.has(m.id) && !s.seen?.[m.id] && !blockedT[m.id] && !s.rest[m.id] && !isBolly(m.name, m.artists) && !m.artists.some(a => blockedA[nameKey(a)])) matched.push({ ...m, src: c.src, w: c.w, rank: c.rank, dzid: c.dzid, cover: c.cover });
      if (matched.length >= 55) break;
    }

    // songs already in your Liked Songs aren't new to you
    try {
      for (const part of chunk(matched, 40)) {
        const r = await spotify('/me/library/contains?' + new URLSearchParams({ uris: part.map(x => x.uri).join(',') }));
        const arr = Array.isArray(r) ? r : [];
        part.forEach((x, i) => { if (arr[i]) x.saved = true; });
      }
    } catch (e) { log('contains failed', e); }
    for (let i = matched.length - 1; i >= 0; i--) if (matched[i].saved) matched.splice(i, 1);

    onStep('Checking tempo and energy');
    const favs = t.tracks.filter(x => !s.rest[x.id] && !blockedT[x.id] && !isBolly(x.name, x.artists) && !blockedA[nameKey(x.artist)] && (!pick || x.artists.some(a => laneKeys.has(nameKey(a)))));
    const f = await features([...matched.map(x => x.id), ...favs.map(x => x.id)]);

    const maxRank = Math.max(1, ...matched.map(x => x.rank || 0));
    const score = (x, isNew) => {
      const v = f[x.id];
      const modeFit = v ? (fit(v.energy, M.energy) * .45 + fit(v.danceability, M.dance) * .2 + fit(v.speechiness, M.speech) * .15 + tempoFit(v.tempo, M.tempo) * .2) : (mode === 'dial' ? .42 : .55);
      const laneFit = v && target ? clamp(1 - dist(vec(v), target) / 1.2) : .55;
      const bias = s.artistBias[nameKey(x.artist)] || 0;
      const pop = mode === 'aux' ? (x.rank || 0) / maxRank * .15 : 0;
      // hidden gems (beta): 0 leans to well-known songs, 1 to underground ones
      const gem = isNew && x.rank ? (1 - 2 * gems) * ((x.rank || 0) / maxRank - .5) * .35 : 0;
      return modeFit * .45 + laneFit * .3 + (isNew ? x.w * .25 : .25) + bias * .2 + pop + gem;
    };
    const fresh = matched.map(x => ({ ...x, isNew: true, f: f[x.id], score: score(x, true) })).sort((a, b) => b.score - a.score);
    const loved = favs.map(x => ({ ...x, src: 'your favourite', isNew: false, f: f[x.id], score: score(x, false) })).filter(x => x.score > .5).sort((a, b) => b.score - a.score);

    // compose: mostly new, some favourites, max 2 per artist
    const nNew = Math.round(size * M.newShare);
    const cnt = {}, okA = x => (cnt[nameKey(x.artist)] = (cnt[nameKey(x.artist)] || 0) + 1) <= 2;
    let out = [...fresh.filter(okA).slice(0, nNew)];
    out = out.concat(shuffle(loved.slice(0, 20), rnd).filter(okA).slice(0, size - out.length));
    if (out.length < size) out = out.concat(fresh.filter(x => !out.includes(x)).filter(okA).slice(0, size - out.length));

    // order for the mode
    const en = x => x.f?.energy ?? .6;
    if (M.order === 'rise') { // warm up, build, peak late
      out.sort((a, b) => en(a) - en(b));
      const warm = out.splice(0, Math.min(3, out.length)); out = warm.concat(shuffle(out.slice(0, Math.ceil(out.length / 2)), rnd).sort((a, b) => en(a) - en(b)), shuffle(out.slice(Math.ceil(out.length / 2)), rnd));
    } else if (M.order === 'build') {
      out.sort((a, b) => en(a) + (a.rank || 0) / maxRank * .2 - en(b) - (b.rank || 0) / maxRank * .2);
    } else {
      out = shuffle(out, rnd); // steady: spread new and old evenly
      for (let i = 1; i < out.length; i++) if (!out[i].isNew && !out[i - 1].isNew) { const j = out.findIndex((x, k) => k > i && x.isNew); if (j > 0) [out[i], out[j]] = [out[j], out[i]]; }
    }
    // never the same artist back to back
    for (let i = 1; i < out.length; i++) if (nameKey(out[i].artist) === nameKey(out[i - 1].artist)) {
      const j = out.findIndex((x, k) => k > i && nameKey(x.artist) !== nameKey(out[i].artist)); if (j > 0) [out[i], out[j]] = [out[j], out[i]];
    }
    // endless: everything else that scored well lines up behind the session (max 3 per artist overall)
    const used = new Set(out.map(x => x.id)), cnt2 = {};
    out.forEach(x => cnt2[nameKey(x.artist)] = (cnt2[nameKey(x.artist)] || 0) + 1);
    let more = fresh.filter(x => !used.has(x.id) && x.score > .45 && (cnt2[nameKey(x.artist)] = (cnt2[nameKey(x.artist)] || 0) + 1) <= 3);
    for (let i = 1; i < more.length; i++) if (nameKey(more[i].artist) === nameKey(more[i - 1].artist)) {
      const j = more.findIndex((x, k) => k > i && nameKey(x.artist) !== nameKey(more[i].artist)); if (j > 0) [more[i], more[j]] = [more[j], more[i]];
    }
    const slim = x => ({ id: x.id, uri: x.uri, name: x.name, artist: x.artist, img: x.img, big: x.big || x.cover || x.img, dzid: x.dzid, src: x.src, isNew: x.isNew,
      bpm: x.f?.tempo ? Math.round(x.f.tempo) : null, energy: x.f?.energy != null ? Math.round(x.f.energy * 100) : null });
    const session = { mode, energy, near: forcedPick?.near, laneId: laneId || 'mix', lane: pick ? pick.name : 'Mix', at: now(), tracks: out.map(slim), more: more.slice(0, 45).map(slim) };
    const st = S(); st.sessions[mode] = session; save(st);
    return session;
  }

  return { MODES, STYLES, build, stats, drops, findAlbum, preview, markSeen, lanes, taste, syncHistory, logPlay, rest, feedback, blockArtist, unblockTrack, state: S, features };
}

root.PulseEngine = { createEngine, MODES, STYLES, _test: { norm, nameKey, fit, tempoFit, isBolly } };
})(typeof window !== 'undefined' ? window : globalThis);
