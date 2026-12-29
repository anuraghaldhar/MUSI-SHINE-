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

export class TasteEngine {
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
   * Builds smart song recommendations using current track + user's top taste artists.
   */
  async buildRecommendations(currentTrack, { searchAll, excludeSrcs = new Set(), limit = 15, fallbackQueries = [] } = {}) {
    const seedQueries = [];
    if (currentTrack) {
      const curArtists = splitArtists(currentTrack.group);
      if (curArtists[0]) seedQueries.push(curArtists[0]);
      if (curArtists[1]) seedQueries.push(curArtists[1]);
    }
    const tops = this.topArtists(4).map((a) => a.name);
    for (const name of tops) {
      if (!seedQueries.some((q) => q.toLowerCase() === name.toLowerCase())) seedQueries.push(name);
    }
    if (seedQueries.length < 2) {
      for (const fb of fallbackQueries.slice(0, 2)) {
        if (!seedQueries.includes(fb)) seedQueries.push(fb);
      }
    }
    if (!seedQueries.length) seedQueries.push('trending hindi songs 2026', 'arijit singh');

    const chosen = seedQueries.slice(0, 3);
    const results = await Promise.all(chosen.map((q) => searchAll('songs', q).catch(() => [])));

    const seen = new Set(excludeSrcs);
    if (currentTrack) seen.add(currentTrack.src);

    const pool = [];
    for (const list of results) {
      for (const t of list) {
        if (!t || !t.src || seen.has(t.src)) continue;
        seen.add(t.src);
        pool.push({ track: t, score: this.scoreTrack(t) + Math.random() * 2.2 });
      }
    }

    // Sort by taste score + light diversity shuffle
    pool.sort((a, b) => b.score - a.score);
    return pool.slice(0, limit).map((x) => ({ ...x.track, autoQueued: true }));
  }
}
