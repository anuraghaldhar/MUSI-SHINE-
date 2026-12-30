import { shuffleInPlace } from './utils.js?v=14';
import { resolveStream } from './library.js?v=33';

const DUR_KEY = 'ms.durations.v1';

/**
 * MusiShine Player v14
 * Features: smooth audio fade transitions, smart autoplay 'nearend' hook,
 * full queue management (append, playNext, remove, reorder, clear),
 * playback speed, and MediaSession integration.
 */
export class Player extends EventTarget {
  constructor(audio, { fadeMs = 280, crossfade = true } = {}) {
    super();
    this.audio = audio;
    this.audio.preload = 'metadata';

    this._watchVisibility();
    this.tracks = [];
    this.currentTrack = null;
    this.index = -1;
    this.order = [];
    this.pos = 0;
    this.shuffle = false;
    this.repeat = 'off';         // 'all' | 'one' | 'off' (off allows smart autoplay!)
    this.autoplay = true;
    this.crossfade = crossfade;
    this.fadeMs = fadeMs;
    this.targetVol = 1;
    this._fadeRaf = 0;
    this.speed = 1;
    this.intent = false;
    this.failStreak = 0;
    this._hls = null;
    this._token = 0;
    this._active = false;
    this._ready = false;
    this._nearEndFiredFor = '';
    this.durations = this._loadDurations();

    this._wire();
  }

  /* ---------------- library / queue ---------------- */
  setTracks(tracks) {
    const keepSrc = this.currentTrack ? this.currentTrack.src : null;
    this.tracks = tracks.slice();
    this.index = keepSrc ? this.tracks.findIndex((t) => t.src === keepSrc) : -1;
    if (this.index > -1) this.currentTrack = this.tracks[this.index];
    this._rebuildOrder();
    this._emit('tracks');
    if (!this.currentTrack && this.tracks.length) this.load(0, { play: false });
  }

  // one name per song, so other uploads or versions count as the same song
  _songKey(t) {
    return String(t.title || t.src).toLowerCase().replace(/\(.*?\)|\[.*?\]/g, '').split(' - ')[0].trim();
  }

