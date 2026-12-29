/**
 * Music loudness boost.
 * A plain <audio> element can't go above 100%, so the music is routed through
 * Web Audio with a little extra gain plus a limiter (keeps it from distorting).
 * Falls back silently to normal playback if Web Audio is unavailable.
 */
export class Boost {
  constructor(audio, gain = 1.5) {
    this.audio = audio;
    this.gain = gain;
    this.ctx = null;
    this.failed = false;
  }

  /** call from a user gesture (first tap / key) */
  enable() {
    if (this.failed || !(this.gain > 1)) return;   // gain 1 = off: keep plain playback
    if (this.ctx) { this.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) { this.failed = true; return; }
    try {
      const ctx = new AC();
      const src = ctx.createMediaElementSource(this.audio);
      const g = ctx.createGain();
      g.gain.value = this.gain;
      const lim = ctx.createDynamicsCompressor();   // acts as a limiter
      lim.threshold.value = -8;
      lim.knee.value = 6;
      lim.ratio.value = 14;
      lim.attack.value = 0.003;
      lim.release.value = 0.2;
      src.connect(g).connect(lim).connect(ctx.destination);
      this.ctx = ctx;
      this.resume();
    } catch {
      this.failed = true;
    }
  }

  resume() {
    if (this.ctx && this.ctx.state !== 'running') {
      const p = this.ctx.resume();
      if (p && p.catch) p.catch(() => {});
    }
  }
}
