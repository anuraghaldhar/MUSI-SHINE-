import { shuffleInPlace, clamp } from './utils.js?v=20';
import { resolveStream } from './library.js?v=20';

const DUR_KEY = 'ms.durations.v1';

/**
 * MusiShine v2 Dual-Deck Music Player.
 * - True equal-power smooth crossfade between songs (auto at track end + silky short fade on manual skip).
 * - Seamless unified support for Browser, PWA, Capacitor Android APK (native-media.js),
 *   and WebToNative (window.WTN.MediaPlayer).
 * - Smart Autoplay Radio events (`needradio`) + queue mutations (`enqueueNext`, `enqueueEnd`,
 *   `appendRadioTracks`, `removeAt`, `moveInQueue`, `clearQueue`).
 * - Taste signals (`engaged` at 20s, `complete` at 75%, `skip` on early switch).
 */
export class Player extends EventTarget {
  constructor(primaryAudio, { crossfadeSec = 3, autoplay = true } = {}) {
    super();
    this._decks = [primaryAudio || new Audio(), new Audio()];
    this._decks.forEach((d) => { d.preload = 'metadata'; d.playsInline = true; });
    this._activeIdx = 0;
    this._fadeRaf = 0;
    this._fadingDeck = null;
    this._crossfading = false;
    this._hlsMap = new WeakMap();
    this._blobUrls = [];

    this.tracks = [];
    this.currentTrack = null;
    this.index = -1;
    this.order = [];
    this.pos = 0;
    this.shuffle = false;
    this.repeat = 'all';         // 'all' | 'one' | 'off'
    this.autoplay = !!autoplay;
    this.crossfadeSec = clamp(Number(crossfadeSec) || 0, 0, 10);
    this.userVolume = 1;
    this.muted = false;
    this.intent = false;
    this.failStreak = 0;
    this._token = 0;
    this._active = false;
    this._ready = false;
    this._nativeUrl = '';
    this._nativeSession = '';
    this._nativeOn = false;
    this._engagedFired = false;
    this._completeFired = false;
    this._lastPlayStartedAt = 0;
    this._prefetchedId = '';
    this._crossfadeStartedFor = '';
    this.durations = this._loadDurations();

    this._decks.forEach((d) => this._wireDeck(d));
    this._applyGain(this._deck, 1);
  }

  get audio() { return this._deck; }
  get _deck() { return this._decks[this._activeIdx]; }
  get _spareDeck() { return this._decks[1 - this._activeIdx]; }
  get current() { return this.currentTrack; }
  get playing() { return !this._deck.paused; }
  get nativeOut() { return !!this._nativeOn; }

  /* ---------------- settings ---------------- */
  setCrossfade(sec) {
    this.crossfadeSec = clamp(Number(sec) || 0, 0, 10);
    this._emit('mode');
  }

  setAutoplay(on) {
    this.autoplay = !!on;
    this._emit('mode');
    if (this.autoplay) this._maybeRequestRadio();
  }

  setVolume(v) {
    this.userVolume = clamp(Number(v), 0, 1);
    if (this.userVolume > 0 && this.muted && !this._nativeOn) this.muted = false;
    this._applyGain(this._deck, 1);
    this._emit('volume');
  }

  setMuted(m) {
    if (this._nativeOn) return;
    this.muted = !!m;
    this._applyGain(this._deck, 1);
    this._emit('volume');
  }

  /* ---------------- library & queue ---------------- */
  setTracks(tracks, { keepCurrent = true } = {}) {
    const keepSrc = keepCurrent && this.currentTrack ? this.currentTrack.src : null;
    this.tracks = Array.isArray(tracks) ? tracks.slice() : [];
    this.index = keepSrc ? this.tracks.findIndex((t) => t.src === keepSrc) : -1;
    if (this.index > -1) this.currentTrack = this.tracks[this.index];
    this._rebuildOrder();
    this._emit('tracks');
    this._emit('queue');
    this._maybeRequestRadio();
  }

