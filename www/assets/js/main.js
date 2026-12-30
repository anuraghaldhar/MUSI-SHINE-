import { CONFIG } from './config.js?v=33';
import { $, fmtTime, prefersReducedMotion } from './utils.js?v=12';
import { loadLibrary, searchAll, openEntity, warmUp } from './library.js?v=44';
import { Player } from './player.js?v=44';
import { Boost } from './boost.js?v=12';
import { Horn } from './horn.js?v=12';
import { TrackList } from './tracklist.js?v=13';
import { Panels } from './panels.js?v=12';

const body = document.body;
const scene = $('scene');

/* ======================================================================
   Toast
   ====================================================================== */
const toastEl = $('toast');
let toastTimer = 0;
let toastSticky = false;
function toast(msg, { ms = 3200, sticky = false } = {}) {
  clearTimeout(toastTimer);
  toastSticky = sticky;
  toastEl.textContent = msg;
  toastEl.classList.add('is-on');
  if (!sticky) toastTimer = setTimeout(() => toastEl.classList.remove('is-on'), ms);
}
function hideStickyToast() {
  if (!toastSticky) return;
  toastSticky = false;
  toastEl.classList.remove('is-on');
}

/* ======================================================================
   Horn (separate sound) - its loudness drives the title animation
   ====================================================================== */
const titleEl = document.querySelector('.hero__title');
const reduceMotion = prefersReducedMotion();
function onHornLevel(level) {
  if (reduceMotion) return;
  if (level <= 0.001) {
    titleEl.style.setProperty('--b1', '0');
    titleEl.style.setProperty('--b2', '0');
    titleEl.style.setProperty('--glow', '0');
    return;
  }
  // loudness x a steady pulse = the words bounce on the beat of the horn
  const t = performance.now() / 1000;
  const pulse = (ph) => 0.35 + 0.65 * Math.pow(Math.abs(Math.sin(Math.PI * 2.4 * (t - ph))), 1.6);
  titleEl.style.setProperty('--b1', (level * pulse(0)).toFixed(3));
  titleEl.style.setProperty('--b2', (level * pulse(0.11)).toFixed(3));   // 2nd line a hair later = wave
  titleEl.style.setProperty('--glow', level.toFixed(3));
}

const horn = new Horn({
  src: CONFIG.hornSrc,
  volume: CONFIG.hornVolume,
  onError: () => toast('Horn sound not found. Add sounds/horn.mp3', { ms: 4500 }),
  onLevel: onHornLevel,
});

/* ======================================================================
   Player + library
   ====================================================================== */
const audio = new Audio();
const boost = new Boost(audio, CONFIG.musicBoost);
// Songs come from another website. Without hls.js the browser plays them natively (Safari/iOS) and the
// loudness boost would mute cross-origin audio, so the boost is only used together with hls.js.
if (!(window.Hls && window.Hls.isSupported())) boost.failed = true;
audio.addEventListener('play', () => boost.resume());

// Browsers only allow audio processing after a gesture - the first tap/click/key switches the boost on.
['pointerup', 'click', 'touchend', 'keydown'].forEach((ev) =>
  window.addEventListener(ev, () => { boost.enable(); horn.preload(); }, { capture: true, passive: true })
);
document.addEventListener('visibilitychange', () => { if (!document.hidden) boost.resume(); });

const player = new Player(audio);

const savedVol = parseFloat(localStorage.getItem('lpms.vol'));
const startVol = Number.isFinite(savedVol) ? savedVol : CONFIG.defaultMusicVolume;
audio.volume = Math.min(Math.max(startVol, 0), 1);

const el = {
  title: $('nowTitle'), sub: $('nowSub'),
  cur: $('timeCur'), dur: $('timeDur'), seek: $('seek'),
  play: $('playBtn'), playIcon: $('playIcon'),
  shuffle: $('shuffleBtn'), repeat: $('repeatBtn'), repeatIcon: $('repeatIcon'),
  vol: $('vol'), volBtn: $('volBtn'), volPop: $('volPop'), volRange: $('volRange'), volIcon: $('volIcon'),
  count: $('trackCount'),
};

const tracklist = new TrackList({
  player,
  list: $('list'), inner: $('listInner'), empty: $('listEmpty'),
  input: $('searchInput'), clear: $('searchClear'), meta: $('tracksMeta'),
  onSearch: (q, kind, o) => searchAll(kind || 'songs', q, o),
  onOpen: (item) => openEntity(item),
  tabs: $('searchTabs'), crumb: $('crumb'), crumbBack: $('crumbBack'), crumbTitle: $('crumbTitle'),
  onPick: () => { /* keep the panel open so you can keep browsing */ },
});

const panels = new Panels({
  scene,
  panels: {
    tracks: { el: $('panelTracks'), buttons: [$('navTracks'), $('queueBtn'), $('navSearch')] },
    about: { el: $('panelAbout'), buttons: [$('navAbout')] },
  },
  onOpen: {
    tracks: () => tracklist.onShow(),
    search: () => tracklist.focusSearch(),
  },
});

