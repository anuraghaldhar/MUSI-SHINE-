import { CONFIG } from './config.js?v=20';
import { uniqueBy } from './utils.js?v=20';
import { songFingerprint } from './taste.js?v=20';

/**
 * Music library powered by JioSaavn API (sunoapi).
 * Includes:
 *  - Live editorial chart playlists (India Top 50, Insta Viral Hits, Reels, Punjabi, Global, Lo-Fi)
 *  - Dynamic playlist discovery fallback if any chart ID ever changes
 *  - Real-time abortable combined search (/search) & tabbed search
 *  - Song suggestions / radio (/songs/{id}/suggestions)
 *  - Rich artist & album pages (/artists/{id}, /artists/{id}/songs, /albums?id=...)
 *  - Quality-aware stream URL caching (switching quality takes effect immediately!)
 *  - Stale-while-revalidate localStorage cache for fast repeat loads & offline resilience
 */
const BASE = CONFIG.apiBase.replace(/\/+$/, '');
const CACHE_PREFIX = 'ms.apicache.v2.';
const CHART_TTL = 15 * 60 * 1000;
const CHART_STALE_TTL = 24 * 60 * 60 * 1000;
const SEARCH_TTL = 10 * 60 * 1000;

async function api(path, params = {}, { timeoutMs = 15000, signal = null } = {}) {
  const qs = new URLSearchParams(params).toString();
  const url = `${BASE}${path}${qs ? `?${qs}` : ''}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error('timeout')), timeoutMs);
  const onAbort = () => ctrl.abort(signal.reason || new DOMException('Aborted', 'AbortError'));
  if (signal) {
    if (signal.aborted) { clearTimeout(timer); throw signal.reason || new DOMException('Aborted', 'AbortError'); }
    signal.addEventListener('abort', onAbort, { once: true });
  }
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

const decodeEl = typeof document !== 'undefined' ? document.createElement('textarea') : null;
function clean(str) {
  const t = String(str == null ? '' : str);
  if (!decodeEl || t.indexOf('&') === -1) return t;
  decodeEl.innerHTML = t;
  return decodeEl.value;
}

/** Upgrade artwork to crisp 500x500 (or best available) */
function bestImage(img, want = '500x500') {
  if (Array.isArray(img) && img.length) {
    const exact = img.find((x) => x && x.quality === want);
    const chosen = exact || img[img.length - 1];
    return (chosen && chosen.url) || '';
  }
  if (typeof img === 'string') return img;
  return '';
}

const QUALITY = { high: '320kbps', medium: '160kbps', low: '96kbps' };
// Store the FULL downloadUrl list per trackId so changing quality in Settings works immediately!
const trackFormats = new Map();

function pickUrl(list, qKey = CONFIG.quality) {
  if (!Array.isArray(list) || !list.length) return '';
  const want = QUALITY[qKey] || '320kbps';
  const hit = list.find((d) => d && d.quality === want);
  if (hit && hit.url) return hit.url;
  if (qKey === 'low') return (list[0] && list[0].url) || '';
  if (qKey === 'medium') return (list[Math.min(1, list.length - 1)] && list[Math.min(1, list.length - 1)].url) || '';
  return (list[list.length - 1] && list[list.length - 1].url) || '';
}

/** Normalize any song object (from /search/songs, /playlists, /artists, /albums, /suggestions, OR /search combined) */
export function mapTrack(raw, extra = {}) {
  if (!raw) return null;
  const trackId = String(raw.id || '').trim();
  if (!trackId) return null;
  const dur = Number(raw.duration);

  let artistItems = [];
  if (raw.artists && Array.isArray(raw.artists.primary) && raw.artists.primary.length) {
    artistItems = raw.artists.primary
      .filter((a) => a && a.name)
      .map((a) => ({ id: String(a.id || '').trim(), name: clean(a.name) }));
  } else if (typeof raw.primaryArtists === 'string' && raw.primaryArtists.trim()) {
    artistItems = raw.primaryArtists.split(',').map((n) => ({ id: '', name: clean(n.trim()) })).filter((a) => a.name);
  } else if (typeof raw.singers === 'string' && raw.singers.trim()) {
    artistItems = raw.singers.split(',').map((n) => ({ id: '', name: clean(n.trim()) })).filter((a) => a.name);
  }

  const group = artistItems.length
    ? artistItems.map((a) => a.name).join(', ')
    : clean(raw.description || CONFIG.defaultSubtitle || '');

  if (Array.isArray(raw.downloadUrl) && raw.downloadUrl.length) {
    trackFormats.set(trackId, raw.downloadUrl);
    if (trackFormats.size > 2000) trackFormats.delete(trackFormats.keys().next().value);
  }

  const albumName = typeof raw.album === 'object' && raw.album ? clean(raw.album.name || '') : clean(raw.album || '');
  const albumId = typeof raw.album === 'object' && raw.album ? String(raw.album.id || '').trim() : '';

  return {
    src: `saavn:${trackId}`,
    trackId,
    title: clean(raw.name || raw.title || 'Untitled'),
    group,
    artistIds: artistItems.map((a) => a.id).filter(Boolean),
    artistItems,
    album: albumName,
    albumId,
    language: String(raw.language || '').toLowerCase(),
    year: Number(raw.year) || 0,
    playCount: Number(raw.playCount) || 0,
    hasLyrics: !!raw.hasLyrics,
    permaUrl: String(raw.url || ''),
    artwork: bestImage(raw.image, '500x500'),
    artworkSmall: bestImage(raw.image, '150x150'),
    duration: Number.isFinite(dur) && dur > 0 ? dur : 0,
    ...extra,
  };
}

function mapArtist(raw) {
  const seokey = String((raw && raw.id) || '').trim();
  if (!seokey) return null;
  const sub = raw.description || 'Artist';
  return {
    kind: 'artist',
    src: `artist:${seokey}`,
    seokey,
    title: clean(raw.name || raw.title || 'Artist'),
    group: clean(sub),
    artwork: bestImage(raw.image, '500x500'),
  };
}

function mapAlbum(raw) {
  const seokey = String((raw && raw.id) || '').trim();
  if (!seokey) return null;
  const artists = raw.artists && Array.isArray(raw.artists.primary)
    ? raw.artists.primary.map((a) => a && a.name).filter(Boolean).join(', ')
    : (raw.artist || '');
  const bits = [raw.year ? String(raw.year) : '', artists ? clean(artists) : (raw.description ? clean(raw.description) : 'Album')].filter(Boolean);
  return {
    kind: 'album',
    src: `album:${seokey}`,
    seokey,
    title: clean(raw.name || raw.title || 'Album'),
    group: bits.join(' · ') || 'Album',
    year: Number(raw.year) || 0,
    language: String(raw.language || '').toLowerCase(),
    artwork: bestImage(raw.image, '500x500'),
  };
}

function mapPlaylist(raw) {
  const seokey = String((raw && raw.id) || '').trim();
  if (!seokey) return null;
  const bits = [
    raw.language ? String(raw.language).charAt(0).toUpperCase() + String(raw.language).slice(1) : '',
    raw.songCount ? `${raw.songCount} songs` : '',
  ].filter(Boolean);
  return {
    kind: 'playlist',
    src: `playlist:${seokey}`,
    seokey,
    title: clean(raw.name || raw.title || 'Playlist'),
    group: bits.length ? bits.join(' · ') : clean(raw.description || 'Playlist'),
    artwork: bestImage(raw.image, '500x500'),
  };
}

function finalize(rawList, mapper = mapTrack, extra = {}) {
  const out = [];
  const seen = new Set();
  for (const raw of rawList || []) {
    const t = mapper === mapTrack ? mapTrack(raw, extra) : mapper(raw);
    if (!t || seen.has(t.src)) continue;
    seen.add(t.src);
    out.push(t);
  }
  out.forEach((t, i) => { t.id = i; });
  return out;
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

/* ---------- persistent SWR cache (speeds up repeat visits + offline resilience) ---------- */
const memCache = new Map();

function readStore(key, maxAge) {
  const hit = memCache.get(key);
  if (hit && Date.now() - hit.at < maxAge) return hit.val;
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = JSON.parse(localStorage.getItem(CACHE_PREFIX + key) || 'null');
    if (raw && Date.now() - raw.at < maxAge) {
      memCache.set(key, raw);
      return raw.val;
    }
  } catch { /* ignore */ }
  return null;
}

function writeStore(key, val) {
  const entry = { at: Date.now(), val };
  memCache.set(key, entry);
  if (memCache.size > 80) memCache.delete(memCache.keys().next().value);
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(CACHE_PREFIX + key, JSON.stringify(entry));
  } catch {
    // if localStorage is tight, clear old api cache keys once
    try {
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (k && k.startsWith(CACHE_PREFIX)) localStorage.removeItem(k);
      }
      localStorage.setItem(CACHE_PREFIX + key, JSON.stringify(entry));
    } catch { /* ignore */ }
  }
}

/* ---------- live editorial playlists & charts ---------- */
async function discoverPlaylistId(query) {
  const data = await api('/search/playlists', { query, limit: 3 }, { timeoutMs: 10000 });
  const list = listFrom(data);
  return list[0] && list[0].id ? String(list[0].id) : '';
}

export async function getPlaylistDetails(id, { limit = 50, fresh = false, fallbackQuery = '', tag = '' } = {}) {
  const ckey = `pl:${id}:${limit}`;
  if (!fresh) {
    const cached = readStore(ckey, CHART_TTL);
    if (cached && Array.isArray(cached.tracks) && cached.tracks.length) return cached;
  }
  try {
    let data = await api('/playlists', { id, limit }, { timeoutMs: 15000 });
    let tracks = finalize(listFrom(data), mapTrack, tag ? { viralTag: tag } : {});
    if (!tracks.length && fallbackQuery) {
      const altId = await discoverPlaylistId(fallbackQuery);
      if (altId && altId !== String(id)) {
        data = await api('/playlists', { id: altId, limit }, { timeoutMs: 15000 });
        tracks = finalize(listFrom(data), mapTrack, tag ? { viralTag: tag } : {});
      }
    }
    const meta = {
      id: String((data && data.id) || id),
      name: clean((data && data.name) || 'Playlist'),
      description: clean((data && data.description) || ''),
      artwork: bestImage(data && data.image, '500x500'),
      language: String((data && data.language) || ''),
      tracks,
      fetchedAt: Date.now(),
    };
    if (tracks.length) writeStore(ckey, meta);
    return meta;
  } catch (err) {
    const stale = readStore(ckey, CHART_STALE_TTL);
    if (stale && Array.isArray(stale.tracks) && stale.tracks.length) return stale;
    throw err;
  }
}

export async function getChart(chartKey, { limit = 50, fresh = false } = {}) {
  const spec = CONFIG.charts[chartKey];
  if (!spec) throw new Error(`Unknown chart: ${chartKey}`);
  const meta = await getPlaylistDetails(spec.id, {
    limit,
    fresh,
    fallbackQuery: spec.query,
    tag: spec.tag || '',
  });
  return { ...spec, ...meta, key: chartKey, title: meta.name || spec.title };
}

/** Instagram Trending Viral & Reels Quick Picks with filter tabs */
export async function getInstaViralTracks(filter = 'all', { fresh = false } = {}) {
  const mapFilter = {
    all: ['instaViral', 'hindiViral', 'desiDance'],
    hindi: ['instaViral', 'hindiViral'],
    dance: ['desiDance', 'dance2026'],
    punjabi: ['punjabiViral', 'trendingPunjabi'],
    global: ['viralNation', 'intlTop50'],
  };
  const keys = mapFilter[filter] || mapFilter.all;
  const settled = await Promise.all(
    keys.map((k) => getChart(k, { limit: 25, fresh }).catch(() => null))
  );
  const combined = [];
  for (const ch of settled) {
    if (!ch || !ch.tracks) continue;
    // preserve playlist curation order (interleave below for variety)
    combined.push(ch.tracks.map((t) => ({ ...t, viralTag: t.viralTag || ch.tag || 'Viral' })));
  }
  const interleaved = [];
  const maxLen = Math.max(0, ...combined.map((a) => a.length));
  for (let i = 0; i < maxLen; i++) {
    for (const arr of combined) {
      if (arr[i]) interleaved.push(arr[i]);
    }
  }
  // dedup by both src and normalized title+primaryArtist
  const bySrc = uniqueBy(interleaved, (t) => t.src);
  return uniqueBy(bySrc, (t) => songFingerprint(t));
}

/** Fetch summary cards for all Trending & Viral editorial playlists */
export async function getChartCards({ fresh = false } = {}) {
  const keys = CONFIG.trendingChartKeys || Object.keys(CONFIG.charts);
  const out = await Promise.all(
    keys.map(async (k) => {
      const spec = CONFIG.charts[k];
      if (!spec) return null;
      try {
        const meta = await getPlaylistDetails(spec.id, { limit: 1, fresh });
        return {
          kind: 'playlist',
          src: `playlist:${meta.id || spec.id}`,
          seokey: meta.id || spec.id,
          chartKey: k,
          title: spec.short || meta.name || spec.title,
          fullTitle: meta.name || spec.title,
          group: spec.badge || 'Chart',
          badge: spec.badge || 'Chart',
          artwork: meta.artwork || '',
          color: spec.color || '',
        };
      } catch {
        return {
          kind: 'playlist',
          src: `playlist:${spec.id}`,
          seokey: spec.id,
          chartKey: k,
          title: spec.short || spec.title,
          fullTitle: spec.title,
          group: spec.badge || 'Chart',
          badge: spec.badge || 'Chart',
          artwork: '',
          color: spec.color || '',
        };
      }
    })
  );
  return out.filter(Boolean);
}

/* ---------- legacy-compatible home loader ---------- */
export async function loadLibrary() {
  try {
    const ch = await getChart('indiaTop50', { limit: 40 });
    if (ch.tracks.length) return { tracks: ch.tracks, error: null };
  } catch { /* fallback below */ }
  try {
    const picks = shuffled(CONFIG.randomQueries || ['arijit singh']).slice(0, 2);
    const parts = await Promise.all(
      picks.map((q) => api('/search/songs', { query: q, limit: CONFIG.searchLimit }).catch(() => null))
    );
    const tracks = shuffled(finalize(parts.flatMap((d) => (d ? listFrom(d) : []))));
    tracks.forEach((t, i) => { t.id = i; });
    return { tracks, error: null };
  } catch (err) {
    return { tracks: [], error: err };
  }
}

/* ---------- suggestions / smart radio ---------- */
const sugCache = new Map();

export async function getSuggestions(trackId, { limit = 20, fresh = false } = {}) {
  const id = String(trackId || '').trim();
  if (!id) return [];
  const key = `sug:${id}:${limit}`;
  const hit = sugCache.get(key);
  if (!fresh && hit && Date.now() - hit.at < SEARCH_TTL) return hit.items;
  try {
    const data = await api(`/songs/${encodeURIComponent(id)}/suggestions`, { limit }, { timeoutMs: 12000 });
    const items = finalize(listFrom(data), mapTrack);
    if (items.length) {
      sugCache.set(key, { at: Date.now(), items });
      if (sugCache.size > 60) sugCache.delete(sugCache.keys().next().value);
    }
    return items;
  } catch {
    return [];
  }
}

/* ---------- search (real-time abortable + combined instant autocomplete) ---------- */
const KINDS = {
  songs: ['/search/songs', mapTrack],
  artists: ['/search/artists', mapArtist],
  albums: ['/search/albums', mapAlbum],
  playlists: ['/search/playlists', mapPlaylist],
};
const searchCache = new Map();

export async function searchAll(kind, query, { fresh = false, signal = null, limit = CONFIG.searchLimit } = {}) {
  const q = String(query || '').trim();
  if (!q) return [];
  const key = `${kind}:${limit}:${q.toLowerCase()}`;
  const hit = searchCache.get(key);
  if (!fresh && hit && Date.now() - hit.at < SEARCH_TTL) return hit.items;

  const [path, mapper] = KINDS[kind] || KINDS.songs;
  const params = { query: q, limit };
  if (fresh) params._t = Date.now();

  let items = finalize(listFrom(await api(path, params, { signal })), mapper);
  if (!items.length && !fresh && !(signal && signal.aborted)) {
    try {
      const g = await api('/search', { query: q }, { signal });
      items = finalize(listFrom(g && g[kind]), mapper);
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;
    }
  }
  if (items.length) {
    searchCache.set(key, { items, at: Date.now() });
    if (searchCache.size > 60) searchCache.delete(searchCache.keys().next().value);
  }
  return items;
}

export const searchSongs = (q, opts) => searchAll('songs', q, opts);

/** Fast single-call real-time autocomplete for desktop dropdown & "All" search tab */
export async function searchInstant(query, { signal = null } = {}) {
  const q = String(query || '').trim();
  if (!q) return { top: null, songs: [], artists: [], albums: [], playlists: [] };
  const key = `inst:${q.toLowerCase()}`;
  const hit = searchCache.get(key);
  if (hit && Date.now() - hit.at < SEARCH_TTL) return hit.items;

  const g = await api('/search', { query: q }, { signal, timeoutMs: 10000 });
  const mapTop = (raw) => {
    if (!raw) return null;
    if (raw.type === 'artist') return mapArtist(raw);
    if (raw.type === 'album') return mapAlbum(raw);
    if (raw.type === 'playlist') return mapPlaylist(raw);
    return mapTrack(raw);
  };
  const topRaw = listFrom(g && g.topQuery)[0];
  const res = {
    top: mapTop(topRaw),
    songs: finalize(listFrom(g && g.songs), mapTrack),
    artists: finalize(listFrom(g && g.artists), mapArtist),
    albums: finalize(listFrom(g && g.albums), mapAlbum),
    playlists: finalize(listFrom(g && g.playlists), mapPlaylist),
  };
  searchCache.set(key, { items: res, at: Date.now() });
  if (searchCache.size > 60) searchCache.delete(searchCache.keys().next().value);
  return res;
}

/* ---------- rich artist / album / playlist detail pages ---------- */
const openCache = new Map();

export async function getArtistDetails(id, fallbackName = '') {
  const key = `art:${id}`;
  const hit = openCache.get(key);
  if (hit && Date.now() - hit.at < SEARCH_TTL) return hit.val;

  let meta = {
    kind: 'artist',
    src: `artist:${id}`,
    seokey: id,
    title: fallbackName || 'Artist',
    artwork: '',
    followerCount: 0,
    isVerified: false,
    bio: '',
    tracks: [],
  };
  try {
    const [detail, more] = await Promise.all([
      api(`/artists/${encodeURIComponent(id)}`, {}, { timeoutMs: 12000 }).catch(() => null),
      api(`/artists/${encodeURIComponent(id)}/songs`, { page: 0, sortBy: 'popularity' }, { timeoutMs: 12000 }).catch(() => null),
    ]);
    if (detail) {
      meta.title = clean(detail.name || meta.title);
      meta.artwork = bestImage(detail.image, '500x500');
      meta.followerCount = Number(detail.followerCount || 0) || 0;
      meta.isVerified = !!detail.isVerified;
      const bioArr = Array.isArray(detail.bio) ? detail.bio : [];
      meta.bio = clean((bioArr[0] && bioArr[0].text) || '');
    }
    const merged = [...listFrom(detail), ...listFrom(more)];
    meta.tracks = uniqueBy(finalize(merged, mapTrack), (t) => songFingerprint(t));
  } catch { /* fallback below */ }

  if (!meta.tracks.length && meta.title && meta.title !== 'Artist') {
    meta.tracks = await searchAll('songs', meta.title).catch(() => []);
  }
  if (meta.tracks.length || meta.artwork) {
    openCache.set(key, { at: Date.now(), val: meta });
  }
  return meta;
}

export async function getAlbumDetails(id, fallbackName = '') {
  const key = `alb:${id}`;
  const hit = openCache.get(key);
  if (hit && Date.now() - hit.at < SEARCH_TTL) return hit.val;

  const data = await api('/albums', { id }, { timeoutMs: 12000 });
  const artists = data && data.artists && Array.isArray(data.artists.primary)
    ? data.artists.primary.map((a) => a && a.name).filter(Boolean).join(', ')
    : '';
  const meta = {
    kind: 'album',
    src: `album:${id}`,
    seokey: id,
    title: clean((data && data.name) || fallbackName || 'Album'),
    group: clean(artists || (data && data.description) || 'Album'),
    year: Number((data && data.year) || 0) || 0,
    language: String((data && data.language) || ''),
    artwork: bestImage(data && data.image, '500x500'),
    tracks: finalize(listFrom(data), mapTrack),
  };
  if (meta.tracks.length) openCache.set(key, { at: Date.now(), val: meta });
  return meta;
}

export async function openEntity(item) {
  if (!item) return [];
  if (item.kind === 'artist') return (await getArtistDetails(item.seokey, item.title)).tracks;
  if (item.kind === 'album') return (await getAlbumDetails(item.seokey, item.title)).tracks;
  return (await getPlaylistDetails(item.seokey, { limit: 60 })).tracks;
}

/* ---------- quality-aware stream resolver ---------- */
export function resolveStream(trackId, { quality = CONFIG.quality } = {}) {
  const formats = trackFormats.get(trackId);
  if (formats) {
    const url = pickUrl(formats, quality);
    if (url) return Promise.resolve({ directUrl: url, hlsUrl: '', segments: [] });
  }
  return (async () => {
    const data = await api(`/songs/${encodeURIComponent(trackId)}`, {}, { timeoutMs: 12000 });
    const song = Array.isArray(data) ? data[0] : data;
    if (song && Array.isArray(song.downloadUrl) && song.downloadUrl.length) {
      trackFormats.set(trackId, song.downloadUrl);
    }
    const url = song && pickUrl(song.downloadUrl, quality);
    if (!url) throw new Error('no stream url');
    return { directUrl: url, hlsUrl: '', segments: [] };
  })();
}

/** Warm the serverless API and prefetch Insta Viral playlist while the splash fades */
export function warmUp() {
  getChart('instaViral', { limit: 25 }).catch(() => {});
  getChart('indiaTop50', { limit: 30 }).catch(() => {});
}