  enqueueNext(track) {
    if (!track || !track.src) return false;
    const item = { ...track, queued: true, auto: false };
    if (!this.tracks.length) {
      this.tracks = [item];
      this._rebuildOrder();
      this._emit('queue');
      this.load(0, { play: true });
      return true;
    }
    const existingIdx = this.tracks.findIndex((t) => t.src === item.src);
    if (existingIdx > -1 && existingIdx === this.index) return false;
    if (existingIdx > -1) {
      this._removeIndexOnly(existingIdx);
    }
    const insertAt = Math.max(0, Math.min(this.index + 1, this.tracks.length));
    this.tracks.splice(insertAt, 0, item);
    // update order map to keep current position and put insertAt right after pos
    this.order = this.order.map((idx) => (idx >= insertAt ? idx + 1 : idx));
    const afterPos = this.index === -1 ? 0 : Math.min(this.pos + 1, this.order.length);
    this.order.splice(afterPos, 0, insertAt);
    if (this.index >= insertAt) this.index += 1;
    this._emit('queue');
    return true;
  }

  enqueueEnd(track) {
    if (!track || !track.src) return false;
    const item = { ...track, queued: true, auto: false };
    if (!this.tracks.length) {
      this.tracks = [item];
      this._rebuildOrder();
      this._emit('queue');
      this.load(0, { play: true });
      return true;
    }
    if (this.tracks.some((t) => t.src === item.src)) return false;
    const idx = this.tracks.length;
    this.tracks.push(item);
    // insert before trailing auto-radio tracks if any, so user picks come first
    let insPos = this.order.length;
    for (let p = this.pos + 1; p < this.order.length; p++) {
      if (this.tracks[this.order[p]] && this.tracks[this.order[p]].auto) { insPos = p; break; }
    }
    this.order.splice(insPos, 0, idx);
    this._emit('queue');
    return true;
  }

  appendRadioTracks(candidates) {
    if (!Array.isArray(candidates) || !candidates.length) return 0;
    const seen = new Set(this.tracks.map((t) => t.src));
    let added = 0;
    for (const raw of candidates) {
      if (!raw || !raw.src || seen.has(raw.src)) continue;
      seen.add(raw.src);
      const idx = this.tracks.length;
      this.tracks.push({ ...raw, auto: true, queued: false });
      this.order.push(idx);
      added++;
    }
    if (added) this._emit('queue');
    return added;
  }

  clearAutoTracks() {
    if (!this.tracks.length) return;
    const curSrc = this.currentTrack ? this.currentTrack.src : null;
    this.tracks = this.tracks.filter((t) => !t.auto || t.src === curSrc);
    this.index = curSrc ? this.tracks.findIndex((t) => t.src === curSrc) : -1;
    this._rebuildOrder();
    this._emit('queue');
  }

  removeAt(orderPos) {
    if (orderPos < 0 || orderPos >= this.order.length) return false;
    const trackIdx = this.order[orderPos];
    if (trackIdx === this.index) return false; // keep currently playing track
    this._removeIndexOnly(trackIdx);
    this._emit('queue');
    return true;
  }

  moveInQueue(fromOrderPos, toOrderPos) {
    if (
      fromOrderPos <= this.pos ||
      toOrderPos <= this.pos ||
      fromOrderPos >= this.order.length ||
      toOrderPos >= this.order.length ||
      fromOrderPos === toOrderPos
    ) return false;
    const [moved] = this.order.splice(fromOrderPos, 1);
    this.order.splice(toOrderPos, 0, moved);
    this._emit('queue');
    return true;
  }

  clearUpcoming() {
    if (!this.currentTrack) {
      this.tracks = [];
      this.order = [];
      this.index = -1;
      this.pos = 0;
      this._emit('queue');
      return;
    }
    const cur = this.tracks[this.index];
    this.tracks = cur ? [cur] : [];
    this.index = cur ? 0 : -1;
    this.order = cur ? [0] : [];
    this.pos = 0;
    this._emit('queue');
  }

  _removeIndexOnly(trackIdx) {
    this.tracks.splice(trackIdx, 1);
    this.order = this.order
      .filter((i) => i !== trackIdx)
      .map((i) => (i > trackIdx ? i - 1 : i));
    if (this.index > trackIdx) this.index -= 1;
    this.pos = Math.max(0, this.order.indexOf(this.index));
  }

  getUpcoming() {
    const out = [];
    const startPos = this.index === -1 ? 0 : this.pos + 1;
    for (let p = startPos; p < this.order.length; p++) {
      const t = this.tracks[this.order[p]];
      if (t) out.push({ track: t, orderPos: p, trackIdx: this.order[p] });
    }
    return out;
  }