/* ---------- nav ---------- */
$('navTracks').addEventListener('click', () => panels.toggle('tracks'));
$('navAbout').addEventListener('click', () => panels.toggle('about'));
$('navSearch').addEventListener('click', () => panels.open('tracks', { focusSearch: true }));
$('queueBtn').addEventListener('click', () => panels.toggle('tracks'));
$('artBtn').addEventListener('click', () => panels.open('tracks'));
$('brandHome').addEventListener('click', (e) => { e.preventDefault(); panels.close(); });

/* ---------- transport buttons ---------- */
el.play.addEventListener('click', () => player.toggle());
$('nextBtn').addEventListener('click', () => player.next());
$('prevBtn').addEventListener('click', () => player.prev());
el.shuffle.addEventListener('click', () => player.setShuffle(!player.shuffle));
el.repeat.addEventListener('click', () => player.cycleRepeat());

/* ---------- seek ---------- */
let seeking = false;
function paintRange(input) {
  const max = Number(input.max) || 1;
  input.style.setProperty('--p', `${(Number(input.value) / max) * 100}%`);
}
el.seek.addEventListener('input', () => {
  seeking = true;
  paintRange(el.seek);
  const d = audio.duration;
  if (Number.isFinite(d)) el.cur.textContent = fmtTime((el.seek.value / 1000) * d);
});
el.seek.addEventListener('change', () => {
  player.seek(el.seek.value / 1000);
  seeking = false;
});

/* ---------- volume ---------- */
function paintVolume() {
  const v = audio.muted ? 0 : audio.volume;
  el.volRange.value = Math.round(v * 100);
  paintRange(el.volRange);
  el.volIcon.setAttribute('href', v === 0 ? '#i-mute' : '#i-volume');
}
el.volRange.addEventListener('input', () => {
  const v = el.volRange.value / 100;
  audio.muted = false;
  player.setVolume(v);
  try { localStorage.setItem('lpms.vol', String(v)); } catch {}
});
function setVolPop(open) {
  el.volPop.hidden = !open;
  el.volBtn.setAttribute('aria-expanded', String(open));
}
el.volBtn.addEventListener('click', (e) => { e.stopPropagation(); setVolPop(el.volPop.hidden); });
document.addEventListener('pointerdown', (e) => { if (!el.vol.contains(e.target)) setVolPop(false); });
el.vol.addEventListener('keydown', (e) => { if (e.key === 'Escape') { setVolPop(false); el.volBtn.focus(); } });

/* ---------- reflect player state in the UI ---------- */
const artImg = $('artImg');
const DEFAULT_ART = artImg.getAttribute('src');
artImg.addEventListener('error', () => { if (artImg.getAttribute('src') !== DEFAULT_ART) artImg.src = DEFAULT_ART; });

function renderTrack() {
  const t = player.current;
  if (!t) {
    el.title.textContent = player.tracks.length ? 'Pick a song' : 'No songs loaded';
    el.sub.textContent = CONFIG.defaultSubtitle;
    document.title = 'LOCO PILOT MORNING STAR';
    return;
  }
  el.title.textContent = t.title;
  el.title.title = t.title;
  el.sub.textContent = t.group || CONFIG.defaultSubtitle;
  artImg.src = t.artwork || DEFAULT_ART;
  document.title = `${t.title} \u00b7 Loco Pilot Morning Star`;
  el.title.classList.remove('is-swap');
  void el.title.offsetWidth;                               // restart the little entrance animation
  el.title.classList.add('is-swap');
  document.title = `${t.title} · LOCO PILOT`;
  el.cur.textContent = '0:00';
  el.seek.value = 0;
  paintRange(el.seek);
  renderDuration();
}

function renderDuration() {
  const d = audio.duration;
  const ok = Number.isFinite(d) && d > 0;
  el.dur.textContent = ok ? fmtTime(d) : (player.current ? fmtTime(player.durationOf(player.current)) : '0:00');
  el.seek.disabled = !ok;
}

function renderTime() {
  if (seeking) return;
  const d = audio.duration;
  el.cur.textContent = fmtTime(audio.currentTime);
  el.seek.value = Number.isFinite(d) && d > 0 ? Math.round((audio.currentTime / d) * 1000) : 0;
  paintRange(el.seek);
}

function renderState() {
  const playing = !audio.paused;
  body.classList.toggle('is-playing', playing);
  el.playIcon.setAttribute('href', playing ? '#i-pause' : '#i-play');
  el.play.setAttribute('aria-label', playing ? 'Pause' : 'Play');
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
}

