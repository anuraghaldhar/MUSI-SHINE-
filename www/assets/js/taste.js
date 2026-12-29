/**
 * MusiShine Taste Engine
 * Learns listener preferences locally (and syncs via Firestore when signed in).
 * Powers: "Picked For Your Taste", "Because You Listened To", and Smart Autoplay Radio.
 */

const TASTE_KEY = 'ms.taste.v1';
const SEARCH_HIST_KEY = 'ms.searches.v1';

const defaultTaste = () => ({
  artists: {},     // normalized artist -> { name, score, plays, likes, skips, lastAt }
  tracks: {},      // track.src -> { plays, skips, lastAt }
  updated: Date.now(),
});

function loadJson(key, fallback) {
  try {
    const v = JSON.parse(localStorage.getItem(key));
    return v == null ? fallback : v;
  } catch {
    return fallback;
  }
}

function saveJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch { /* storage full or blocked */ }
}

const normArtist = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');

export function splitArtists(group) {
  return String(group || '')
    .split(/,|&|\bft\.?\b|\bfeat\.?\b|\bx\b/i)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2 && s.toLowerCase() !== 'musishine' && s.toLowerCase() !== 'gaane filmi');
}

// last 200 songs played, so autoplay does not repeat them
const HEARD_KEY = 'ms.heard.v1';
const songKey = (t) => String(t.title || '').toLowerCase().replace(/\(.*?\)|\[.*?\]/g, '').split(' - ')[0].trim();
const readHeard = () => { try { return JSON.parse(localStorage.getItem(HEARD_KEY)) || []; } catch { return []; } };
const addHeard = (t) => {
  const key = songKey(t);
  try { localStorage.setItem(HEARD_KEY, JSON.stringify([key, ...readHeard().filter((k) => k !== key)].slice(0, 200))); } catch {}
};

// mood is guessed from words in the search or title, then from the artist
const MOODS = {
  sad: [/\b(sad|broken|dard|judaa?i|bewafa|alvida|heartbreak|bairan)\b/i, /faheem abdullah|b praak/i, ['sad hindi songs', 'broken heart songs hindi', 'judaai songs', 'sad punjabi songs']],
  party: [/\b(party|dance|dj|club|nach\w*|gym|workout)\b/i, /karan aujla|honey singh|badshah|sidhu|diljit/i, ['party songs bollywood', 'punjabi party hits', 'dance hits 2026', 'gym workout punjabi']],
  rap: [/\b(rap|hip ?hop|dhh|drill)\b/i, /seedhe maut|kr\$na|divine|hanumankind|mc stan/i, ['desi hip hop', 'hindi rap 2026', 'seedhe maut', 'kr$na']],
  chill: [/\b(lofi|lo-fi|chill|slowed|night|sleep|study)\b/i, /talwiinder|the weeknd|cigarettes after sex|yung kai/i, ['lofi hindi', 'late night chill songs', 'slowed reverb hindi', 'indie chill india']],
  romantic: [/\b(love|ishq|pyaa?r|mohabbat|romantic|dil|sahiba)\b/i, /arijit|anuv jain|aditya rikhari|kushagra|navjot|shreya/i, ['romantic hindi songs', 'indie love songs hindi', 'soft romantic acoustic hindi', 'new love songs 2026']],
};
export function moodOf(search, track) {
  const names = Object.keys(MOODS);
  const text = track ? `${track.title} ${track.album || ''}` : '';
  return names.find((m) => MOODS[m][0].test(search || '')) || names.find((m) => MOODS[m][0].test(text))
    || names.find((m) => MOODS[m][1].test(`${search || ''} ${track?.group || ''}`)) || null;
}

const LISTEN_KEY = 'ms.listened.v1';
const readListens = () => { try { return JSON.parse(localStorage.getItem(LISTEN_KEY)) || []; } catch { return []; } };
// newest listens count most
function fromHistory() {
  const moods = {}, artists = {};
  readListens().slice(0, 15).forEach((x, i) => {
    const w = 0.85 ** i;
    if (x.m) moods[x.m] = (moods[x.m] || 0) + w;
    if (x.a) artists[x.a] = (artists[x.a] || 0) + w;
  });
  const rank = (o) => Object.keys(o).sort((p, q) => o[q] - o[p]);
  return { mood: rank(moods)[0] || null, artists: rank(artists).slice(0, 3) };
}

