import { normalize, clamp } from './utils.js?v=20';

const KEY = 'ms.taste.v1';
const MAX_SONGS = 160;
const MAX_ARTISTS = 80;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

function emptyState() {
  return {
    v: 1,
    artists: {},   // artistKey -> { id, name, score, plays, lastAt }
    languages: {}, // lang -> { score, plays, lastAt }
    songs: {},     // src -> { src, trackId, title, group, artistIds, artistItems, language, year, album, albumId, artwork, duration, plays, completes, skips, liked, score, lastAt }
    totalPlays: 0,
    totalCompletes: 0,
    totalSkips: 0,
    updatedAt: 0,
  };
}

function artistEntriesOf(track) {
  if (!track) return [];
  if (Array.isArray(track.artistItems) && track.artistItems.length) {
    return track.artistItems
      .filter((a) => a && (a.name || a.id))
      .map((a) => ({
        id: String(a.id || '').trim(),
        name: String(a.name || '').trim(),
        key: normalize(a.name || a.id),
      }))
      .filter((a) => a.key);
  }
  const names = String(track.group || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const ids = Array.isArray(track.artistIds) ? track.artistIds : [];
  return names.map((name, i) => ({
    id: String(ids[i] || '').trim(),
    name,
    key: normalize(name),
  })).filter((a) => a.key);
}

/** Normalized dedup fingerprint so duplicate versions of the same song don't crowd shelves/radio */
export function songFingerprint(track) {
  if (!track) return '';
  const baseTitle = normalize(String(track.title || '').replace(/\s*\((from|feat|ft|version|extended|lofi|remix)[^)]*\)/gi, ''));
  const firstArtist = normalize(String(track.group || '').split(',')[0] || '');
  return baseTitle ? `${baseTitle}|${firstArtist}` : String(track.src || '');
}

/**
 * Local Taste & Recommendation Engine for MusiShine.
 * Learns from plays, engagement (>20s), completions (>75%), likes, and quick skips (<15s).
 * Scores candidate tracks and picks smart radio seeds with zero backend dependency.
 */
export class TasteEngine {
  constructor({ storage = null, now = () => Date.now() } = {}) {
    this._storage = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
    this._now = now;
    this._saveTimer = 0;
    this.data = this._load();
    this.onChange = null;
  }

  _load() {
    if (!this._storage) return emptyState();
    try {
      const raw = JSON.parse(this._storage.getItem(KEY) || 'null');
      if (!raw || typeof raw !== 'object') return emptyState();
      return {
        ...emptyState(),
        ...raw,
        artists: raw.artists && typeof raw.artists === 'object' ? raw.artists : {},
        languages: raw.languages && typeof raw.languages === 'object' ? raw.languages : {},
        songs: raw.songs && typeof raw.songs === 'object' ? raw.songs : {},
      };
    } catch {
      return emptyState();
    }
  }

  _persist(immediate = false) {
    this.data.updatedAt = this._now();
    this._prune();
    if (!this._storage) return;
    const write = () => {
      try {
        this._storage.setItem(KEY, JSON.stringify(this.data));
      } catch { /* storage full or private mode */ }
      if (typeof this.onChange === 'function') this.onChange(this.exportData());
    };
    if (immediate) {
      clearTimeout(this._saveTimer);
      write();
      return;
    }
    clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(write, 800);
  }

  _prune() {
    const songs = Object.entries(this.data.songs);
    if (songs.length > MAX_SONGS) {
      songs.sort((a, b) => (b[1].lastAt || 0) - (a[1].lastAt || 0));
      this.data.songs = Object.fromEntries(songs.slice(0, MAX_SONGS));
    }
    const artists = Object.entries(this.data.artists);
    if (artists.length > MAX_ARTISTS) {
      artists.sort((a, b) => Math.abs(b[1].score || 0) - Math.abs(a[1].score || 0) || (b[1].lastAt || 0) - (a[1].lastAt || 0));
      this.data.artists = Object.fromEntries(artists.slice(0, MAX_ARTISTS));
    }
  }