  durationOf(track) {
    if (!track) return 0;
    if (this.currentTrack && track.src === this.currentTrack.src && Number.isFinite(this._deck.duration)) {
      return this._deck.duration;
    }
    return this.durations.get(track.src) || track.duration || 0;
  }

  /* ---------------- transport ---------------- */
  load(index, { play = false, crossfade = false, fadeMs = 0 } = {}) {
    const t = this.tracks[index];
    if (!t) return;

    // Report early skip on outgoing song (for taste learning)
    const prev = this.currentTrack;
    const prevElapsed = this._deck.currentTime || 0;
    if (prev && prev.src !== t.src && this._active && prevElapsed > 1.2 && !this._engagedFired && !this._completeFired && play) {
      this._emit('skip', { track: prev, elapsed: prevElapsed });
    }

    const hadPlaying = !this._deck.paused && !!prev && !this._nativeOn;
    const useFade = hadPlaying && play && !this._nativeOn && (crossfade || fadeMs > 0);
    const dur = crossfade ? Math.max(1200, this.crossfadeSec * 1000) : (fadeMs || 0);

    this.index = index;
    this.currentTrack = t;
    if (this.shuffle) {
      const p = this.order.indexOf(index);
      this.pos = p > -1 ? p : 0;
    } else {
      const p = this.order.indexOf(index);
      this.pos = p > -1 ? p : index;
    }
    this._engagedFired = false;
    this._completeFired = false;
    this._crossfadeStartedFor = '';
    this._prefetchedId = '';
    this.intent = !!play;

    this._emit('track');
    this._emit('queue');
    this._updateMediaSession();
    this._maybeRequestRadio();

    if (useFade) {
      this._crossfadeTo(t, dur, play);
    } else {
      this._cancelFades(true);
      this._attach(this._deck, t, { token: ++this._token, fadeInMs: play && !this._nativeOn && this.crossfadeSec > 0 ? 180 : 0 });
    }
  }

  _crossfadeTo(t, durMs, shouldPlay) {
    this._cancelFades(false);
    const token = ++this._token;
    const outgoing = this._deck;
    const incoming = this._spareDeck;
    this._activeIdx = 1 - this._activeIdx;
    this._fadingDeck = outgoing;
    this._crossfading = true;

    this._detachDeck(incoming);
    this._applyGain(incoming, 0);
    this._attach(incoming, t, {
      token,
      crossfadeFrom: outgoing,
      crossfadeMs: durMs,
      shouldPlay,
    });
  }

  async _attach(deck, t, { token, crossfadeFrom = null, crossfadeMs = 0, fadeInMs = 0 } = {}) {
    if (!crossfadeFrom) this._detachDeck(deck);
    this._active = true;
    this._ready = false;
    this._emit('buffering', true);

    let stream;
    try {
      try {
        stream = await resolveStream(t.trackId);
      } catch (e1) {
        if (/404/.test((e1 && e1.message) || '')) throw e1;
        await new Promise((r) => setTimeout(r, 1500));
        if (token !== this._token) return;
        stream = await resolveStream(t.trackId);
      }
    } catch (err) {
      if (token === this._token) {
        this._cancelFades(true);
        this._onError(`stream api: ${(err && err.message) || 'failed'}`);
      }
      return;
    }
    if (token !== this._token) return;

    this._nativeUrl = stream.directUrl || stream.hlsUrl || '';

    const onReady = () => {
      if (token !== this._token) return;
      this._ready = true;
      if (this.intent) {
        if (crossfadeFrom && crossfadeMs > 0 && !this._nativeOn) {
          this._playDeck(deck, () => this._runCrossfade(crossfadeFrom, deck, crossfadeMs, token));
        } else if (fadeInMs > 0 && !this._nativeOn) {
          this._applyGain(deck, 0);
          this._playDeck(deck, () => this._fadeIn(deck, fadeInMs, token));
        } else {
          this._applyGain(deck, 1);
          this._playDeck(deck);
        }
      }
    };

    if (stream.directUrl) {
      deck.src = stream.directUrl;
      onReady();
      return;
    }

    const sources = [];
    if (stream.segments && stream.segments.length) {
      sources.push({ name: 'segments', url: this._playlistFromSegments(stream.segments) });
    }
    sources.push({ name: 'master', url: stream.hlsUrl });
    this._tryHls(deck, token, sources, [], stream.hlsUrl, onReady);
  }