export class TasteEngine {
  recordListen(track) {
    const item = { m: moodOf('', track), a: splitArtists(track.group)[0] || '' };
    try { localStorage.setItem(LISTEN_KEY, JSON.stringify([item, ...readListens()].slice(0, 40))); } catch {}
  }

  constructor({ onSync } = {}) {
    this.data = loadJson(TASTE_KEY, defaultTaste());
    if (!this.data || typeof this.data !== 'object') this.data = defaultTaste();
    if (!this.data.artists) this.data.artists = {};
    if (!this.data.tracks) this.data.tracks = {};
    this.recentSearches = loadJson(SEARCH_HIST_KEY, []);
    if (!Array.isArray(this.recentSearches)) this.recentSearches = [];
    this.onSync = onSync || null;
  }

  _persist() {
    this.data.updated = Date.now();
    // keep storage compact (top 60 artists, last 120 tracks)
    const aEntries = Object.entries(this.data.artists);
    if (aEntries.length > 60) {
      aEntries.sort((a, b) => (b[1].score || 0) - (a[1].score || 0));
      this.data.artists = Object.fromEntries(aEntries.slice(0, 60));
    }
    const tEntries = Object.entries(this.data.tracks);
    if (tEntries.length > 120) {
      tEntries.sort((a, b) => (b[1].lastAt || 0) - (a[1].lastAt || 0));
      this.data.tracks = Object.fromEntries(tEntries.slice(0, 120));
    }
    saveJson(TASTE_KEY, this.data);
    if (this.onSync) this.onSync(this.data);
  }

  mergeCloud(remote) {
    if (!remote || !remote.artists) return;
    for (const [k, r] of Object.entries(remote.artists)) {
      const l = this.data.artists[k];
      if (!l || (r.lastAt || 0) > (l.lastAt || 0)) {
        this.data.artists[k] = {
          name: r.name || (l && l.name) || k,
          score: Math.max(l ? l.score : 0, r.score || 0),
          plays: Math.max(l ? l.plays : 0, r.plays || 0),
          likes: Math.max(l ? l.likes : 0, r.likes || 0),
          skips: Math.max(l ? l.skips : 0, r.skips || 0),
          lastAt: Math.max(l ? l.lastAt : 0, r.lastAt || 0),
        };
      }
    }
    saveJson(TASTE_KEY, this.data);
  }

  _bumpArtist(rawName, delta, field = null) {
    const k = normArtist(rawName);
    if (!k) return;
    const cur = this.data.artists[k] || { name: rawName.trim(), score: 0, plays: 0, likes: 0, skips: 0, lastAt: 0 };
    cur.name = rawName.trim();
    cur.score = Math.max(-2, Math.round((cur.score + delta) * 100) / 100);
    if (field && typeof cur[field] === 'number') cur[field] += 1;
    cur.lastAt = Date.now();
    this.data.artists[k] = cur;
  }

  recordPlayStart(track) {
    if (track && track.title) addHeard(track);
    if (!track || !track.src) return;
    const list = splitArtists(track.group);
    list.slice(0, 3).forEach((name, idx) => this._bumpArtist(name, idx === 0 ? 1.2 : 0.7, 'plays'));
    const t = this.data.tracks[track.src] || { plays: 0, skips: 0, lastAt: 0 };
    t.plays += 1;
    t.lastAt = Date.now();
    this.data.tracks[track.src] = t;
    this._persist();
  }

  recordComplete(track) {
    if (!track || !track.src) return;
    const list = splitArtists(track.group);
    list.slice(0, 3).forEach((name, idx) => this._bumpArtist(name, idx === 0 ? 2.5 : 1.2));
    this._persist();
  }

  recordLike(track, isNowLiked) {
    if (!track || !track.src) return;
    const list = splitArtists(track.group);
    list.slice(0, 3).forEach((name, idx) => {
      this._bumpArtist(name, isNowLiked ? (idx === 0 ? 4 : 2) : (idx === 0 ? -2 : -1), isNowLiked ? 'likes' : null);
    });
    this._persist();
  }