  _touchSong(track) {
    if (!track || !track.src) return null;
    const prev = this.data.songs[track.src] || {};
    const entry = {
      src: track.src,
      trackId: track.trackId || prev.trackId || '',
      title: track.title || prev.title || 'Untitled',
      group: track.group || prev.group || '',
      artistIds: (Array.isArray(track.artistIds) && track.artistIds.length) ? track.artistIds : (prev.artistIds || []),
      artistItems: (Array.isArray(track.artistItems) && track.artistItems.length) ? track.artistItems.slice(0, 4) : (prev.artistItems || []),
      language: String(track.language || prev.language || '').toLowerCase(),
      year: Number(track.year || prev.year || 0) || 0,
      album: track.album || prev.album || '',
      albumId: track.albumId || prev.albumId || '',
      artwork: track.artwork || prev.artwork || '',
      duration: Number(track.duration || prev.duration || 0) || 0,
      plays: Number(prev.plays || 0),
      completes: Number(prev.completes || 0),
      skips: Number(prev.skips || 0),
      liked: !!prev.liked,
      score: Number(prev.score || 0),
      lastAt: this._now(),
    };
    this.data.songs[track.src] = entry;
    return entry;
  }

  _bumpAffinity(track, delta, { countPlay = false } = {}) {
    const now = this._now();
    for (const a of artistEntriesOf(track).slice(0, 4)) {
      const cur = this.data.artists[a.key] || { id: a.id, name: a.name, score: 0, plays: 0, lastAt: now };
      if (a.id && !cur.id) cur.id = a.id;
      if (a.name && (!cur.name || a.name.length > cur.name.length)) cur.name = a.name;
      cur.score = clamp((cur.score || 0) + delta, -12, 80);
      if (countPlay) cur.plays = (cur.plays || 0) + 1;
      cur.lastAt = now;
      this.data.artists[a.key] = cur;
    }
    const lang = String((track && track.language) || '').toLowerCase().trim();
    if (lang) {
      const lc = this.data.languages[lang] || { score: 0, plays: 0, lastAt: now };
      lc.score = clamp((lc.score || 0) + delta * 0.7, -10, 80);
      if (countPlay) lc.plays = (lc.plays || 0) + 1;
      lc.lastAt = now;
      this.data.languages[lang] = lc;
    }
  }

  recordStart(track) {
    const s = this._touchSong(track);
    if (!s) return;
    s.plays += 1;
    s.score = clamp(s.score + 0.8, -10, 60);
    this.data.totalPlays += 1;
    this._bumpAffinity(s, 0.7, { countPlay: true });
    this._persist();
  }

  recordEngaged(track) {
    const s = this._touchSong(track);
    if (!s) return;
    s.score = clamp(s.score + 2.0, -10, 60);
    this._bumpAffinity(s, 2.0);
    this._persist();
  }

  recordComplete(track) {
    const s = this._touchSong(track);
    if (!s) return;
    s.completes += 1;
    s.score = clamp(s.score + 3.5, -10, 60);
    this.data.totalCompletes += 1;
    this._bumpAffinity(s, 3.2);
    this._persist();
  }

  recordSkip(track, elapsedSec = 0) {
    const s = this._touchSong(track);
    if (!s) return;
    if (s.duration && s.duration < 40) return;
    if (elapsedSec > 18) return;
    s.skips += 1;
    s.score = clamp(s.score - 2.2, -12, 60);
    this.data.totalSkips += 1;
    this._bumpAffinity(s, -1.6);
    this._persist();
  }

  recordLike(track, isLiked) {
    const s = this._touchSong(track);
    if (!s) return;
    s.liked = !!isLiked;
    s.score = clamp(s.score + (isLiked ? 4.5 : -2.0), -12, 60);
    this._bumpAffinity(s, isLiked ? 4.0 : -1.5);
    this._persist(true);
  }

  get hasSignals() {
    return Object.keys(this.data.songs).length > 0;
  }

  getTopArtists(max = 5) {
    const now = this._now();
    return Object.values(this.data.artists)
      .filter((a) => (a.score || 0) > 0.5)
      .map((a) => {
        const ageDays = Math.max(0, (now - (a.lastAt || now)) / DAY);
        const recency = Math.pow(0.96, ageDays);
        return { ...a, weight: a.score * recency };
      })
      .sort((a, b) => b.weight - a.weight)
      .slice(0, max);
  }

  getTopLanguages(max = 3) {
    return Object.entries(this.data.languages)
      .filter(([, v]) => (v.score || 0) > 0.5)
      .map(([language, v]) => ({ language, ...v }))
      .sort((a, b) => b.score - a.score)
      .slice(0, max);
  }