  // rolling queue: drop repeats, then played songs from the front, then extra suggestions from the end
  trim(max = 10) {
    if (this.index < 0) return;
    const before = this.tracks.length;
    const seen = new Set([this._songKey(this.tracks[this.index])]);
    let list = this.tracks.filter((t, i) => {
      if (i <= this.index) return true;
      const key = this._songKey(t);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const drop = Math.min(Math.max(0, list.length - max), Math.max(0, this.index - 1));
    list = list.slice(drop);
    const index = this.index - drop;
    for (let i = list.length - 1; i > index && list.length > max; i--) if (list[i].autoQueued) list.splice(i, 1);
    if (list.length === before) return;
    this.tracks = list;
    this.index = index;
    this._rebuildOrder();
    this._emit('tracks');
  }

  appendTracks(newTracks) {
    if (!Array.isArray(newTracks) || !newTracks.length) return 0;
    const seen = new Set(this.tracks.map((t) => t.src));
    const names = new Set(this.tracks.map((t) => this._songKey(t)));
    let added = 0;
    for (const t of newTracks) {
      if (!t || !t.src || seen.has(t.src) || names.has(this._songKey(t))) continue;
      names.add(this._songKey(t));
      seen.add(t.src);
      const newIdx = this.tracks.length;
      this.tracks.push(t);
      this.order.push(newIdx);
      added++;
    }
    if (added > 0) this._emit('tracks');
    return added;
  }

  playNext(track) {
    if (!track || !track.src) return;
    if (!this.tracks.length) {
      this.setTracks([track]);
      return;
    }
    const existing = this.tracks.findIndex((t) => t.src === track.src);
    if (existing === this.index) return;
    if (existing > -1) this.tracks.splice(existing, 1);
    if (existing > -1 && existing < this.index) this.index--;
    const insertAt = Math.min(this.index + 1, this.tracks.length);
    this.tracks.splice(insertAt, 0, track);
    this._rebuildOrder();
    this._emit('tracks');
  }

  removeAt(idx) {
    if (idx < 0 || idx >= this.tracks.length) return;
    const wasCurrent = idx === this.index;
    this.tracks.splice(idx, 1);
    if (!this.tracks.length) {
      this._detach();
      this.currentTrack = null;
      this.index = -1;
      this.order = [];
      this.pos = 0;
      this._active = false;
      this._emit('tracks');
      this._emit('track');
      return;
    }
    if (idx < this.index) this.index--;
    if (wasCurrent) {
      const nextIdx = Math.min(idx, this.tracks.length - 1);
      this.index = nextIdx;
      this._rebuildOrder();
      this.load(nextIdx, { play: this.intent || !this.audio.paused });
    } else {
      this._rebuildOrder();
    }
    this._emit('tracks');
  }

  moveTrack(from, to) {
    if (from === to || from < 0 || to < 0 || from >= this.tracks.length || to >= this.tracks.length) return;
    const keepSrc = this.currentTrack ? this.currentTrack.src : null;
    const [item] = this.tracks.splice(from, 1);
    this.tracks.splice(to, 0, item);
    if (keepSrc) this.index = this.tracks.findIndex((t) => t.src === keepSrc);
    this._rebuildOrder();
    this._emit('tracks');
  }

  clearQueue({ keepCurrent = true } = {}) {
    if (keepCurrent && this.currentTrack) {
      this.tracks = [this.currentTrack];
      this.index = 0;
      this.order = [0];
      this.pos = 0;
    } else {
      this._detach();
      this.tracks = [];
      this.currentTrack = null;
      this.index = -1;
      this.order = [];
      this.pos = 0;
      this._active = false;
      this._emit('track');
    }
    this._emit('tracks');
  }

  get current() { return this.currentTrack; }
  get playing() { return !this.audio.paused; }
  get remainingCount() { return Math.max(0, this.order.length - 1 - this.pos); }

  durationOf(track) {
    if (this.currentTrack && track.src === this.currentTrack.src && Number.isFinite(this.audio.duration)) return this.audio.duration;
    return this.durations.get(track.src) || track.duration || 0;
  }

  /* ---------------- smooth fade helper ---------------- */
  _fadeTo(target, ms, done) {
    cancelAnimationFrame(this._fadeRaf);
    if (!this.crossfade || ms <= 0 || this.audio.muted || document.hidden) {
      this.audio.volume = Math.min(Math.max(target, 0), 1);
      if (done) done();
      return;
    }
    const from = this.audio.volume;
    const t0 = performance.now();
    const step = (now) => {
      const k = Math.min(1, (now - t0) / ms);
      const eased = k * (2 - k);
      this.audio.volume = Math.min(Math.max(from + (target - from) * eased, 0), 1);
      if (k < 1) {
        this._fadeRaf = requestAnimationFrame(step);
      } else if (done) {
        done();
      }
    };
    this._fadeRaf = requestAnimationFrame(step);
  }

  _watchVisibility() {
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden || this.audio.paused) return;
      cancelAnimationFrame(this._fadeRaf);
      this.audio.volume = this.targetVol;
    });
  }

  /* ---------------- transport ---------------- */
  load(index, { play = false } = {}) {
    const t = this.tracks[index];
    if (!t) return;
    if (play && this.currentTrack && !this.audio.paused && this.currentTrack.src !== t.src) {
      this._emit('skip', {
        track: this.currentTrack,
        elapsed: this.audio.currentTime || 0,
        duration: this.audio.duration || 0,
      });
    }
    this.index = index;
    this.currentTrack = t;
    this._nearEndFiredFor = '';
    if (this.shuffle) {
      const p = this.order.indexOf(index);
      this.pos = p > -1 ? p : 0;
    } else {
      this.pos = index;
    }
    this._emit('track');
    this._updateMediaSession();
    this.intent = !!play;
    this._attach(t);
  }

  async _attach(t) {
    const token = ++this._token;
    this._detach();
    this._active = true;
    this._ready = false;
    this._emit('buffering', true);

    let stream;
    try {
      try {
        stream = await resolveStream(t.trackId);
      } catch (e1) {
        if (/404/.test((e1 && e1.message) || '')) throw e1;
        await new Promise((r) => setTimeout(r, 2000));
        if (token !== this._token) return;
        stream = await resolveStream(t.trackId);
      }
    } catch (err) {
      if (token === this._token) this._onError(`stream api: ${(err && err.message) || 'failed'}`);
      return;
    }
    if (token !== this._token) return;

    if (stream.directUrl) {
      this.audio.src = stream.directUrl;
      this.audio.playbackRate = this.speed;
      this._ready = true;
      if (this.intent) this._play();
      return;
    }

    const sources = [];
    if (stream.segments.length) sources.push({ name: 'segments', url: this._playlistFromSegments(stream.segments) });
    sources.push({ name: 'master', url: stream.hlsUrl });
    this._tryHls(token, sources, [], stream.hlsUrl);
  }

  _peekNext() {
    const npos = this.pos + 1;
    if (npos >= this.order.length) return null;
    return this.tracks[this.order[npos]] || null;
  }

  _playlistFromSegments(segs) {
    const sec = (s) => (Number(s.durationMs) || 6000) / 1000;
    const lines = ['#EXTM3U', '#EXT-X-VERSION:3', `#EXT-X-TARGETDURATION:${Math.ceil(Math.max(...segs.map(sec)))}`, '#EXT-X-MEDIA-SEQUENCE:0', '#EXT-X-PLAYLIST-TYPE:VOD'];
    for (const s of segs) lines.push(`#EXTINF:${sec(s).toFixed(3)},`, s.url);
    lines.push('#EXT-X-ENDLIST');
    if (this._blobUrl) URL.revokeObjectURL(this._blobUrl);
    this._blobUrl = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'application/vnd.apple.mpegurl' }));
    return this._blobUrl;
  }

  _tryHls(token, sources, errors, masterUrl) {
    if (token !== this._token) return;
    const src = sources.shift();
    if (!src) { this._onError(errors.join(' | ') || 'no stream'); return; }
    const Hls = window.Hls;
    if (Hls && Hls.isSupported()) {
      if (this._hls) { try { this._hls.destroy(); } catch { /* ignore */ } this._hls = null; }
      const hls = new Hls({ enableWorker: true, startFragPrefetch: true, maxBufferLength: 20, manifestLoadingMaxRetry: 1, fragLoadingMaxRetry: 3 });
      this._hls = hls;
      let recovered = 0;
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        if (token !== this._token) return;
        this.audio.playbackRate = this.speed;
        this._ready = true;
        if (this.intent) this._play();
      });
      hls.on(Hls.Events.ERROR, (_e, data) => {
        if (token !== this._token || !data || !data.fatal) return;
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && recovered < 2) {
          recovered++;
          try { hls.recoverMediaError(); return; } catch { /* fall through */ }
        }
        const code = data.response && data.response.code ? ` ${data.response.code}` : '';
        errors.push(`${src.name}: ${data.type || 'error'}/${data.details || 'fatal'}${code}`);
        this._tryHls(token, sources, errors, masterUrl);
      });
      hls.loadSource(src.url);
      hls.attachMedia(this.audio);
    } else if (this.audio.canPlayType('application/vnd.apple.mpegurl')) {
      this.audio.src = masterUrl;
      this.audio.playbackRate = this.speed;
      this._ready = true;
      if (this.intent) this._play();
    } else {
      this._onError('this browser cannot play HLS');
    }
  }

  _detach() {
    cancelAnimationFrame(this._fadeRaf);
    if (this._hls) {
      try { this._hls.destroy(); } catch { /* ignore */ }
      this._hls = null;
    }
    this.audio.removeAttribute('src');
    try { this.audio.load(); } catch { /* ignore */ }
  }

  playIndex(index) {
    if (index === this.index && this._active) { this.toggle(); return; }
    this.failStreak = 0;
    if (this.crossfade && !this.audio.paused) {
      this._fadeTo(0, Math.min(180, this.fadeMs), () => {
        this.audio.volume = this.targetVol;
        this.load(index, { play: true });
      });
    } else {
      this.load(index, { play: true });
    }
  }

  toggle() {
    if (!this.tracks.length) { this._emit('empty'); return; }
    if (!this.currentTrack) {
      this.load(this.shuffle ? this.order[0] : 0, { play: true });
      return;
    }
    if (this.audio.paused) { this.failStreak = 0; this._play(); } else this.pause();
  }

  pause() {
    this.intent = false;
    if (this.crossfade && !this.audio.paused && !this.audio.muted) {
      this._fadeTo(0, Math.min(180, this.fadeMs), () => {
        this.audio.pause();
        this.audio.volume = this.targetVol;
      });
    } else {
      this.audio.pause();
    }
  }

  next({ auto = false } = {}) {
    if (!this.tracks.length) return;
    if (auto && this.repeat === 'one') {
      this.audio.currentTime = 0;
      this._play();
      return;
    }
    let npos = this.pos + 1;
    if (npos >= this.order.length) {
      if (auto && this.autoplay) {
        this._emit('needautoplay', this.currentTrack);
        return;
      }
      if (auto && this.repeat === 'off') {
        this.intent = false;
        this.audio.pause();
        this.audio.currentTime = 0;
        this._emit('ended-all');
        this._emit('state');
        return;
      }
      if (this.shuffle) this._reshuffle();
      npos = 0;
    }
    this._goto(npos, true);
  }

  prev() {
    if (!this.tracks.length) return;
    if (this.audio.currentTime > 3) { this.audio.currentTime = 0; return; }
    let ppos = this.pos - 1;
    if (ppos < 0) ppos = this.order.length - 1;
    this._goto(ppos, this.intent || !this.audio.paused);
  }

  seek(fraction) {
    const d = this.audio.duration;
    if (Number.isFinite(d) && d > 0) this.audio.currentTime = Math.min(Math.max(fraction, 0), 1) * d;
  }

  seekBy(seconds) {
    const d = this.audio.duration;
    if (!Number.isFinite(d)) return;
    this.audio.currentTime = Math.min(Math.max(this.audio.currentTime + seconds, 0), d);
  }

  setVolume(v) {
    v = Math.min(Math.max(v, 0), 1);
    this.targetVol = v;
    cancelAnimationFrame(this._fadeRaf);
    this.audio.volume = v;
    this._emit('volume');
  }

  setSpeed(s) {
    const v = Math.min(Math.max(Number(s) || 1, 0.5), 2);
    this.speed = v;
    this.audio.playbackRate = v;
    this._emit('speed', v);
  }

  setShuffle(on) {
    this.shuffle = !!on;
    this._rebuildOrder();
    this._emit('mode');
  }

  setAutoplay(on) {
    this.autoplay = !!on;
    this._emit('mode');
  }

  cycleRepeat() {
    this.repeat = this.repeat === 'off' ? 'all' : this.repeat === 'all' ? 'one' : 'off';
    this._emit('mode');
  }

  /* ---------------- internals ---------------- */
  _goto(pos, play) {
    this.pos = pos;
    this.load(this.order[pos], { play });
  }

  _rebuildOrder() {
    const n = this.tracks.length;
    if (this.shuffle) {
      const rest = shuffleInPlace(Array.from({ length: n }, (_, i) => i).filter((i) => i !== this.index));
      this.order = this.index > -1 ? [this.index, ...rest] : rest;
      this.pos = this.index > -1 ? 0 : 0;
    } else {
      this.order = Array.from({ length: n }, (_, i) => i);
      this.pos = Math.max(0, this.index);
    }
  }

  _reshuffle() {
    const last = this.order[this.order.length - 1];
    shuffleInPlace(this.order);
    if (this.order.length > 1 && this.order[0] === last) {
      const j = 1 + Math.floor(Math.random() * (this.order.length - 1));
      [this.order[0], this.order[j]] = [this.order[j], this.order[0]];
    }
  }

  _play() {
    this.intent = true;
    if (!this._ready) return;
    if (this.crossfade && !this.audio.muted && !document.hidden) this.audio.volume = 0.05;
    const p = this.audio.play();
    if (p && p.then) {
      p.then(() => {
        if (this.crossfade && !this.audio.muted) this._fadeTo(this.targetVol, this.fadeMs);
      }).catch((err) => {
        this.audio.volume = this.targetVol;
        if (!err) return;
        if (err.name === 'AbortError') return;
        if (err.name === 'NotAllowedError') { this.intent = false; this._emit('blocked'); return; }
        this._onError();
      });
    }
  }

  _wire() {
    const a = this.audio;
    a.addEventListener('play', () => this._emit('state'));
    a.addEventListener('pause', () => this._emit('state'));
    a.addEventListener('playing', () => {
      this.failStreak = 0;
      this._emit('buffering', false);
      this._emit('state');
      const upNext = this._peekNext();
      if (upNext && upNext.trackId) resolveStream(upNext.trackId).catch(() => {});
    });
    a.addEventListener('waiting', () => this._emit('buffering', true));
    a.addEventListener('canplay', () => this._emit('buffering', false));
    a.addEventListener('timeupdate', () => {
      this._emit('time');
      // Proactive smart autoplay prefetch when track is near end & queue is running low
      const d = a.duration;
      if (
        this.autoplay &&
        this.currentTrack &&
        Number.isFinite(d) && d > 25 &&
        d - a.currentTime < 18 &&
        this.remainingCount <= 1 &&
        this._nearEndFiredFor !== this.currentTrack.src
      ) {
        this._nearEndFiredFor = this.currentTrack.src;
        this._emit('nearend', this.currentTrack);
      }
    });
    a.addEventListener('seeked', () => this._emit('time'));
    a.addEventListener('ended', () => {
      if (this.currentTrack) this._emit('completed', this.currentTrack);
      this.next({ auto: true });
    });
    a.addEventListener('error', () => this._onError());
    a.addEventListener('durationchange', () => {
      if (this.currentTrack && Number.isFinite(a.duration) && a.duration > 0) {
        this.durations.set(this.currentTrack.src, Math.round(a.duration));
        this._saveDurationsSoon();
      }
      this._emit('duration');
    });
    a.addEventListener('volumechange', () => this._emit('volume'));
  }

  _onError(reason = '') {
    const t = this.currentTrack;
    if (!t || !this._active) return;
    t.broken = true;
    t.reason = reason || (this.audio.error ? `audio error ${this.audio.error.code}` : 'unknown');
    console.warn('[player] cannot play', t.title, '->', t.reason);
    this._emit('trackerror', t);
    this.failStreak++;
    const limit = Math.min(this.tracks.length, 3);
    if (this.intent && this.tracks.length > 1 && this.failStreak < limit) {
      clearTimeout(this._skipTimer);
      this._skipTimer = setTimeout(() => this.next({ auto: false }), 1200);
    } else {
      this.intent = false;
      this._emit('state');
    }
  }

  _loadDurations() {
    try {
      const raw = JSON.parse(localStorage.getItem(DUR_KEY) || '{}');
      return new Map(Object.entries(raw));
    } catch { return new Map(); }
  }

  _saveDurationsSoon() {
    clearTimeout(this._durTimer);
    this._durTimer = setTimeout(() => {
      try {
        let entries = [...this.durations.entries()];
        if (entries.length > 6000) entries = entries.slice(-6000);
        localStorage.setItem(DUR_KEY, JSON.stringify(Object.fromEntries(entries)));
      } catch { /* ignore */ }
    }, 1500);
  }

  _updateMediaSession() {
    if (!('mediaSession' in navigator) || !this.currentTrack) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: this.currentTrack.title,
        artist: this.currentTrack.group || 'MusiShine',
        album: 'MusiShine',
        artwork: [this.currentTrack.artwork
          ? { src: this.currentTrack.artwork }
          : { src: new URL('assets/img/logo.png', location.href).href, sizes: '256x256', type: 'image/png' }],
      });
      if (!this._msBound) {
        this._msBound = true;
        const set = (name, fn) => { try { navigator.mediaSession.setActionHandler(name, fn); } catch {} };
        set('play', () => this.toggle());
        set('pause', () => this.pause());
        set('previoustrack', () => this.prev());
        set('nexttrack', () => this.next());
        set('seekto', (d) => { if (d && Number.isFinite(d.seekTime)) this.audio.currentTime = d.seekTime; });
      }
    } catch { /* optional */ }
  }

  _emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }
}
