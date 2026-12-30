import { CONFIG } from './config.js?v=33';
import { CURATED } from './curated.js?v=27';

/**
 * Music library powered by the JioSaavn API (sunoapi).
 * Includes: live viral Insta Reels loader, abortable real-time search,
 * albums support, and URL cache clearing on quality change.
 */
const BASE = CONFIG.apiBase.replace(/\/+$/, '');

async function api(path, params = {}, ms = 15000, signal = null) {
  const qs = new URLSearchParams(params).toString();
  const url = `${BASE}${path}${qs ? `?${qs}` : ''}`;
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
    if (!res.ok) throw new Error(`api ${res.status}`);
    const json = await res.json();
    if (!json || json.success === false) throw new Error((json && (json.message || json.error)) || 'api error');
    return json.data !== undefined ? json.data : json;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

const decodeEl = document.createElement('textarea');
function clean(str) {
  const t = String(str == null ? '' : str);
  if (t.indexOf('&') === -1) return t;
  decodeEl.innerHTML = t;
  return decodeEl.value;
}

function bestImage(img) {
  if (Array.isArray(img)) return (img[img.length - 1] && img[img.length - 1].url) || '';
  return typeof img === 'string' ? img : '';
}

const QUALITY = { high: '320kbps', medium: '160kbps', low: '96kbps' };
const trackUrls = new Map();       // trackId -> { url, quality }

export function clearUrlCache() {
  trackUrls.clear();
}

function pickUrl(list) {
  if (!Array.isArray(list) || !list.length) return '';
  const want = QUALITY[CONFIG.quality] || '320kbps';
  const hit = list.find((d) => d && d.quality === want) || list[list.length - 1];
  return (hit && hit.url) || '';
}

const COMPILATION = /\b(trending|hits|best of|love songs|songs of|mashup|collection|classics|essentials|playlist|jukebox|top \d+|vol\.? ?\d+|special|forever)\b/i;
const isCompilation = (raw) => COMPILATION.test(clean((raw.album && (raw.album.name || raw.album.title)) || (typeof raw.album === 'string' ? raw.album : '')));
const originalsFirst = (list) => [...list].sort((a, b) => (a.compilation ? 1 : 0) - (b.compilation ? 1 : 0));

function mapTrack(raw, extra = {}) {
  if (!raw) return null;
  const trackId = String(raw.id || '').trim();
  if (!trackId) return null;
  const dur = Number(raw.duration);
  const artists = raw.artists && raw.artists.primary
    ? raw.artists.primary.map((a) => a && a.name).filter(Boolean).join(', ')
    : (raw.primaryArtists || '');
  const url = pickUrl(raw.downloadUrl);
  if (url) trackUrls.set(trackId, { url, quality: CONFIG.quality });
  return {
    src: `saavn:${trackId}`,
    trackId,
    title: clean(raw.name || raw.title || 'Untitled'),
    group: clean(artists),
    artwork: bestImage(raw.image),
    compilation: isCompilation(raw),
    duration: Number.isFinite(dur) && dur > 0 ? dur : 0,
    ...extra,
  };
}

function mapArtist(raw) {
  const seokey = String((raw && raw.id) || '').trim();
  if (!seokey) return null;
  return {
    kind: 'artist',
    src: `artist:${seokey}`,
    seokey,
    title: clean(raw.name || 'Artist'),
    group: 'Artist',
    artwork: bestImage(raw.image),
  };
}

function mapPlaylist(raw) {
  const seokey = String((raw && raw.id) || '').trim();
  if (!seokey) return null;
  const bits = [raw.language, raw.songCount ? `${raw.songCount} songs` : ''].filter(Boolean);
  return {
    kind: 'playlist',
    src: `playlist:${seokey}`,
    seokey,
    title: clean(raw.name || 'Playlist'),
    group: bits.length ? bits.join(' \u00b7 ') : 'Playlist',
    artwork: bestImage(raw.image),
  };
}

function mapAlbum(raw) {
  const seokey = String((raw && raw.id) || '').trim();
  if (!seokey) return null;
  const artists = raw.artists && raw.artists.primary
    ? raw.artists.primary.map((a) => a && a.name).filter(Boolean).join(', ')
    : '';
  const bits = [raw.year || '', artists || 'Album'].filter(Boolean);
  return {
    kind: 'album',
    src: `album:${seokey}`,
    seokey,
    title: clean(raw.name || 'Album'),
    group: clean(bits.join(' \u00b7 ')),
    artwork: bestImage(raw.image),
  };
}

function finalize(rawList, mapper = mapTrack) {
  const seen = new Set();
  const tracks = [];
  for (const raw of rawList || []) {
    const t = mapper(raw);
    if (!t || seen.has(t.src)) continue;
    seen.add(t.src);
    tracks.push(t);
  }
  tracks.forEach((t, i) => { t.id = i; });
  return tracks;
}

function listFrom(data) {
  if (Array.isArray(data)) return data;
  if (!data) return [];
  if (Array.isArray(data.results)) return data.results;
  if (Array.isArray(data.songs)) return data.songs;
  if (Array.isArray(data.topSongs)) return data.topSongs;
  return [];
}

function shuffled(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

async function fetchRandom() {
  const picks = shuffled(CONFIG.randomQueries || ['arijit singh']).slice(0, (CONFIG.randomMixes || 2) + 1);
  const parts = await Promise.all(
    picks.map((q) => api('/search/songs', { query: q, limit: CONFIG.searchLimit }).catch(() => null))
  );
  const tracks = shuffled(finalize(parts.flatMap((d) => (d ? listFrom(d) : []))));
  tracks.forEach((t, i) => { t.id = i; });
  return tracks;
}

async function fetchHome(h) {
  let data;
  if (h.type === 'random') return fetchRandom();
  if (h.type === 'playlist') {
    data = await api('/playlists', { id: h.seokey || h.id, limit: 100 });
    return finalize(listFrom(data));
  }
  const query = h.type === 'search' ? (h.query || 'top songs') : (h.type === 'newReleases' ? 'new hindi songs 2026' : 'trending hindi songs 2026');
  data = await api('/search/songs', { query, limit: h.limit || CONFIG.searchLimit });
  return finalize(listFrom(data));
}

export async function loadLibrary() {
  const attempts = [
    CONFIG.home || { type: 'trending', language: 'hi', limit: 40 },
    { type: 'search', query: 'trending hindi songs', limit: 25 },
  ];
  let lastError = null;
  for (const h of attempts) {
    try {
      const tracks = await fetchHome(h);
      if (tracks.length) return { tracks, error: null };
    } catch (err) {
      lastError = err;
    }
  }
  return { tracks: [], error: lastError || new Error('no songs returned') };
}

/**
 * Resolve Instagram Viral / Reels Trending Quick Picks live via JioSaavn API
 */
const viralCache = new Map();
const VIRAL_TTL = 15 * 60 * 1000;

export async function fetchInstaViral(category = 'all') {
  const hit = viralCache.get(category); // memory only, so a refresh gets a new mix
  if (hit && Date.now() - hit.at < VIRAL_TTL) return hit.items;

  const pools = {
    hindi: ['trending hindi songs 2026', 'new hindi songs 2026', 'viral hindi songs', 'latest bollywood hits', 'hindi indie trending'],
    punjabi: ['trending punjabi songs 2026', 'new punjabi songs 2026', 'viral punjabi songs', 'latest punjabi hits'],
    global: ['trending english songs 2026', 'global top hits 2026', 'viral pop songs', 'new english songs 2026'],
  };
  const shuffle = (list) => [...list].sort(() => Math.random() - 0.5);
  // mostly songs from the curated list, plus one live trend search
  const list = CURATED[category] || Object.values(CURATED).flat();
  const seeds = shuffle(list).slice(0, 14);
  const [query] = shuffle(pools[category] || Object.values(pools).flat());
  const found = await Promise.all([
    ...seeds.map((q) => api('/search/songs', { query: q, limit: 5 }, 9000).then(listFrom)
      .then((l) => [l.find((x) => !isCompilation(x)) || l[0]].filter(Boolean)).catch(() => [])),
    api('/search/songs', { query, limit: 8 }, 9000).then(listFrom).catch(() => []),
  ]);

  // skip what was shown on the last few refreshes
  const KEY = 'ms.picks.' + category;
  let shown = [];
  try { shown = JSON.parse(localStorage.getItem(KEY)) || []; } catch {}
  const names = new Set();
  const all = shuffle(finalize(found.flat(), (raw) => mapTrack(raw, { viral: true, viralCat: category })))
    .filter((t) => { const k = t.title.toLowerCase(); if (names.has(k)) return false; names.add(k); return true; });
  const unseen = all.filter((t) => !shown.includes(t.title.toLowerCase()));
  const tracks = [...unseen, ...all.filter((t) => !unseen.includes(t))].slice(0, 12);
  tracks.forEach((t, i) => { t.id = i; });
  try { localStorage.setItem(KEY, JSON.stringify([...tracks.slice(0, 8).map((t) => t.title.toLowerCase()), ...shown].slice(0, 60))); } catch {}
  if (tracks.length) viralCache.set(category, { items: tracks, at: Date.now() });
  return tracks;
}

const KINDS = {
  songs: ['/search/songs', mapTrack],
  artists: ['/search/artists', mapArtist],
  playlists: ['/search/playlists', mapPlaylist],
  albums: ['/search/albums', mapAlbum],
};

const searchCache = new Map();
const SEARCH_TTL = 10 * 60 * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchKind(kind, query, bust, signal) {
  const [path, mapper] = KINDS[kind] || KINDS.songs;
  const params = { query, limit: CONFIG.searchLimit };
  if (bust) params._t = Date.now();
  let items = finalize(listFrom(await api(path, params, 15000, signal)), mapper);
  if (!items.length && (!signal || !signal.aborted)) {
    try {
      const g = await api('/search', { query, ...(bust ? { _t: Date.now() } : {}) }, 12000, signal);
      items = finalize(listFrom(g && g[kind]), mapper);
    } catch (e) {
      if (e && e.name === 'AbortError') throw e;
    }
  }
  return items;
}

/** kind = 'songs' | 'artists' | 'playlists' | 'albums' */
export async function searchAll(kind, query, options) {
  const list = await searchRaw(kind, query, options);
  return kind === 'songs' ? originalsFirst(list) : list;
}

async function searchRaw(kind, query, { fresh = false, signal = null } = {}) {
  const q = String(query || '').trim();
  if (!q) return [];
  const key = `${kind}:${q.toLowerCase()}`;
  const hit = searchCache.get(key);
  if (!fresh && hit && Date.now() - hit.at < SEARCH_TTL) return hit.items;
  let items = await fetchKind(kind, q, fresh, signal);
  if (!items.length && !fresh && (!signal || !signal.aborted)) {
    await sleep(600);
    items = await fetchKind(kind, q, true, signal);
  }
  if (items.length) searchCache.set(key, { items, at: Date.now() });
  if (searchCache.size > 60) searchCache.delete(searchCache.keys().next().value);
  return items;
}

export const searchSongs = (q, opts) => searchAll('songs', q, opts);

const openCache = new Map();

export async function openEntity(item) {
  const hit = openCache.get(item.src);
  if (hit && Date.now() - hit.at < SEARCH_TTL) return hit.items;
  let items = [];
  try {
    if (item.kind === 'artist') {
      const data = await api('/artists', { id: item.seokey });
      items = finalize(listFrom(data));
    } else if (item.kind === 'album') {
      const data = await api('/albums', { id: item.seokey });
      items = finalize(listFrom(data));
    } else {
      items = finalize(listFrom(await api('/playlists', { id: item.seokey, limit: 100 })));
    }
  } catch (err) {
    if (item.kind !== 'artist') throw err;
  }
  if (!items.length && item.kind === 'artist') items = await searchAll('songs', item.title);
  if (items.length) openCache.set(item.src, { items, at: Date.now() });
  return items;
}

export function resolveStream(trackId) {
  const cached = trackUrls.get(trackId);
  if (cached && cached.quality === CONFIG.quality && cached.url) {
    return Promise.resolve({ directUrl: cached.url, hlsUrl: '', segments: [] });
  }
  return (async () => {
    const data = await api(`/songs/${encodeURIComponent(trackId)}`);
    const song = Array.isArray(data) ? data[0] : data;
    const url = song && pickUrl(song.downloadUrl);
    if (!url) throw new Error('no stream url');
    trackUrls.set(trackId, { url, quality: CONFIG.quality });
    return { directUrl: url, hlsUrl: '', segments: [] };
  })();
}

export function warmUp() {
  fetch(`${BASE}/search/songs?query=hindi&limit=1`).catch(() => {});
}