  getSeeds(max = 3, { preferLikes = [] } = {}) {
    const now = this._now();
    const candidates = Object.values(this.data.songs)
      .filter((s) => s.trackId && (s.liked || s.score > 0 || s.plays > 0))
      .map((s) => {
        const ageHours = Math.max(0, (now - (s.lastAt || now)) / HOUR);
        const recencyBoost = 1 / (1 + ageHours / 36);
        const skipPenalty = Math.min(4, (s.skips || 0) * 1.2);
        const val = (s.score || 0) * 0.65 + (s.liked ? 5 : 0) + (s.completes || 0) * 1.5 + recencyBoost * 5 - skipPenalty;
        return { ...s, _val: val };
      })
      .sort((a, b) => b._val - a._val);

    // ensure variety: prefer distinct primary artists for seeds
    const picked = [];
    const usedArtists = new Set();
    for (const s of candidates) {
      const a = normalize(String(s.group || '').split(',')[0] || '');
      if (picked.length < max && (!a || !usedArtists.has(a))) {
        picked.push(s);
        if (a) usedArtists.add(a);
      }
      if (picked.length >= max) break;
    }
    if (picked.length < max) {
      for (const s of [...candidates, ...preferLikes]) {
        if (!s || !s.trackId || picked.some((p) => p.src === s.src)) continue;
        picked.push(s);
        if (picked.length >= max) break;
      }
    }
    return picked;
  }

  scoreTrack(track, { seedTrack = null, now = this._now(), penalizeRecent = true } = {}) {
    if (!track || !track.src) return -999;
    let score = 0;

    // 1. Artist affinity match (strongest signal)
    const tArtists = artistEntriesOf(track);
    let maxArtistScore = 0;
    for (const a of tArtists) {
      const rec = this.data.artists[a.key];
      if (rec) {
        const ageDays = Math.max(0, (now - (rec.lastAt || now)) / DAY);
        const w = (rec.score || 0) * Math.pow(0.97, ageDays);
        if (Math.abs(w) > Math.abs(maxArtistScore)) maxArtistScore = w;
        else if (w > 0) score += w * 0.25;
      }
    }
    score += maxArtistScore * 1.15;

    // 2. Seed track artist / language synergy
    if (seedTrack) {
      const seedArtists = new Set(artistEntriesOf(seedTrack).map((a) => a.key));
      if (tArtists.some((a) => seedArtists.has(a.key))) score += 3.5;
      const sl = String(seedTrack.language || '').toLowerCase();
      const tl = String(track.language || '').toLowerCase();
      if (sl && tl && sl === tl) score += 2.2;
    }

    // 3. Language affinity
    const lang = String(track.language || '').toLowerCase();
    if (lang && this.data.languages[lang]) {
      score += clamp(this.data.languages[lang].score * 0.22, -2, 6);
    }

    // 4. Popularity & freshness boost
    const pc = Number(track.playCount || 0);
    if (pc > 0) score += clamp(Math.log10(pc) - 4.5, 0, 4.5) * 0.7;
    const yr = Number(track.year || 0);
    if (yr >= 2026) score += 1.4;
    else if (yr >= 2025) score += 0.9;
    else if (yr >= 2023) score += 0.4;

    // 5. Direct track history: cooldown + skip penalty + mild affinity for liked
    const hist = this.data.songs[track.src];
    if (hist) {
      if (hist.liked) score += 1.8;
      if (hist.skips > 0) score -= Math.min(12, hist.skips * 3.5);
      if (penalizeRecent && hist.lastAt) {
        const ageHrs = (now - hist.lastAt) / HOUR;
        if (ageHrs < 0.75) score -= 22;
        else if (ageHrs < 4) score -= 11;
        else if (ageHrs < 24) score -= 4;
      }
    }

    // Tiny deterministic-free variety nudge so lists feel alive
    score += Math.random() * 0.65;
    return score;
  }