  recordSkip(track, elapsedSec, durationSec) {
    if (!track || !track.src) return;
    // Penalize only genuine early skips (played between 1s and 22s, or < 18% of track)
    const early = elapsedSec > 1 && elapsedSec < 22 && (!durationSec || elapsedSec / durationSec < 0.25);
    if (!early) return;
    const list = splitArtists(track.group);
    list.slice(0, 2).forEach((name) => this._bumpArtist(name, -1.2, 'skips'));
    const t = this.data.tracks[track.src] || { plays: 0, skips: 0, lastAt: 0 };
    t.skips += 1;
    t.lastAt = Date.now();
    this.data.tracks[track.src] = t;
    this._persist();
  }

  topArtists(limit = 5) {
    const now = Date.now();
    return Object.values(this.data.artists)
      .filter((a) => a && a.name && a.score > 0.2)
      .map((a) => {
        const ageDays = Math.max(0, (now - (a.lastAt || now)) / 86400000);
        const decay = Math.pow(0.96, Math.min(ageDays, 30)); // gentle recency decay
        return { ...a, weight: a.score * decay };
      })
      .sort((a, b) => b.weight - a.weight)
      .slice(0, limit);
  }

  scoreTrack(track) {
    if (!track) return 0;
    let s = 0;
    for (const name of splitArtists(track.group)) {
      const a = this.data.artists[normArtist(name)];
      if (a) s += a.score;
    }
    const t = this.data.tracks[track.src];
    if (t && t.skips > 0) s -= Math.min(3, t.skips * 1.1);
    return s;
  }

  /** Search history helpers */
  addSearch(query) {
    const q = String(query || '').trim();
    if (q.length < 2) return;
    this.recentSearches = [q, ...this.recentSearches.filter((x) => x.toLowerCase() !== q.toLowerCase())].slice(0, 8);
    saveJson(SEARCH_HIST_KEY, this.recentSearches);
  }

  removeSearch(query) {
    this.recentSearches = this.recentSearches.filter((x) => x !== query);
    saveJson(SEARCH_HIST_KEY, this.recentSearches);
  }

  clearSearches() {
    this.recentSearches = [];
    saveJson(SEARCH_HIST_KEY, this.recentSearches);
  }

  reset() {
    this.data = defaultTaste();
    saveJson(TASTE_KEY, this.data);
    this.clearSearches();
    if (this.onSync) this.onSync(this.data);
  }

  /**
   * Fresh mix every time: your taste + a random trend, skipping songs heard lately.
   */
  async buildRecommendations(currentTrack, { searchAll, excludeSrcs = new Set(), limit = 15, fallbackQueries = [], search = '' } = {}) {
    const pick = (list, n) => [...list].sort(() => Math.random() - 0.5).slice(0, n);
    const artists = currentTrack ? splitArtists(currentTrack.group).slice(0, 1) : [];
    const mine = this.topArtists(8).map((a) => a.name);
    const trends = [...fallbackQueries, 'trending songs india 2026', 'new hindi songs 2026', 'new punjabi songs 2026', 'viral reels songs'];
    const past = fromHistory();
    const mood = moodOf(search, currentTrack) || past.mood;
    const queries = [...new Set([...artists, ...pick(past.artists, 1),
      ...(mood ? pick(MOODS[mood][2], 2) : [...pick(mine, 1), ...pick(trends, 2)])])];
    const results = await Promise.all(queries.map((q) => searchAll('songs', q).catch(() => [])));

    const heard = new Set(readHeard());
    if (currentTrack) heard.add(songKey(currentTrack));
    const fresh = [], old = [], seen = new Set();
    for (const t of results.flat()) {
      if (!t || !t.src || excludeSrcs.has(t.src)) continue;
      const key = songKey(t);
      if (seen.has(key) || (currentTrack && key === songKey(currentTrack))) continue;
      seen.add(key);
      (heard.has(key) ? old : fresh).push(t);
    }

    // random order with a small taste boost, max 2 songs per artist
    const mix = (list) => list.map((t) => ({ t, s: Math.random() + (this.scoreTrack(t) > 0 ? 0.35 : 0) }))
      .sort((a, b) => b.s - a.s).map((x) => x.t);
    const count = {}, out = [];
    for (const t of [...mix(fresh), ...mix(old)]) {
      const a = splitArtists(t.group)[0] || '';
      if ((count[a] = (count[a] || 0) + 1) > 2) continue;
      out.push({ ...t, autoQueued: true });
      if (out.length >= limit) break;
    }
    return out;
  }
}