  _runCrossfade(outgoing, incoming, durMs, token) {
    if (token !== this._token) return;
    const start = performance.now();
    const step = (now) => {
      if (token !== this._token) return;
      const p = clamp((now - start) / durMs, 0, 1);
      // Equal-power crossfade curve for perceptually smooth loudness transition
      const outGain = Math.cos(p * Math.PI * 0.5);
      const inGain = Math.sin(p * Math.PI * 0.5);
      this._applyGain(outgoing, outGain);
      this._applyGain(incoming, inGain);
      if (p < 1) {
        this._fadeRaf = requestAnimationFrame(step);
      } else {
        this._detachDeck(outgoing);
        this._applyGain(incoming, 1);
        this._fadingDeck = null;
        this._crossfading = false;
        this._fadeRaf = 0;
      }
    };
    this._fadeRaf = requestAnimationFrame(step);
  }

  _fadeIn(deck, durMs, token) {
    const start = performance.now();
    const step = (now) => {
      if (token !== this._token || deck !== this._deck) return;
      const p = clamp((now - start) / durMs, 0, 1);
      this._applyGain(deck, p);
      if (p < 1) this._fadeRaf = requestAnimationFrame(step);
      else this._fadeRaf = 0;
    };
    this._fadeRaf = requestAnimationFrame(step);
  }

  _cancelFades(stopSpare) {
    if (this._fadeRaf) {
      cancelAnimationFrame(this._fadeRaf);
      this._fadeRaf = 0;
    }
    if (this._fadingDeck) {
      this._detachDeck(this._fadingDeck);
      this._fadingDeck = null;
    }
    if (stopSpare) {
      this._detachDeck(this._spareDeck);
    }
    this._crossfading = false;
    this._applyGain(this._deck, 1);
  }

  _applyGain(deck, gain) {
    if (!deck) return;
    if (this._nativeOn && deck === this._deck) {
      deck.muted = true;
      return;
    }
    try {
      deck.muted = this.muted;
      deck.volume = clamp(this.userVolume * clamp(gain, 0, 1), 0, 1);
    } catch { /* iOS Safari read-only volume */ }
  }