  rankTracks(candidates, { seedTrack = null, excludeSrcs = new Set(), maxPerArtist = 2, limit = 20, penalizeRecent = true } = {}) {
    const now = this._now();
    const excludeFp = new Set();
    if (seedTrack) excludeFp.add(songFingerprint(seedTrack));

    const scored = [];
    const seenSrc = new Set();
    for (const t of candidates || []) {
      if (!t || !t.src || excludeSrcs.has(t.src) || seenSrc.has(t.src)) continue;
      seenSrc.add(t.src);
      const fp = songFingerprint(t);
      if (fp && excludeFp.has(fp)) continue;
      scored.push({ track: t, fp, score: this.scoreTrack(t, { seedTrack, now, penalizeRecent }) });
    }
    scored.sort((a, b) => b.score - a.score);

    const out = [];
    const artistCount = new Map();
    const seenFp = new Set();
    for (const item of scored) {
      if (item.fp && seenFp.has(item.fp)) continue;
      const primary = normalize(String(item.track.group || '').split(',')[0] || '');
      if (primary && (artistCount.get(primary) || 0) >= maxPerArtist) continue;
      if (item.fp) seenFp.add(item.fp);
      if (primary) artistCount.set(primary, (artistCount.get(primary) || 0) + 1);
      out.push(item.track);
      if (out.length >= limit) break;
    }
    return out;
  }

  getSummary() {
    const topArtists = this.getTopArtists(5);
    const topLanguages = this.getTopLanguages(3);
    const topSongs = Object.values(this.data.songs)
      .filter((s) => s.plays > 0 || s.liked)
      .sort((a, b) => (b.score || 0) - (a.score || 0))
      .slice(0, 5);
    const compRate = this.data.totalPlays > 0
      ? Math.round((this.data.totalCompletes / Math.max(1, this.data.totalPlays)) * 100)
      : 0;
    return {
      hasSignals: this.hasSignals,
      totalPlays: this.data.totalPlays,
      totalCompletes: this.data.totalCompletes,
      totalSkips: this.data.totalSkips,
      completionRate: clamp(compRate, 0, 100),
      topArtists,
      topLanguages,
      topSongs,
    };
  }

  exportData() {
    return JSON.parse(JSON.stringify(this.data));
  }

  mergeData(remote) {
    if (!remote || typeof remote !== 'object') return;
    const local = this.data;
    if (remote.artists && typeof remote.artists === 'object') {
      for (const [k, v] of Object.entries(remote.artists)) {
        if (!v || typeof v !== 'object') continue;
        const cur = local.artists[k];
        if (!cur || (v.lastAt || 0) > (cur.lastAt || 0)) {
          local.artists[k] = {
            id: v.id || (cur && cur.id) || '',
            name: v.name || (cur && cur.name) || k,
            score: Math.max(Number(v.score || 0), Number((cur && cur.score) || 0)),
            plays: Math.max(Number(v.plays || 0), Number((cur && cur.plays) || 0)),
            lastAt: Math.max(Number(v.lastAt || 0), Number((cur && cur.lastAt) || 0)),
          };
        }
      }
    }
    if (remote.languages && typeof remote.languages === 'object') {
      for (const [k, v] of Object.entries(remote.languages)) {
        if (!v || typeof v !== 'object') continue;
        const cur = local.languages[k];
        local.languages[k] = {
          score: Math.max(Number(v.score || 0), Number((cur && cur.score) || 0)),
          plays: Math.max(Number(v.plays || 0), Number((cur && cur.plays) || 0)),
          lastAt: Math.max(Number(v.lastAt || 0), Number((cur && cur.lastAt) || 0)),
        };
      }
    }
    if (remote.songs && typeof remote.songs === 'object') {
      for (const [k, v] of Object.entries(remote.songs)) {
        if (!v || typeof v !== 'object') continue;
        const cur = local.songs[k];
        if (!cur) local.songs[k] = v;
        else if ((v.lastAt || 0) >= (cur.lastAt || 0)) {
          local.songs[k] = {
            ...cur,
            ...v,
            plays: Math.max(cur.plays || 0, v.plays || 0),
            completes: Math.max(cur.completes || 0, v.completes || 0),
            skips: Math.max(cur.skips || 0, v.skips || 0),
            liked: !!(cur.liked || v.liked),
            score: Math.max(cur.score || 0, v.score || 0),
          };
        }
      }
    }
    local.totalPlays = Math.max(local.totalPlays || 0, Number(remote.totalPlays || 0));
    local.totalCompletes = Math.max(local.totalCompletes || 0, Number(remote.totalCompletes || 0));
    local.totalSkips = Math.max(local.totalSkips || 0, Number(remote.totalSkips || 0));
    this._persist(true);
  }

  reset() {
    this.data = emptyState();
    this._persist(true);
  }
}
