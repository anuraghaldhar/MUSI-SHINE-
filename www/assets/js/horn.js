/**
 * Train horn - a one-shot sound, fully separate from the music.
 * Playing it never pauses or restarts the music.
 *
 * While the horn is sounding, onLevel(0..1) is called every frame with its
 * live loudness so the title can move in sync with the sound.
 */
export class Horn {
  constructor({ src, volume = 1, onError = () => {}, onLevel = () => {} }) {
    this.src = src;
    this.volume = volume;
    this.onError = onError;
    this.onLevel = onLevel;
    this.active = [];       // { audio, analyser, data, t0 }
    this.warm = null;
    this.ctx = null;
    this.raf = 0;
  }

  /** start fetching the file early so the first honk is instant */
  preload() {
    if (this.warm) return;
    this.warm = new Audio(this.src);
    this.warm.preload = 'auto';
    this.warm.load();
  }

  play() {
    const a = new Audio(this.src);
    a.volume = this.volume;
    const item = { audio: a, analyser: null, data: null, t0: performance.now() };

    // live loudness meter (best effort - the horn still plays if this fails)
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) {
        if (!this.ctx) this.ctx = new AC();
        if (this.ctx.state !== 'running') this.ctx.resume().catch(() => {});
        const src = this.ctx.createMediaElementSource(a);
        const an = this.ctx.createAnalyser();
        an.fftSize = 512;
        an.smoothingTimeConstant = 0.35;
        src.connect(an);
        an.connect(this.ctx.destination);
        item.analyser = an;
        item.data = new Uint8Array(an.fftSize);
      }
    } catch { item.analyser = null; }

    const done = () => this._forget(item);
    a.addEventListener('ended', done, { once: true });
    a.addEventListener('error', () => { done(); this.onError(); }, { once: true });

    this.active.push(item);
    if (this.active.length > 4) {                 // button mashing: keep only the 4 newest honks
      const old = this.active.shift();
      old.audio.pause();
    }
    const p = a.play();
    if (p && p.catch) p.catch((err) => { done(); if (err && err.name !== 'AbortError') this.onError(err); });
    this._loop();
    return a;
  }

  _forget(item) {
    const i = this.active.indexOf(item);
    if (i > -1) this.active.splice(i, 1);
  }

  _loop() {
    if (this.raf) return;
    const tick = () => {
      if (!this.active.length) { this.raf = 0; this.onLevel(0); return; }
      let level = 0;
      const now = performance.now();
      for (const it of this.active) {
        let l = 0;
        if (it.analyser) {
          it.analyser.getByteTimeDomainData(it.data);
          let sum = 0;
          for (let i = 0; i < it.data.length; i++) { const v = (it.data[i] - 128) / 128; sum += v * v; }
          l = Math.min(1, Math.sqrt(sum / it.data.length) * 3.2);
        } else {
          // no analyser: approximate the horn's swell and fade
          const t = (now - it.t0) / 1000, d = it.audio.duration || 5;
          l = Math.max(0, Math.min(1, t / 0.4, (d - t) / (d * 0.5)));
        }
        if (l > level) level = l;
      }
      this.onLevel(level);
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }
}