function renderModes() {
  el.shuffle.setAttribute('aria-pressed', String(player.shuffle));
  el.shuffle.setAttribute('aria-label', player.shuffle ? 'Shuffle on' : 'Shuffle off');
  const r = player.repeat;
  el.repeat.setAttribute('aria-pressed', String(r !== 'off'));
  el.repeat.setAttribute('aria-label', r === 'all' ? 'Repeat all' : r === 'one' ? 'Repeat this track' : 'Repeat off');
  el.repeatIcon.setAttribute('href', r === 'one' ? '#i-repeat-one' : '#i-repeat');
}

player.addEventListener('track', renderTrack);
player.addEventListener('tracks', renderTrack);
player.addEventListener('duration', renderDuration);
player.addEventListener('time', renderTime);
player.addEventListener('state', renderState);
player.addEventListener('mode', renderModes);
player.addEventListener('volume', paintVolume);
player.addEventListener('buffering', (e) => el.play.classList.toggle('is-buffering', !!e.detail));
player.addEventListener('empty', () => toast('No songs loaded yet. Check your connection.'));
player.addEventListener('blocked', () => toast('Tap play to start the music'));
player.addEventListener('trackerror', (e) => {
  const t = e.detail;
  toast(`Can’t play “${t.title}”${t.reason ? ` (${t.reason})` : ''}. Skipping to the next song.`, { ms: 5200 });
});

renderModes();
paintVolume();
renderState();

/* ---------- keyboard ---------- */
document.addEventListener('keydown', (e) => {
  const tag = (e.target.tagName || '').toLowerCase();
  const typing = tag === 'input' || tag === 'textarea' || e.target.isContentEditable;
  if (e.key === '/' && !typing) { e.preventDefault(); panels.open('tracks', { focusSearch: true }); return; }
  if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.code === 'Space' && tag !== 'button' && tag !== 'a') { e.preventDefault(); player.toggle(); }
  else if (e.key === 'ArrowRight' && tag !== 'button') player.seekBy(5);
  else if (e.key === 'ArrowLeft' && tag !== 'button') player.seekBy(-5);
});

/* ======================================================================
   Horn
   ====================================================================== */
const hornBtn = $('hornBtn');
hornBtn.addEventListener('click', () => {
  horn.play();                                               // only the horn - the music is untouched
  hornBtn.classList.remove('is-honking');
  scene.classList.remove('is-rumbling');
  void hornBtn.offsetWidth;
  hornBtn.classList.add('is-honking');
  scene.classList.add('is-rumbling');
  clearTimeout(hornBtn._t);
  hornBtn._t = setTimeout(() => { hornBtn.classList.remove('is-honking'); scene.classList.remove('is-rumbling'); }, 1100);
});
hornBtn.addEventListener('pointerdown', () => hornBtn.classList.add('is-pressed'));
['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => hornBtn.addEventListener(ev, () => hornBtn.classList.remove('is-pressed')));

/* ======================================================================
   Track count (always computed from what the API returned)
   ====================================================================== */
let shownCount = 0;
function showCount(n, animate) {
  if (!animate || prefersReducedMotion() || n === shownCount) { el.count.textContent = n; shownCount = n; return; }
  const from = shownCount, t0 = performance.now(), dur = Math.min(1400, 500 + Math.log10(n + 1) * 260);
  const step = (now) => {
    const k = Math.min(1, (now - t0) / dur);
    const eased = 1 - Math.pow(1 - k, 3);
    el.count.textContent = Math.round(from + (n - from) * eased);
    if (k < 1) requestAnimationFrame(step); else shownCount = n;
  };
  requestAnimationFrame(step);
}

function applyLibrary(lib, { animate, showNumber = true }) {
  player.setTracks(lib.tracks);
  tracklist.setTracks(lib.tracks, { error: !!lib.error });
  if (showNumber) showCount(lib.tracks.length, animate);
  if (!lib.tracks.length) renderTrack();
}

/* ======================================================================
   Boot: loading screen -> doors open -> hero choreography
   ====================================================================== */
function whenImageReady(img) {
  return new Promise((resolve) => {
    const done = () => resolve();
    if (img.complete && img.naturalWidth) { img.decode ? img.decode().then(done, done) : done(); return; }
    img.addEventListener('load', done, { once: true });
    img.addEventListener('error', done, { once: true });
  });
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async function boot() {
  const started = performance.now();
  warmUp();
const library = loadLibrary();
  const assets = Promise.all([
    whenImageReady($('sceneImg')),
    document.fonts && document.fonts.ready ? Promise.race([document.fonts.ready, wait(2500)]) : null,
  ]);

  const lib = await Promise.race([
    Promise.all([library, assets]).then(([l]) => l),
    wait(CONFIG.loaderMaxMs).then(() => library),
  ]);

  const remaining = CONFIG.loaderMinMs - (performance.now() - started);
  if (remaining > 0) await wait(remaining);

  applyLibrary(await lib, { animate: false, showNumber: false });
  body.classList.remove('is-loading');
  body.classList.add('is-ready');
  setTimeout(() => body.classList.add('is-gone'), 1500);

  // the number counts up once the hero text has settled in
  setTimeout(() => showCount(player.tracks.length, true), 650);

})();