  _playlistFromSegments(segs) {
    const sec = (s) => (Number(s.durationMs) || 6000) / 1000;
    const lines = [
      '#EXTM3U', '#EXT-X-VERSION:3',
      `#EXT-X-TARGETDURATION:${Math.ceil(Math.max(...segs.map(sec)))}`,
      '#EXT-X-MEDIA-SEQUENCE:0', '#EXT-X-PLAYLIST-TYPE:VOD',
    ];
    for (const s of segs) lines.push(`#EXTINF:${sec(s).toFixed(3)},`, s.url);
    lines.push('#EXT-X-ENDLIST');
    while (this._blobUrls.length > 2) URL.revokeObjectURL(this._blobUrls.shift());
    const u = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'application/vnd.apple.mpegurl' }));
    this._blobUrls.push(u);
    return u;
  }

  _tryHls(deck, token, sources, errors, masterUrl, onReady) {
    if (token !== this._token) return;
    const src = sources.shift();
    if (!src) { this._onError(errors.join(' | ') || 'no stream'); return; }
    const Hls = window.Hls;
    if (Hls && Hls.isSupported()) {
      const old = this._hlsMap.get(deck);
      if (old) { try { old.destroy(); } catch { /* ignore */ } }
      const hls = new Hls({ enableWorker: true, startFragPrefetch: true, maxBufferLength: 20, manifestLoadingMaxRetry: 1, fragLoadingMaxRetry: 3 });
      this._hlsMap.set(deck, hls);
      let recovered = 0;
      hls.on(Hls.Events.MANIFEST_PARSED, () => onReady());
      hls.on(Hls.Events.ERROR, (_e, data) => {
        if (token !== this._token || !data || !data.fatal) return;
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && recovered < 2) {
          recovered++;
          try { hls.recoverMediaError(); return; } catch { /* fall through */ }
        }
        const code = data.response && data.response.code ? ` ${data.response.code}` : '';
        errors.push(`${src.name}: ${data.type || 'error'}/${data.details || 'fatal'}${code}`);
        this._tryHls(deck, token, sources, errors, masterUrl, onReady);
      });
      hls.loadSource(src.url);
      hls.attachMedia(deck);
    } else if (deck.canPlayType('application/vnd.apple.mpegurl')) {
      deck.src = masterUrl;
      onReady();
    } else {
      this._onError('this browser cannot play HLS');
    }
  }

  _detachDeck(deck) {
    if (!deck) return;
    const h = this._hlsMap.get(deck);
    if (h) {
      try { h.destroy(); } catch { /* ignore */ }
      this._hlsMap.delete(deck);
    }
    try { deck.pause(); } catch { /* ignore */ }
    deck.removeAttribute('src');
    try { deck.load(); } catch { /* ignore */ }
  }

  playIndex(index) {
    if (index === this.index && this._active) { this.toggle(); return; }
    this.failStreak = 0;
    this.load(index, { play: true, fadeMs: this.crossfadeSec > 0 ? 320 : 0 });
  }

  toggle() {
    if (!this.tracks.length) { this._emit('empty'); return; }
    if (!this.currentTrack) {
      this.load(this.shuffle ? this.order[0] : 0, { play: true });
      return;
    }
    if (this._deck.paused) {
      this.failStreak = 0;
      this.intent = true;
      this._playDeck(this._deck);
    } else {
      this.pause();
    }
  }

  pause() {
    this.intent = false;
    this._cancelFades(true);
    this._deck.pause();
  }

  next({ auto = false, crossfade = false } = {}) {
    if (!this.tracks.length) return;
    if (auto && this.repeat === 'one') {
      this._deck.currentTime = 0;
      this._playDeck(this._deck);
      return;
    }
    let npos = this.pos + 1;
    if (npos >= this.order.length) {
      // If autoplay radio is on, try requesting more recommendations instead of abruptly ending
      if (auto && this.autoplay) {
        this._maybeRequestRadio(true);
      }
      if (auto && this.repeat === 'off' && !this.autoplay) {
        this.intent = false;
        this._cancelFades(true);
        this._deck.pause();
        this._deck.currentTime = 0;
        this._nativeStop();
        this._emit('ended-all');
        this._emit('state');
        return;
      }
      if (this.shuffle) this._reshuffle();
      npos = 0;
    }
    this._goto(npos, true, { crossfade, fadeMs: crossfade ? 0 : (this.crossfadeSec > 0 ? 320 : 0) });
  }

  prev() {
    if (!this.tracks.length) return;
    if (this._deck.currentTime > 3) { this._deck.currentTime = 0; return; }
    let ppos = this.pos - 1;
    if (ppos < 0) ppos = this.order.length - 1;
    this._goto(ppos, this.intent || !this._deck.paused, { fadeMs: this.crossfadeSec > 0 ? 320 : 0 });
  }

  seek(fraction) {
    const d = this._deck.duration;
    if (Number.isFinite(d) && d > 0) this._deck.currentTime = clamp(fraction, 0, 1) * d;
  }

  seekBy(seconds) {
    const d = this._deck.duration;
    if (!Number.isFinite(d)) return;
    this._deck.currentTime = clamp(this._deck.currentTime + seconds, 0, d);
  }

  setShuffle(on) {
    this.shuffle = !!on;
    this._rebuildOrder();
    this._emit('mode');
    this._emit('queue');
  }

  cycleRepeat() {
    this.repeat = this.repeat === 'all' ? 'one' : this.repeat === 'one' ? 'off' : 'all';
    this._emit('mode');
  }

  /* ---------------- internals ---------------- */
  _peekNext() {
    const npos = this.pos + 1;
    if (npos >= this.order.length) {
      if (this.repeat === 'all' && this.order.length > 1) return this.tracks[this.order[0]] || null;
      return null;
    }
    return this.tracks[this.order[npos]] || null;
  }

  _maybeRequestRadio(force = false) {
    if (!this.autoplay || !this.currentTrack || !this.currentTrack.trackId) return;
    const remaining = this.order.length - 1 - this.pos;
    if (force || remaining <= 3) {
      this._emit('needradio', { seed: this.currentTrack, remaining });
    }
  }

  _goto(pos, play, opts = {}) {
    this.pos = pos;
    this.load(this.order[pos], { play, ...opts });
  }

  _rebuildOrder() {
    const n = this.tracks.length;
    if (!n) { this.order = []; this.pos = 0; return; }
    if (this.shuffle) {
      const rest = shuffleInPlace(Array.from({ length: n }, (_, i) => i).filter((i) => i !== this.index));
      this.order = this.index > -1 ? [this.index, ...rest] : rest;
      this.pos = 0;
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

  _playDeck(deck, onSuccess) {
    this.intent = true;
    if (!this._ready) return;
    const p = deck.play();
    if (p && p.then) {
      p.then(() => { if (onSuccess) onSuccess(); }).catch((err) => {
        if (!err) return;
        if (err.name === 'AbortError') return;
        if (err.name === 'NotAllowedError') {
          this.intent = false;
          this._cancelFades(true);
          this._emit('blocked');
          return;
        }
        this._onError(err.message || 'play failed');
      });
    } else if (onSuccess) {
      onSuccess();
    }
  }

  _wireDeck(a) {
    a.addEventListener('play', () => {
      if (a !== this._deck) return;
      this._emit('state');
      this._syncMediaState();
    });
    a.addEventListener('pause', () => {
      if (a !== this._deck) return;
      this._emit('state');
      this._syncMediaState();
      if (!this._crossfading) this._nativePause();
    });
    a.addEventListener('ratechange', () => {
      if (a !== this._deck) return;
      this._syncMediaState();
    });
    a.addEventListener('playing', () => {
      if (a !== this._deck) return;
      this._nativeStart();
      this._updateMediaSession();
      this.failStreak = 0;
      this._lastPlayStartedAt = Date.now();
      this._emit('buffering', false);
      this._emit('state');
      const upNext = this._peekNext();
      if (upNext && upNext.trackId && this._prefetchedId !== upNext.trackId) {
        this._prefetchedId = upNext.trackId;
        resolveStream(upNext.trackId).catch(() => {});
      }
      this._maybeRequestRadio();
    });
    a.addEventListener('waiting', () => {
      if (a !== this._deck) return;
      this._emit('buffering', true);
    });
    a.addEventListener('canplay', () => {
      if (a !== this._deck) return;
      this._emit('buffering', false);
    });
    a.addEventListener('timeupdate', () => {
      if (a !== this._deck) return;
      const d = a.duration;
      const ct = a.currentTime || 0;
      this._emit('time');

      // Taste signals
      if (this.currentTrack && !this._engagedFired && ct >= 20) {
        this._engagedFired = true;
        this._emit('engaged', this.currentTrack);
      }
      if (this.currentTrack && !this._completeFired && Number.isFinite(d) && d > 15 && ct / d >= 0.75) {
        this._completeFired = true;
        this._emit('complete', this.currentTrack);
      }

      // Smooth dual-deck auto crossfade before track ends
      if (
        this.crossfadeSec >= 1 &&
        !this._nativeOn &&
        !this._crossfading &&
        this.repeat !== 'one' &&
        Number.isFinite(d) && d > this.crossfadeSec + 8 &&
        this.currentTrack && this._crossfadeStartedFor !== this.currentTrack.src
      ) {
        const rem = d - ct;
        if (rem <= this.crossfadeSec && rem > 0.4) {
          const next = this._peekNext();
          if (next) {
            this._crossfadeStartedFor = this.currentTrack.src;
            this.next({ auto: true, crossfade: true });
          }
        }
      }
    });
    a.addEventListener('seeked', () => {
      if (a !== this._deck) return;
      this._emit('time');
      this._syncMediaState();
    });
    a.addEventListener('ended', () => {
      if (a !== this._deck) return;
      this.next({ auto: true, crossfade: false });
    });
    a.addEventListener('error', () => {
      if (a !== this._deck) return;
      this._onError();
    });
    a.addEventListener('durationchange', () => {
      if (a !== this._deck) return;
      if (this.currentTrack && Number.isFinite(a.duration) && a.duration > 0) {
        this.durations.set(this.currentTrack.src, Math.round(a.duration));
        this._saveDurationsSoon();
      }
      this._emit('duration');
      this._syncMediaState();
    });
    a.addEventListener('volumechange', () => {
      if (a !== this._deck) return;
      this._emit('volume');
    });
  }

  _onError(reason = '') {
    const t = this.currentTrack;
    if (!t || !this._active) return;
    t.broken = true;
    t.reason = reason || (this._deck.error ? `audio error ${this._deck.error.code}` : 'unknown');
    console.warn('[player] cannot play', t.title, '->', t.reason);
    this._emit('trackerror', t);
    this.failStreak++;
    const limit = Math.min(this.tracks.length, 4);
    if (this.intent && this.tracks.length > 1 && this.failStreak < limit) {
      clearTimeout(this._skipTimer);
      this._skipTimer = setTimeout(() => this.next({ auto: false }), 1200);
    } else {
      this.intent = false;
      this._emit('state');
    }
  }

  /* ---------------- durations cache ---------------- */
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

  /* ---------------- WebToNative "Custom Media Player" (inside Android/iOS wrapper) ---------------- */
  _native() {
    const m = typeof window !== 'undefined' && window.WTN && window.WTN.MediaPlayer;
    return m && typeof m.playMedia === 'function' ? m : null;
  }

  _nativeStart() {
    const n = this._native(), t = this.currentTrack, url = this._nativeUrl;
    if (!n || !t || !url) return;
    try {
      const art = this._artworkList(t.artwork);
      const imageUrl = (art[art.length - 1] || {}).src;
      if (this._nativeSession && this._nativeSession !== url && n.stopMedia) n.stopMedia();
      n.playMedia({ url, imageUrl });
      this._nativeSession = url;
      this._nativeOn = true;
      this._deck.muted = true;
    } catch {
      this._nativeOn = false;
      this._deck.muted = this.muted;
    }
  }

  _nativePause() {
    const n = this._native();
    if (n && this._nativeOn && n.pauseMedia) { try { n.pauseMedia(); } catch { /* ignore */ } }
  }

  _nativeStop() {
    const n = this._native();
    if (n && this._nativeOn && n.stopMedia) { try { n.stopMedia(); } catch { /* ignore */ } }
    this._nativeSession = '';
  }

  /* ---------------- MediaSession (lock screen, notification shade, headsets, Capacitor) ---------------- */
  _artworkList(url) {
    const logo = new URL('assets/img/logo.png', location.href).href;
    if (!url) return [{ src: logo, sizes: '512x512', type: 'image/png' }];
    const m = /^(.*?)(\d{2,4}x\d{2,4})(\.(?:jpe?g|png|webp))$/i.exec(url);
    const type = /\.png$/i.test(url) ? 'image/png' : /\.webp$/i.test(url) ? 'image/webp' : 'image/jpeg';
    if (!m) return [{ src: url, sizes: '512x512', type }, { src: logo, sizes: '256x256', type: 'image/png' }];
    const mk = (n) => ({ src: `${m[1]}${n}x${n}${m[3]}`, sizes: `${n}x${n}`, type });
    return [mk(50), mk(150), mk(500)];
  }

  _updateMediaSession() {
    if (!('mediaSession' in navigator) || !this.currentTrack) return;
    const t = this.currentTrack;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: t.title || 'Unknown song',
        artist: t.group || 'MusiShine',
        album: t.album || 'MusiShine',
        artwork: this._artworkList(t.artwork),
      });
    } catch { /* optional */ }
    if (!this._msBound) {
      this._msBound = true;
      const set = (name, fn) => { try { navigator.mediaSession.setActionHandler(name, fn); } catch { /* ignore */ } };
      set('play', () => { this.failStreak = 0; this.intent = true; if (this._deck.paused) this._playDeck(this._deck); });
      set('pause', () => this.pause());
      set('stop', () => { this.pause(); this._deck.currentTime = 0; });
      set('previoustrack', () => this.prev());
      set('nexttrack', () => this.next());
      set('seekbackward', (d) => this.seekBy(-((d && d.seekOffset) || 10)));
      set('seekforward', (d) => this.seekBy((d && d.seekOffset) || 10));
      set('seekto', (d) => { if (d && Number.isFinite(d.seekTime)) this._deck.currentTime = d.seekTime; });
    }
    this._syncMediaState();
  }

  _syncMediaState() {
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.playbackState = this.currentTrack ? (this._deck.paused ? 'paused' : 'playing') : 'none';
      const d = this._deck.duration;
      if (Number.isFinite(d) && d > 0 && navigator.mediaSession.setPositionState) {
        navigator.mediaSession.setPositionState({
          duration: d,
          playbackRate: this._deck.playbackRate || 1,
          position: clamp(this._deck.currentTime || 0, 0, d),
        });
      }
    } catch { /* optional */ }
  }

  _emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }
}
