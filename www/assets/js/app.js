import { CONFIG } from './config.js?v=20';
import { $, fmtTime, fmtCount, escapeHtml as E, safeUrl, normalize, uniqueBy, debounce, prefersReducedMotion } from './utils.js?v=20';
import { TasteEngine, songFingerprint } from './taste.js?v=20';
import {
  getChart, getChartCards, getInstaViralTracks, getPlaylistDetails,
  getSuggestions, searchAll, searchInstant, getArtistDetails, getAlbumDetails, warmUp,
} from './library.js?v=20';
import { Player } from './player.js?v=20';
import { Boost } from './boost.js?v=20';
import * as auth from './auth.js?v=20';

/* ---------- storage (guest local-first; signed-in syncs likes, recent, playlists & taste to Firestore) ---------- */
const LS = {
  get: (k, d) => {
    try {
      const v = JSON.parse(localStorage.getItem('ms.' + k));
      return v == null ? d : v;
    } catch { return d; }
  },
  set: (k, v) => {
    try { localStorage.setItem('ms.' + k, JSON.stringify(v)); } catch { /* full or blocked */ }
    if (user && CLOUD.includes(k)) pushCloud(k, v);
  },
};

const CLOUD = ['likes', 'recent', 'pls', 'taste'];
const dirty = {};
let pushTimer = 0;

function pushCloud(k, v) {
  dirty[k] = v;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => {
    const patch = { ...dirty };
    for (const x in dirty) delete dirty[x];
    auth.cloudSave(user.id, patch).catch(() => toast('Couldn\u2019t sync right now. Saved on this device.'));
  }, 1500);
}

const union = (a, b, key) => {
  const seen = new Set();
  const out = [];
  for (const x of [...(a || []), ...(b || [])]) {
    if (!x) continue;
    const id = x[key];
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(x);
  }
  return out;
};

const taste = new TasteEngine();
taste.onChange = (data) => {
  if (user) pushCloud('taste', data);
};

async function syncIn() {
  try {
    const c = (await auth.cloudLoad(user.id)) || {};
    likes = union(c.likes, likes, 'src');
    recent = union(c.recent, recent, 'src').slice(0, 40);
    pls = union(c.pls, pls, 'id');
    if (c.taste) taste.mergeData(c.taste);
    localStorage.setItem('ms.likes', JSON.stringify(likes));
    localStorage.setItem('ms.recent', JSON.stringify(recent));
    localStorage.setItem('ms.pls', JSON.stringify(pls));
    await auth.cloudSave(user.id, { likes, recent, pls, taste: taste.exportData() }, { name: user.name, email: user.email });
  } catch {
    toast('Signed in, but cloud sync failed. Your data is safe on this device.');
  }
}

const slim = (t) => ({
  src: t.src,
  trackId: t.trackId,
  title: t.title,
  group: t.group,
  artistIds: Array.isArray(t.artistIds) ? t.artistIds : [],
  artistItems: Array.isArray(t.artistItems) ? t.artistItems.slice(0, 4) : [],
  album: t.album || '',
  albumId: t.albumId || '',
  language: t.language || '',
  year: t.year || 0,
  playCount: t.playCount || 0,
  artwork: t.artwork || '',
  duration: t.duration || 0,
  viralTag: t.viralTag || '',
});

let likes = LS.get('likes', []);
let recent = LS.get('recent', []);
let pls = LS.get('pls', []);
let recentQ = LS.get('recentQ', []);
let user = null;
let token = 0;
let quickFilter = LS.get('qf', 'all');
let npBgActive = 'A';
let npCloseTimer = 0;
let npTab = 'player';
let activeSheetTrack = null;
let searchAbortTop = null;
let searchAbortPage = null;
let dropSelIdx = -1;
let dropItems = [];
let radioBusy = false;
let radioLastSeed = '';
let lastRadioAt = 0;
let cachedPool = [];
let cachedInsta = [];
let cachedQuick = [];
let suppressRadioEvent = false;

const DEF = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4c2a9a"/><stop offset="1" stop-color="#9d2a68"/></linearGradient></defs><rect width="10" height="10" fill="url(#g)"/><path d="M4 6.8V3l3-.6v3.8" fill="none" stroke="#fff" stroke-opacity=".85" stroke-width=".5"/><circle cx="3.3" cy="6.9" r=".8" fill="#fff" fill-opacity=".85"/><circle cx="6.3" cy="6.3" r=".8" fill="#fff" fill-opacity=".85"/></svg>');
const isLiked = (t) => !!t && likes.some((x) => x.src === t.src);
const ic = (n) => `<svg aria-hidden="true"><use href="#i-${n}"/></svg>`;
const img = (u, cls = '', w = 160) => {
  const src = safeUrl(u, DEF);
  return `<img${cls ? ` class="${cls}"` : ''} src="${E(src)}" alt="" loading="lazy" decoding="async" width="${w}" height="${w}" onerror="this.onerror=null;this.src='${DEF}'">`;
};

/* ---------- toast & modal ---------- */
let toastTimer = 0;
function toast(m) {
  const t = $('toast');
  t.textContent = m;
  t.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('on'), 2900);
}

function ask(html) {
  const m = $('modal');
  const b = $('modalBody');
  return new Promise((res) => {
    b.innerHTML = html;
    m.returnValue = '';
    const onClose = () => {
      m.removeEventListener('click', onBackdrop);
      res({ v: m.returnValue, fd: new FormData(b) });
    };
    const onBackdrop = (ev) => {
      if (ev.target === m) m.close('x');
    };
    m.addEventListener('close', onClose, { once: true });
    m.addEventListener('click', onBackdrop);
    m.showModal();
  });
}

async function signIn() {
  if (!auth.authReady()) {
    await ask('<h2>Google sign-in isn\u2019t set up yet</h2><p class="muted">Add the Firebase config in <code>assets/js/config.js</code> to enable sign-in. Guest mode has everything to listen.</p><button class="btn btn--pri" value="ok">Got it</button>');
    return;
  }
  try {
    user = await auth.signInGoogle();
    LS.set('signed', true);
    await syncIn();
    enter(false);
    toast(`Welcome, ${user.name.split(' ')[0]}!`);
  } catch (e) {
    toast(e && e.code === 'auth/popup-closed-by-user' ? 'Sign-in cancelled.' : 'Sign-in failed. Please try again.');
  }
}

/* ---------- player setup ---------- */
const savedQuality = LS.get('q', CONFIG.quality);
CONFIG.quality = ['low', 'medium', 'high'].includes(savedQuality) ? savedQuality : CONFIG.quality;
const savedCrossfade = LS.get('xfade', CONFIG.crossfadeSec);
const savedAutoplay = LS.get('autoplay', CONFIG.autoplayRadio);

const primaryAudio = new Audio();
const boost = new Boost(primaryAudio, CONFIG.musicBoost);
if (CONFIG.musicBoost > 1) {
  primaryAudio.addEventListener('play', () => boost.resume());
  ['pointerup', 'keydown'].forEach((ev) => window.addEventListener(ev, () => boost.enable(), { capture: true, passive: true }));
}

const player = new Player(primaryAudio, {
  crossfadeSec: Number.isFinite(Number(savedCrossfade)) ? Number(savedCrossfade) : CONFIG.crossfadeSec,
  autoplay: savedAutoplay !== false,
});

const sv = parseFloat(localStorage.getItem('ms.vol'));
player.setVolume(Number.isFinite(sv) ? sv : CONFIG.defaultMusicVolume);

const lists = new Map();
let lid = 0;
const reg = (l) => {
  lists.set(++lid, l);
  if (lists.size > 90) lists.delete(lists.keys().next().value);
  return lid;
};
const ents = new Map();
let suggest = null;
let pageList = [];
let lastRec = '';

function playList(list, i, { radioSeed = false } = {}) {
  if (!Array.isArray(list) || !list.length) return;
  const idx = Math.max(0, Math.min(i || 0, list.length - 1));
  if (radioSeed) {
    // Playing from Quick Picks or Search: start with this song & build a personalized taste radio behind it!
    const picked = slim(list[idx]);
    suppressRadioEvent = true;
    player.setTracks([picked], { keepCurrent: false });
    player.playIndex(0);
    suppressRadioEvent = false;
    queueRadioFor(picked, { force: true, silent: false });
    return;
  }
  if (player.tracks !== list) player.setTracks(list, { keepCurrent: false });
  player.playIndex(idx);
}

async function startRadio(seedTrack) {
  if (!seedTrack || !seedTrack.trackId) return;
  const seed = slim(seedTrack);
  player.setTracks([seed], { keepCurrent: false });
  player.setShuffle(false);
  player.playIndex(0);
  toast(`Starting radio based on \u201c${seed.title}\u201d\u2026`);
  await queueRadioFor(seed, { force: true, silent: true, replaceAuto: true });
}

async function queueRadioFor(seed, { force = false, silent = true, replaceAuto = false } = {}) {
  if (!seed || !seed.trackId || radioBusy) return;
  if (!force && seed.trackId === radioLastSeed && Date.now() - lastRadioAt < 20000) return;
  radioBusy = true;
  radioLastSeed = seed.trackId;
  lastRadioAt = Date.now();
  try {
    const exclude = new Set(player.tracks.map((t) => t.src));
    if (replaceAuto) {
      player.clearAutoTracks();
      exclude.clear();
      exclude.add(seed.src);
    }
    const [sugPrimary, topChart] = await Promise.all([
      getSuggestions(seed.trackId, { limit: 22 }),
      cachedPool.length ? Promise.resolve(cachedPool) : getInstaViralTracks('all').catch(() => []),
    ]);

    // Also pull one suggestion batch from the listener's top taste seed if different
    let sugTaste = [];
    const altSeed = taste.getSeeds(2, { preferLikes: likes }).find((s) => s.trackId && s.trackId !== seed.trackId);
    if (altSeed) {
      sugTaste = await getSuggestions(altSeed.trackId, { limit: 12 }).catch(() => []);
    }

    const candidates = uniqueBy([...sugPrimary, ...sugTaste, ...topChart], (t) => t.src);
    const ranked = taste.rankTracks(candidates, {
      seedTrack: seed,
      excludeSrcs: exclude,
      maxPerArtist: 2,
      limit: 16,
      penalizeRecent: true,
    });
    if (ranked.length) {
      const added = player.appendRadioTracks(ranked);
      if (!silent && added) {
        toast(`Up next: ${added} songs picked for your taste \u2728`);
      }
      renderNpQueue();
      if (currentRouteKey() === 'queue') queuePage({ scrollTop: false });
    }
  } catch { /* stay silent on transient radio errors */ }
  finally {
    radioBusy = false;
  }
}

/* ---------- UI sync for player ---------- */
const paint = (el) => el.style.setProperty('--p0', `${(el.value / (el.max || 1)) * 100}%`);
const seeks = [[$('seek'), $('tCur'), $('tDur')], [$('npSeek'), $('npCur'), $('npDur')]];
let dragging = false;

for (const [s, c] of seeks) {
  s.addEventListener('input', () => {
    dragging = true;
    paint(s);
    const d = player.audio.duration;
    if (Number.isFinite(d)) c.textContent = fmtTime((s.value / 1000) * d);
  });
  s.addEventListener('change', () => {
    player.seek(s.value / 1000);
    dragging = false;
  });
}

function uiTime() {
  if (dragging) return;
  const a = player.audio;
  const d = a.duration;
  const ok = Number.isFinite(d) && d > 0;
  const pct = ok ? Math.min(100, Math.max(0, (a.currentTime / d) * 100)) : 0;
  for (const [s, c, dd] of seeks) {
    c.textContent = fmtTime(a.currentTime);
    dd.textContent = ok ? fmtTime(d) : (player.current ? fmtTime(player.durationOf(player.current)) : '0:00');
    s.disabled = !ok;
    s.value = ok ? Math.round((a.currentTime / d) * 1000) : 0;
    paint(s);
  }
  const mp = $('miniProg');
  if (mp) mp.style.width = `${pct.toFixed(2)}%`;
}

function setNpBackdrop(url) {
  const safe = safeUrl(url, '');
  const bgVal = safe ? `url("${safe.replace(/"/g, '%22')}")` : 'none';
  const curEl = $('npBg' + npBgActive);
  const nextId = npBgActive === 'A' ? 'B' : 'A';
  const nextEl = $('npBg' + nextId);
  if (!curEl || !nextEl) return;
  if (curEl.dataset.art === bgVal) return;
  nextEl.style.backgroundImage = bgVal;
  nextEl.dataset.art = bgVal;
  nextEl.classList.add('on');
  curEl.classList.remove('on');
  npBgActive = nextId;
}

function uiTrack() {
  const t = player.current;
  const sg = !t && suggest ? suggest.list[suggest.i] : null;
  $('pTitle').textContent = t ? t.title : (sg ? sg.title : 'Pick a song');
  $('pSub').textContent = t
    ? (t.group || 'MusiShine')
    : (sg ? `${sg.viralTag ? sg.viralTag + ' \u00b7 ' : 'Suggested \u00b7 '}${sg.group || 'MusiShine'}` : 'MusiShine');
  $('pArt').src = safeUrl((t && t.artwork) || (sg && sg.artwork), DEF);
  $('npArt').src = safeUrl(t && t.artwork, DEF);
  $('npTitle').textContent = t ? t.title : '-';

  // Make artist clickable inside Now Playing
  const sub = $('npSub');
  if (t && t.artistIds && t.artistIds[0]) {
    sub.innerHTML = `<button class="np__artistlink" type="button" data-open-np="artist:${E(t.artistIds[0])}">${E(t.group || 'Artist')}</button>`;
  } else {
    sub.textContent = t ? (t.group || '') : '';
  }

  // Subtle badges in Now Playing
  const badges = [];
  if (t) {
    if (t.viralTag) badges.push(`<span class="badge badge--fire">${ic('fire')}${E(t.viralTag)}</span>`);
    if (t.auto) badges.push(`<span class="badge badge--radio">${ic('sparkle')}Taste Radio</span>`);
    badges.push(`<span class="badge">${CONFIG.quality === 'high' ? '320 kbps' : CONFIG.quality === 'medium' ? '160 kbps' : '96 kbps'}</span>`);
    if (player.crossfadeSec > 0) badges.push(`<span class="badge">Crossfade ${player.crossfadeSec}s</span>`);
  }
  $('npBadges').innerHTML = badges.join('');

  setNpBackdrop(t && t.artwork);
  document.title = t ? `${t.title} \u00b7 MusiShine` : 'MusiShine \u2014 Music Streaming Platform';
  uiLike();
  uiTime();
  markCur();
  renderNpQueue();
}

function uiState() {
  const p = player.playing;
  for (const id of ['ply', 'plyMini', 'npPly']) {
    const b = $(id);
    b.querySelector('use').setAttribute('href', p ? '#i-pause' : '#i-play');
    b.setAttribute('aria-label', p ? 'Pause' : 'Play');
  }
  $('np').classList.toggle('is-playing', p);
  $('player').classList.toggle('is-playing', p);
  markCur();
}

function uiMode() {
  for (const id of ['shuf', 'npShuf']) {
    $(id).setAttribute('aria-pressed', String(player.shuffle));
    $(id).setAttribute('aria-label', player.shuffle ? 'Shuffle on' : 'Shuffle off');
  }
  for (const id of ['rep', 'npRep']) {
    const b = $(id);
    b.setAttribute('aria-pressed', String(player.repeat !== 'off'));
    b.setAttribute('aria-label', 'Repeat ' + player.repeat);
    b.querySelector('use').setAttribute('href', player.repeat === 'one' ? '#i-repeat-one' : '#i-repeat');
  }
  for (const id of ['radioBtn', 'topRadioBtn', 'npRadio']) {
    const el = $(id);
    if (el) el.setAttribute('aria-pressed', String(player.autoplay));
  }
}

function uiVol() {
  const v = player.muted && !player.nativeOut ? 0 : player.userVolume;
  $('vol').value = Math.round(v * 100);
  paint($('vol'));
  $('mute').querySelector('use').setAttribute('href', v === 0 ? '#i-mute' : '#i-volume');
}

function uiLike() {
  const t = player.current;
  const on = !!t && isLiked(t);
  for (const id of ['pLike', 'npLike']) {
    $(id).setAttribute('aria-pressed', String(on));
    $(id).setAttribute('aria-label', on ? 'Remove from Liked Songs' : 'Like');
  }
}

function markCur() {
  const c = player.current;
  const p = player.playing;
  document.querySelectorAll('.row').forEach((r) => {
    const on = !!c && r.dataset.src === c.src;
    r.classList.toggle('cur', on);
    r.classList.toggle('is-playing', on && p);
    const n = r.querySelector('.row__n');
    if (n) n.innerHTML = on && p ? '<span class="eq" aria-hidden="true"><i></i><i></i><i></i></span>' : E(n.dataset.n);
  });
  document.querySelectorAll('[data-card-src]').forEach((el) => {
    const on = !!c && el.dataset.cardSrc === c.src;
    el.classList.toggle('cur', on);
    el.classList.toggle('is-playing', on && p);
  });
}

/* ---------- player events -> UI + Taste Engine ---------- */
player.addEventListener('track', uiTrack);
player.addEventListener('tracks', uiTrack);
player.addEventListener('queue', () => { renderNpQueue(); if (currentRouteKey() === 'queue') queuePage({ scrollTop: false }); });
player.addEventListener('time', uiTime);
player.addEventListener('duration', uiTime);
player.addEventListener('state', () => {
  uiState();
  const t = player.current;
  if (player.playing && t && t.src !== lastRec) {
    lastRec = t.src;
    const saved = slim(t);
    recent = [saved, ...recent.filter((x) => x.src !== t.src)].slice(0, 40);
    LS.set('recent', recent);
    taste.recordStart(saved);
  }
});
player.addEventListener('engaged', (e) => { if (e.detail) taste.recordEngaged(slim(e.detail)); });
player.addEventListener('complete', (e) => { if (e.detail) taste.recordComplete(slim(e.detail)); });
player.addEventListener('skip', (e) => {
  if (e.detail && e.detail.track) taste.recordSkip(slim(e.detail.track), e.detail.elapsed || 0);
});
player.addEventListener('needradio', (e) => {
  if (!suppressRadioEvent && player.autoplay && e.detail && e.detail.seed) {
    queueRadioFor(e.detail.seed, { force: false, silent: true });
  }
});
player.addEventListener('mode', uiMode);
player.addEventListener('volume', uiVol);
player.addEventListener('buffering', (e) => {
  ['ply', 'plyMini', 'npPly'].forEach((id) => $(id).classList.toggle('buf', !!e.detail));
});
player.addEventListener('empty', () => toast('Pick a song to start listening.'));
player.addEventListener('blocked', () => toast('Tap play to start the music.'));
player.addEventListener('trackerror', (e) => toast(`Can\u2019t play \u201c${e.detail.title}\u201d. Skipping\u2026`));

/* ---------- Now Playing open/close (smooth slide + swipe down on mobile) ---------- */
function openNp() {
  if (!player.current) {
    toast('Pick a song to start listening.');
    return;
  }
  clearTimeout(npCloseTimer);
  const np = $('np');
  np.classList.remove('is-closing');
  np.hidden = false;
  switchNpTab('player');
  requestAnimationFrame(() => $('npClose').focus());
}

function closeNp() {
  const np = $('np');
  if (np.hidden) return;
  np.style.transform = '';
  if (prefersReducedMotion()) {
    np.hidden = true;
    return;
  }
  np.classList.add('is-closing');
  clearTimeout(npCloseTimer);
  npCloseTimer = setTimeout(() => {
    np.hidden = true;
    np.classList.remove('is-closing');
  }, 260);
}

function switchNpTab(tab) {
  npTab = tab;
  document.querySelectorAll('[data-nptab]').forEach((b) => {
    const on = b.dataset.nptab === tab;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', String(on));
  });
  $('npPanelPlayer').hidden = tab !== 'player';
  $('npPanelQueue').hidden = tab !== 'queue';
  if (tab === 'queue') renderNpQueue();
}

function renderNpQueue() {
  const box = $('npQueueList');
  if (!box) return;
  const up = player.getUpcoming();
  if (!up.length) {
    box.innerHTML = `<div class="state" style="padding:36px 12px"><b>No songs up next</b><span>Turn on Autoplay Radio or add songs with \u22ef</span></div>`;
    return;
  }
  const userQ = up.filter((x) => !x.track.auto);
  const radioQ = up.filter((x) => x.track.auto);
  const renderItems = (arr, label) => {
    if (!arr.length) return '';
    return `<div class="np__qsec"><p class="np__qlabel">${label}</p>${arr.map(({ track: t, orderPos }) =>
      `<div class="qitem" data-src="${E(t.src)}">
        <button class="qitem__main" type="button" data-qplay="${orderPos}">
          ${img(t.artworkSmall || t.artwork, '', 48)}
          <span class="qitem__t"><b>${E(t.title)}</b><small>${E(t.group || '')}</small></span>
        </button>
        <button class="ctl ctl--sm" type="button" data-qrm="${orderPos}" aria-label="Remove">${ic('x')}</button>
      </div>`
    ).join('')}</div>`;
  };
  box.innerHTML = renderItems(userQ, 'Next in Queue') + renderItems(radioQ, `${ic('sparkle')} Autoplay Radio \u00b7 Based on your taste`);
}

// Swipe down to close Now Playing on touch devices
(function wireNpSwipe() {
  const np = $('np');
  let startY = 0;
  let dy = 0;
  let tracking = false;
  np.addEventListener('touchstart', (e) => {
    if (npTab !== 'player' || e.target.closest('input, button')) return;
    startY = e.touches[0].clientY;
    dy = 0;
    tracking = true;
    np.style.transition = 'none';
  }, { passive: true });
  np.addEventListener('touchmove', (e) => {
    if (!tracking) return;
    dy = e.touches[0].clientY - startY;
    if (dy > 0) np.style.transform = `translateY(${Math.min(dy, 260)}px)`;
  }, { passive: true });
  np.addEventListener('touchend', () => {
    if (!tracking) return;
    tracking = false;
    np.style.transition = '';
    if (dy > 95) closeNp();
    else np.style.transform = '';
  }, { passive: true });
})();

/* ---------- wire player controls ---------- */
for (const id of ['ply', 'plyMini', 'npPly']) {
  $(id).addEventListener('click', () => {
    if (!player.current && suggest) playList(suggest.list, suggest.i, { radioSeed: true });
    else player.toggle();
  });
}
for (const id of ['nxt', 'npNxt']) $(id).addEventListener('click', () => player.next());
for (const id of ['prv', 'npPrv']) $(id).addEventListener('click', () => player.prev());
for (const id of ['shuf', 'npShuf']) $(id).addEventListener('click', () => player.setShuffle(!player.shuffle));
for (const id of ['rep', 'npRep']) $(id).addEventListener('click', () => player.cycleRepeat());

$('vol').addEventListener('input', () => {
  const v = $('vol').value / 100;
  player.setVolume(v);
  try { localStorage.setItem('ms.vol', String(v)); } catch { /* ignore */ }
});
$('mute').addEventListener('click', () => {
  if (player.nativeOut) return;
  player.setMuted(!player.muted);
});

for (const id of ['radioBtn', 'topRadioBtn', 'npRadio']) {
  const el = $(id);
  if (!el) continue;
  el.addEventListener('click', () => {
    const next = !player.autoplay;
    player.setAutoplay(next);
    LS.set('autoplay', next);
    toast(next ? 'Smart Autoplay Radio ON \u2728' : 'Autoplay Radio OFF');
  });
}

$('npOpen').addEventListener('click', openNp);
$('npClose').addEventListener('click', closeNp);
$('npMore').addEventListener('click', () => { if (player.current) openSheet(player.current); });
$('npShare').addEventListener('click', () => { if (player.current) shareSong(player.current); });
$('npQ').addEventListener('click', () => { closeNp(); location.hash = '#/queue'; });
$('npRefreshRadio').addEventListener('click', () => {
  if (!player.current) return;
  queueRadioFor(player.current, { force: true, silent: false, replaceAuto: true });
});
document.querySelectorAll('[data-nptab]').forEach((b) => b.addEventListener('click', () => switchNpTab(b.dataset.nptab)));

/* ---------- likes, share & action sheet ---------- */
function toggleLike(t) {
  if (!t) return;
  const nowLiked = !isLiked(t);
  if (!nowLiked) likes = likes.filter((x) => x.src !== t.src);
  else {
    likes = [{ ...slim(t), added: Date.now() }, ...likes];
    if (!user && !sessionStorage.getItem('ms.likeHint')) {
      sessionStorage.setItem('ms.likeHint', '1');
      toast('Saved on this device. Sign in to sync everywhere.');
    }
  }
  LS.set('likes', likes);
  taste.recordLike(slim(t), nowLiked);
  uiLike();
  // FIX: target ONLY the heart buttons [data-like], NOT the + / menu buttons that share .like styling!
  document.querySelectorAll('.row .like[data-like]').forEach((b) => {
    const r = b.closest('.row');
    if (r) b.setAttribute('aria-pressed', String(likes.some((x) => x.src === r.dataset.src)));
  });
}
$('pLike').addEventListener('click', () => toggleLike(player.current));
$('npLike').addEventListener('click', () => toggleLike(player.current));

async function shareText(title, text, url) {
  try {
    if (navigator.share) {
      await navigator.share({ title, text, url });
      return;
    }
  } catch (err) {
    if (err && err.name === 'AbortError') return;
  }
  try {
    await navigator.clipboard.writeText(url || text);
    toast('Link copied!');
  } catch {
    toast('Ready to share: ' + (url || title));
  }
}

function shareSong(t) {
  const shareUrl = `${CONFIG.siteUrl}/#/search?q=${encodeURIComponent(`${t.title} ${t.group || ''}`.trim())}`;
  shareText(t.title, `Listen to "${t.title}"${t.group ? ' by ' + t.group : ''} on MusiShine`, shareUrl);
}

function openSheet(t) {
  if (!t) return;
  activeSheetTrack = t;
  const likedNow = isLiked(t);
  const artistId = Array.isArray(t.artistIds) && t.artistIds[0];
  const sheet = $('sheet');
  sheet.innerHTML = `
    <div class="sheet__head">
      ${img(t.artworkSmall || t.artwork, '', 52)}
      <div><b>${E(t.title)}</b><small>${E(t.group || 'MusiShine')}</small></div>
    </div>
    <div class="sheet__list">
      <button class="sheet__item" type="button" data-sh="radio">${ic('radio')}<span>Start Similar Radio</span></button>
      <button class="sheet__item" type="button" data-sh="next">${ic('next')}<span>Play Next</span></button>
      <button class="sheet__item" type="button" data-sh="queue">${ic('queue')}<span>Add to Queue</span></button>
      <button class="sheet__item" type="button" data-sh="like">${ic('heart')}<span>${likedNow ? 'Remove from Liked' : 'Save to Liked Songs'}</span></button>
      <button class="sheet__item" type="button" data-sh="pl">${ic('plus')}<span>Add to Playlist</span></button>
      ${artistId ? `<button class="sheet__item" type="button" data-sh="artist">${ic('user')}<span>Go to Artist</span></button>` : ''}
      ${t.albumId ? `<button class="sheet__item" type="button" data-sh="album">${ic('album')}<span>Go to Album</span></button>` : ''}
      <button class="sheet__item" type="button" data-sh="share">${ic('share')}<span>Share Song</span></button>
    </div>`;
  $('sheetWrap').hidden = false;
  requestAnimationFrame(() => $('sheetWrap').classList.add('on'));
}

function closeSheet() {
  const w = $('sheetWrap');
  if (w.hidden) return;
  w.classList.remove('on');
  setTimeout(() => { w.hidden = true; }, 190);
}

$('sheetBackdrop').addEventListener('click', closeSheet);
$('sheet').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-sh]');
  if (!btn || !activeSheetTrack) return;
  const t = activeSheetTrack;
  const act = btn.dataset.sh;
  closeSheet();
  if (act === 'radio') startRadio(t);
  else if (act === 'next') { player.enqueueNext(slim(t)); toast(`Playing next: ${t.title}`); }
  else if (act === 'queue') {
    if (player.enqueueEnd(slim(t))) toast(`Added to queue: ${t.title}`);
    else toast('Already in queue.');
  } else if (act === 'like') toggleLike(t);
  else if (act === 'pl') addToPlaylist(t);
  else if (act === 'artist' && t.artistIds && t.artistIds[0]) { closeNp(); location.hash = '#/open/artist:' + encodeURIComponent(t.artistIds[0]); }
  else if (act === 'album' && t.albumId) { closeNp(); location.hash = '#/open/album:' + encodeURIComponent(t.albumId); }
  else if (act === 'share') shareSong(t);
});

/* ---------- keyboard shortcuts ---------- */
document.addEventListener('keydown', (e) => {
  const tag = (e.target.tagName || '').toLowerCase();
  const typing = tag === 'input' || tag === 'textarea';
  if (e.key === '/' && !typing) {
    e.preventDefault();
    if ($('topQ').offsetParent) $('topQ').focus();
    else { location.hash = '#/search'; setTimeout(() => { const bq = $('bigQ'); if (bq) bq.focus(); }, 60); }
    return;
  }
  if (e.key === 'Escape') {
    closeSearchDrop();
    closeSheet();
    closeNp();
    return;
  }
  if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.code === 'Space' && tag !== 'button' && tag !== 'a') {
    e.preventDefault();
    if (!player.current && suggest) playList(suggest.list, suggest.i, { radioSeed: true });
    else player.toggle();
  } else if (e.key === 'ArrowRight' && tag !== 'button') player.seekBy(5);
  else if (e.key === 'ArrowLeft' && tag !== 'button') player.seekBy(-5);
});

/* ---------- templates ---------- */
function card(it, key, i, { radioSeed = false, badgeText = '' } = {}) {
  if (it.kind) {
    ents.set(it.src, it);
    const badge = it.badge || badgeText;
    const href = it.chartKey ? `#/charts/${encodeURIComponent(it.chartKey)}` : `#/open/${encodeURIComponent(it.src)}`;
    return `<button class="card${it.kind === 'artist' ? ' card--artist' : ''}" type="button" data-nav="${E(href)}">
      <span class="card__img"${it.color && !it.artwork ? ` style="background:${it.color}"` : ''}>
        ${img(it.artwork)}
        ${badge ? `<span class="card__badge">${E(badge)}</span>` : ''}
      </span>
      <b>${E(it.title)}</b>
      <small>${E(it.group || '')}</small>
    </button>`;
  }
  return `<button class="card" type="button" data-l="${key}" data-i="${i}"${radioSeed ? ' data-rseed="1"' : ''} data-card-src="${E(it.src)}" aria-label="Play ${E(it.title)}">
    <span class="card__img">
      ${img(it.artwork)}
      ${it.viralTag ? `<span class="card__badge card__badge--fire">${ic('fire')}${E(it.viralTag)}</span>` : (badgeText ? `<span class="card__badge">${E(badgeText)}</span>` : '')}
      <span class="card__play">${ic('play')}</span>
      <span class="card__eq"><span class="eq" aria-hidden="true"><i></i><i></i><i></i></span></span>
    </span>
    <b>${E(it.title)}</b>
    <small>${E(it.group || (it.year ? String(it.year) : ''))}</small>
  </button>`;
}

const shelf = (items, opts = {}) => {
  const k = reg(items);
  return `<div class="shelf">${items.map((t, i) => card(t, k, i, opts)).join('')}</div>`;
};

function rows(list, { rm = false, ranked = false, radioSeed = false, showPlays = false } = {}) {
  const k = reg(list);
  return `<div class="rows">${list.map((t, i) => {
    const d = player.durationOf(t);
    const meta = [];
    if (t.group) meta.push(E(t.group));
    if (showPlays && t.playCount) meta.push(`${fmtCount(t.playCount)} plays`);
    else if (t.viralTag) meta.push(`<span class="row__tag">${ic('fire')}${E(t.viralTag)}</span>`);
    else if (t.year >= 2025) meta.push(String(t.year));
    const rankCls = ranked && i < 3 ? ' row__n--top' : '';
    return `<div class="row" data-src="${E(t.src)}">
      <span class="row__n${rankCls}" data-n="${i + 1}">${i + 1}</span>
      <button class="row__main" type="button" data-l="${k}" data-i="${i}"${radioSeed ? ' data-rseed="1"' : ''} aria-label="Play ${E(t.title)}">
        ${img(t.artworkSmall || t.artwork, '', 48)}
        <span class="row__t"><b>${E(t.title)}</b><small>${meta.join(' \u00b7 ') || 'MusiShine'}</small></span>
      </button>
      <span class="row__d">${d ? fmtTime(d) : ''}</span>
      <button class="like" type="button" data-like="${k}:${i}" aria-pressed="${isLiked(t)}" aria-label="Like ${E(t.title)}">${ic('heart')}</button>
      ${rm
        ? `<button class="ctl ctl--sm" type="button" data-rm="${i}" aria-label="Remove ${E(t.title)}">${ic('x')}</button>`
        : `<button class="ctl ctl--sm" type="button" data-more="${k}:${i}" aria-label="More actions for ${E(t.title)}">${ic('more')}</button>`}
    </div>`;
  }).join('')}</div>`;
}

const skel = (n = 6) => `<div class="shelf">${'<div class="sk sk--card"></div>'.repeat(n)}</div>`;
const state = (t, s = '', extra = '') => `<div class="state"><b>${E(t)}</b><span>${E(s)}</span>${extra}</div>`;
const retry = '<button class="btn btn--pri" type="button" data-retry>Try again</button>';
const guestBox = (t) => (user ? '' : `<div class="panelbox"><b>${E(t)}</b><p class="muted" style="margin:6px 0 12px">Browsing and streaming stay free, no account needed.</p><button class="btn btn--google" style="width:auto" type="button" data-signin>${ic('google')}Continue with Google</button></div>`);
const hero = (art, title, sub, kind = '', extraBtns = '') => `
  <section class="hero ${kind}">
    ${kind === 'hero--artist' ? `<span class="hero__ring">${img(art, 'hero__art', 220)}</span>` : img(art, 'hero__art', 220)}
    <div class="hero__txt">
      <p class="hero__eyebrow">${E(sub)}</p>
      <h1>${E(title)}</h1>
      <div class="acts">
        <button class="btn btn--pri" type="button" data-playall>${ic('play')}Play</button>
        <button class="btn btn--ghost" style="width:auto" type="button" data-shuffleall>${ic('shuffle')}Shuffle</button>
        ${extraBtns}
      </div>
    </div>
  </section>`;

const V = $('view');
function put(html, { transition = true, scrollTop = true } = {}) {
  const apply = () => {
    V.innerHTML = html;
    if (scrollTop) V.scrollTop = 0;
  };
  if (transition && document.startViewTransition && !prefersReducedMotion()) {
    try { document.startViewTransition(apply); return; } catch { /* fallback */ }
  }
  apply();
}

function currentRouteKey() {
  const [path] = location.hash.slice(2).split('?');
  return (path.split('/')[0] || 'home');
}

/* ---------- greeting & home ---------- */
function greet() {
  const h = new Date().getHours();
  const g = h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
  return `${g}${user ? ', ' + E(user.name.split(' ')[0]) : ''}`;
}

function homeHeroHtml() {
  return `<section class="brandhero" aria-label="MusiShine">
    <span class="brandhero__orb brandhero__orb--a" aria-hidden="true"></span>
    <span class="brandhero__orb brandhero__orb--b" aria-hidden="true"></span>
    <div class="brandhero__top">
      <div class="brandhero__hello">
        <svg class="brandhero__logo" aria-hidden="true"><use href="#i-logo"/></svg>
        <div>
          <span class="brandhero__greet">${greet()}</span>
          <h1 class="brandhero__name">MusiShine</h1>
        </div>
      </div>
      <span class="eq eq--lg" aria-hidden="true"><i></i><i></i><i></i><i></i></span>
    </div>
    <p class="brandhero__line">Trending charts, Instagram viral hits &amp; smart radio tuned to your taste.</p>
    <div class="brandhero__ctas">
      <button class="btn btn--pri" type="button" data-play-insta>${ic('fire')}Play Insta Viral</button>
      <a class="btn btn--ghost" style="width:auto" href="#/charts/indiaTop50">${ic('chart')}India Top 50</a>
      <a class="brandhero__by" href="#/developer"><img src="assets/img/developer.webp" alt="" width="30" height="30"><span>by <b>Anurag Haldhar</b></span></a>
    </div>
  </section>
  <div class="moodstrip" role="navigation" aria-label="Moods and genres">
    ${CONFIG.moods.map((m) => `<a class="moodpill${m.key === 'all' ? ' on' : ''}" href="${m.key === 'all' ? '#/home' : `#/charts/${m.chart}`}">${m.key === 'insta' ? ic('fire') : ''}${E(m.label)}</a>`).join('')}
  </div>`;
}

function renderQuickPicksInner(tracks) {
  const list = tracks.slice(0, 8);
  const k = reg(list);
  if (!player.current && list.length && !suggest) {
    suggest = { list, i: 0 };
    uiTrack();
  }
  return list.map((t, i) => `
    <button class="qp" type="button" data-l="${k}" data-i="${i}" data-rseed="1" data-card-src="${E(t.src)}" aria-label="Play ${E(t.title)}">
      <span class="qp__img">${img(t.artworkSmall || t.artwork, '', 60)}<span class="qp__eq"><span class="eq" aria-hidden="true"><i></i><i></i><i></i></span></span></span>
      <span class="qp__t">
        <b>${E(t.title)}</b>
        <small>${t.viralTag ? `<span class="qp__tag">${ic('fire')}${E(t.viralTag)}</span>` : ''}${E(t.group || '')}</small>
      </span>
      <span class="qp__play">${ic('play')}</span>
    </button>`).join('');
}

async function loadQuickPicks(filter, my) {
  const box = $('qpGrid');
  if (!box) return;
  box.innerHTML = '<div class="sk sk--row"></div>'.repeat(8);
  try {
    const items = await getInstaViralTracks(filter);
    if (my !== token) return;
    cachedQuick = items;
    if (filter === 'all') cachedInsta = items;
    if (!items.length) {
      box.innerHTML = state('No viral tracks right now', 'Try another filter or check your connection.');
      return;
    }
    box.innerHTML = renderQuickPicksInner(items);
    const playAllBtn = $('qpPlayAll');
    if (playAllBtn) {
      const k = reg(items);
      playAllBtn.dataset.l = String(k);
      playAllBtn.dataset.i = '0';
    }
    markCur();
  } catch {
    if (my === token) box.innerHTML = state('Couldn\u2019t load Insta viral picks', 'Tap retry to try again.', retry);
  }
}

async function home() {
  const my = token;
  const seed = taste.getSeeds(1, { preferLikes: likes })[0] || recent[0] || likes[0] || null;
  const topArtist = taste.getTopArtists(1)[0] || null;

  let h = homeHeroHtml();
  // Quick Picks — Instagram Trending Viral Hits
  h += `<section id="h-quick">
    <div class="sechead">
      <div><h2 class="sec sec--tight">${ic('fire')} Quick Picks <span class="sec__pill">Insta Viral</span></h2><p class="sec__sub">Instagram Reels trending songs \u00b7 updated live</p></div>
      <div class="sechead__acts">
        <button class="chip chip--pri" id="qpPlayAll" type="button" data-play-quick>${ic('play')}Play All</button>
        <a class="seclink" href="#/charts/instaViral">See all</a>
      </div>
    </div>
    <div class="chips chips--tight" role="tablist" aria-label="Viral filters">
      ${[['all', 'All Viral'], ['hindi', 'Reels Hindi'], ['dance', 'Desi Dance'], ['punjabi', 'Punjabi Viral'], ['global', 'Global Viral']].map(([k, lbl]) =>
        `<button class="chip${quickFilter === k ? ' on' : ''}" type="button" data-qf="${k}" aria-pressed="${quickFilter === k}">${lbl}</button>`
      ).join('')}
    </div>
    <div class="quick" id="qpGrid">${'<div class="sk sk--row"></div>'.repeat(8)}</div>
  </section>`;

  if (recent.length) {
    h += `<section id="h-recent"><div class="sechead"><h2 class="sec sec--tight">Recently Played</h2><a class="seclink" href="#/recent">See all</a></div>${shelf(recent.slice(0, 12), { radioSeed: true })}</section>`;
  }

  if (seed && seed.trackId) {
    h += `<section id="h-because"><div class="sechead"><div><h2 class="sec sec--tight">Because you listened to \u201c${E(seed.title)}\u201d</h2><p class="sec__sub">Matched to your listening taste</p></div></div>${skel()}</section>`;
  }

  h += `<section id="h-made"><div class="sechead"><div><h2 class="sec sec--tight">${ic('sparkle')} Made For You</h2><p class="sec__sub">${taste.hasSignals ? 'Personalized from your plays, completions & likes' : 'Fresh viral & chart favorites to kickstart your taste'}</p></div></div>${skel()}</section>`;
  h += `<section id="h-trend"><div class="sechead"><h2 class="sec sec--tight">Trending Songs India 2026</h2><a class="seclink" href="#/charts/trendingIndia">Full chart</a></div>${skel()}</section>`;
  h += `<section id="h-charts"><div class="sechead"><h2 class="sec sec--tight">Top Charts &amp; Viral Playlists</h2><a class="seclink" href="#/charts">Explore all</a></div>${skel()}</section>`;
  h += `<section id="h-new"><div class="sechead"><h2 class="sec sec--tight">New Releases</h2><a class="seclink" href="#/charts/taazaTunes">See all</a></div>${skel()}</section>`;
  if (topArtist && topArtist.name) {
    h += `<section id="h-topart"><div class="sechead"><h2 class="sec sec--tight">More from ${E(topArtist.name)}</h2></div>${skel()}</section>`;
  }
  h += `<section id="h-arts"><div class="sechead"><h2 class="sec sec--tight">Popular Artists</h2></div>${skel()}</section>`;
  h += `<section id="h-rec"><div class="sechead"><h2 class="sec sec--tight">Recommended For You</h2><p class="sec__sub">Live ranked picks that adapt as you listen</p></div>${skel()}</section>`;

  put(h);
  markCur();

  // Kick off Quick Picks immediately so viral songs show up first!
  loadQuickPicks(quickFilter, my);

  const tasks = [
    // Trending India 2026
    getChart('trendingIndia', { limit: 25 }).then((ch) => {
      if (my !== token) return;
      const el = $('h-trend');
      if (!el) return;
      if (!ch.tracks.length) { el.remove(); return; }
      cachedPool = uniqueBy([...ch.tracks, ...cachedPool], (t) => t.src);
      el.querySelector('.shelf').outerHTML = shelf(ch.tracks.slice(0, 20));
      markCur();
    }).catch(() => { if (my === token) $('h-trend')?.remove(); }),

    // Top Charts & Viral Playlists cards
    getChartCards().then((cards) => {
      if (my !== token) return;
      const el = $('h-charts');
      if (!el) return;
      if (!cards.length) { el.remove(); return; }
      el.querySelector('.shelf').outerHTML = shelf(cards);
    }).catch(() => { if (my === token) $('h-charts')?.remove(); }),

    // New Releases (Taaza Tunes)
    getChart('taazaTunes', { limit: 24 }).then((ch) => {
      if (my !== token) return;
      const el = $('h-new');
      if (!el) return;
      if (!ch.tracks.length) { el.remove(); return; }
      el.querySelector('.shelf').outerHTML = shelf(ch.tracks.slice(0, 20));
      markCur();
    }).catch(() => { if (my === token) $('h-new')?.remove(); }),

    // Popular Artists
    Promise.all([
      searchAll('artists', 'arijit singh', { limit: 3 }),
      searchAll('artists', 'diljit dosanjh', { limit: 3 }),
      searchAll('artists', 'shreya ghoshal', { limit: 2 }),
      searchAll('artists', 'karan aujla', { limit: 2 }),
      searchAll('artists', 'anirudh ravichander', { limit: 2 }),
      searchAll('artists', 'a r rahman', { limit: 2 }),
    ]).then((groups) => {
      if (my !== token) return;
      const el = $('h-arts');
      if (!el) return;
      const arts = uniqueBy(groups.flat(), (a) => a.src).slice(0, 14);
      if (!arts.length) { el.remove(); return; }
      el.querySelector('.shelf').outerHTML = shelf(arts);
    }).catch(() => { if (my === token) $('h-arts')?.remove(); }),

    // Personalized "Made For You" & "Recommended For You"
    (async () => {
      const top50 = await getChart('indiaTop50', { limit: 40 }).catch(() => ({ tracks: [] }));
      const insta = await getInstaViralTracks('all').catch(() => []);
      const seeds = taste.getSeeds(2, { preferLikes: likes });
      const sugBatches = await Promise.all(
        seeds.filter((s) => s.trackId).map((s) => getSuggestions(s.trackId, { limit: 18 }).catch(() => []))
      );

      // Update "Because you listened to <seed>"
      if (my === token && seed && $('h-because')) {
        const bList = sugBatches[0] && sugBatches[0].length
          ? taste.rankTracks(sugBatches[0], { seedTrack: seed, maxPerArtist: 2, limit: 18, penalizeRecent: false })
          : [];
        if (bList.length) {
          $('h-because').querySelector('.shelf').outerHTML = shelf(bList, { radioSeed: true });
        } else {
          $('h-because').remove();
        }
      }

      const pool = uniqueBy([...sugBatches.flat(), ...top50.tracks, ...insta], (t) => t.src);
      cachedPool = uniqueBy([...pool, ...cachedPool], (t) => t.src);

      if (my !== token) return;
      const madeEl = $('h-made');
      const made = taste.rankTracks(pool, { maxPerArtist: 2, limit: 20, penalizeRecent: false });
      if (madeEl) {
        if (made.length) madeEl.querySelector('.shelf').outerHTML = shelf(made, { radioSeed: true });
        else madeEl.remove();
      }
      const recEl = $('h-rec');
      if (recEl) {
        const madeSrcs = new Set(made.slice(0, 12).map((t) => t.src));
        const chartExtra = await getChart('bestOf2026', { limit: 25 }).catch(() => ({ tracks: [] }));
        const recPool = uniqueBy([...pool, ...chartExtra.tracks], (t) => t.src);
        const rec = taste.rankTracks(recPool, { excludeSrcs: madeSrcs, maxPerArtist: 2, limit: 20, penalizeRecent: true });
        if (rec.length) recEl.querySelector('.shelf').outerHTML = shelf(rec, { radioSeed: true });
        else recEl.remove();
      }
      markCur();
    })().catch(() => {
      if (my === token) { $('h-made')?.remove(); $('h-rec')?.remove(); $('h-because')?.remove(); }
    }),
  ];

  // Dynamic "More from <Top Artist>" shelf
  if (topArtist && topArtist.name) {
    tasks.push(
      (topArtist.id
        ? getArtistDetails(topArtist.id, topArtist.name).then((m) => m.tracks)
        : searchAll('songs', topArtist.name, { limit: 18 })
      ).then((tracks) => {
        if (my !== token) return;
        const el = $('h-topart');
        if (!el) return;
        if (!tracks.length) { el.remove(); return; }
        el.querySelector('.shelf').outerHTML = shelf(tracks.slice(0, 18), { radioSeed: true });
        markCur();
      }).catch(() => { if (my === token) $('h-topart')?.remove(); })
    );
  }

  await Promise.allSettled(tasks);
}

/* ---------- charts & viral hub (#/charts/:key) ---------- */
async function chartsPage(chartKey = 'indiaTop50') {
  const my = token;
  const key = CONFIG.charts[chartKey] ? chartKey : 'indiaTop50';
  const spec = CONFIG.charts[key];
  const tabsHtml = (CONFIG.trendingChartKeys || Object.keys(CONFIG.charts)).map((k) => {
    const s = CONFIG.charts[k];
    if (!s) return '';
    return `<a class="chip${k === key ? ' on' : ''}" href="#/charts/${k}">${k === 'instaViral' ? ic('fire') : ''}${E(s.short || s.title)}</a>`;
  }).join('');

  put(`<h1 class="pg">Charts &amp; Viral</h1>
    <div class="chips chips--scroll">${tabsHtml}</div>
    <div id="chartBody">
      <div class="sk" style="height:180px;border-radius:24px;margin-bottom:16px"></div>
      ${'<div class="sk sk--row"></div>'.repeat(8)}
    </div>`);

  try {
    const ch = await getChart(key, { limit: 50 });
    if (my !== token) return;
    pageList = ch.tracks;
    const shareBtn = `<button class="btn btn--ghost" style="width:auto" type="button" data-refresh-chart="${key}">${ic('refresh')}Refresh</button>`;
    const head = `
      <section class="hero" style="background:${spec.color ? `linear-gradient(135deg,rgba(13,11,20,.25),rgba(13,11,20,.72)),${spec.color}` : ''}">
        ${img(ch.artwork || (ch.tracks[0] && ch.tracks[0].artwork), 'hero__art', 220)}
        <div class="hero__txt">
          <p class="hero__eyebrow">${key === 'instaViral' ? 'Instagram Reels \u00b7 Live Chart' : 'Live Editorial Chart'} \u00b7 ${ch.tracks.length} songs</p>
          <h1>${E(ch.title)}</h1>
          ${ch.description ? `<p class="hero__desc">${E(ch.description)}</p>` : ''}
          <div class="acts">
            <button class="btn btn--pri" type="button" data-playall>${ic('play')}Play All</button>
            <button class="btn btn--ghost" style="width:auto" type="button" data-shuffleall>${ic('shuffle')}Shuffle</button>
            ${shareBtn}
          </div>
        </div>
      </section>`;
    $('chartBody').innerHTML = head + `<div style="height:14px"></div>${ch.tracks.length ? rows(ch.tracks, { ranked: true, showPlays: true }) : state('Chart unavailable', 'Try refreshing in a moment.')}`;
    markCur();
  } catch {
    if (my === token) $('chartBody').innerHTML = state('Couldn\u2019t load chart.', 'Check your internet connection and try again.', retry);
  }
}

/* ---------- real-time search (desktop dropdown + full page) ---------- */
function saveRecentQ(q) {
  const clean = String(q || '').trim();
  if (clean.length < 2) return;
  recentQ = [clean, ...recentQ.filter((x) => x.toLowerCase() !== clean.toLowerCase())].slice(0, 8);
  LS.set('recentQ', recentQ);
}

function localMatches(q) {
  const nq = normalize(q);
  if (!nq) return [];
  const pool = uniqueBy([...likes, ...recent, ...pls.flatMap((p) => p.tracks || [])], (t) => t.src);
  return pool.filter((t) => normalize(`${t.title} ${t.group} ${t.album || ''}`).includes(nq)).slice(0, 5);
}

function closeSearchDrop() {
  const d = $('searchDrop');
  const inp = $('topQ');
  if (d) d.hidden = true;
  if (inp) inp.setAttribute('aria-expanded', 'false');
  dropSelIdx = -1;
}

function renderEmptyDrop() {
  const d = $('searchDrop');
  if (!d) return;
  const recHtml = recentQ.length
    ? `<div class="sdrop__sec"><div class="sdrop__lh"><span>Recent Searches</span><button type="button" data-clear-rq>Clear</button></div>
       <div class="chips">${recentQ.map((q) => `<button class="chip chip--sm" type="button" data-pickq="${E(q)}">${ic('clock')}${E(q)}</button>`).join('')}</div></div>`
    : '';
  const trHtml = `<div class="sdrop__sec"><p class="sdrop__label">${ic('fire')} Trending Now</p>
    <div class="chips">${CONFIG.trendingSearches.map((q) => `<button class="chip chip--sm" type="button" data-pickq="${E(q)}">${E(q)}</button>`).join('')}</div></div>`;
  d.innerHTML = recHtml + trHtml;
  d.hidden = false;
  $('topQ').setAttribute('aria-expanded', 'true');
  dropItems = [];
  dropSelIdx = -1;
}

function renderResultsDrop(q, res, local = []) {
  const d = $('searchDrop');
  if (!d) return;
  const items = [];
  let html = '';

  if (local.length) {
    const lk = reg(local);
    html += `<div class="sdrop__sec"><p class="sdrop__label">In Your Library</p>${local.slice(0, 3).map((t, i) => {
      items.push({ type: 'song', listKey: lk, idx: i, track: t });
      return `<button class="sdrop__row" type="button" role="option" data-drop="${items.length - 1}">${img(t.artworkSmall || t.artwork, '', 40)}<span><b>${E(t.title)}</b><small>${E(t.group || 'Saved')}</small></span><span class="sdrop__tag">Library</span></button>`;
    }).join('')}</div>`;
  }

  if (res && res.top) {
    const t = res.top;
    if (t.kind) {
      ents.set(t.src, t);
      items.push({ type: 'open', src: t.src });
      html += `<div class="sdrop__sec"><p class="sdrop__label">Top Match</p><button class="sdrop__row sdrop__row--top" type="button" role="option" data-drop="${items.length - 1}">${img(t.artwork, t.kind === 'artist' ? 'round' : '', 46)}<span><b>${E(t.title)}</b><small>${E(t.kind[0].toUpperCase() + t.kind.slice(1))} \u00b7 ${E(t.group || '')}</small></span></button></div>`;
    }
  }

  if (res && res.songs && res.songs.length) {
    const sk = reg(res.songs);
    html += `<div class="sdrop__sec"><p class="sdrop__label">Songs</p>${res.songs.slice(0, 5).map((t, i) => {
      items.push({ type: 'song', listKey: sk, idx: i, track: t });
      return `<button class="sdrop__row" type="button" role="option" data-drop="${items.length - 1}">${img(t.artworkSmall || t.artwork, '', 40)}<span><b>${E(t.title)}</b><small>${E(t.group || '')}</small></span>${ic('play')}</button>`;
    }).join('')}</div>`;
  }

  const entsList = [...(res ? res.artists.slice(0, 2) : []), ...(res ? res.albums.slice(0, 2) : []), ...(res ? res.playlists.slice(0, 2) : [])];
  if (entsList.length) {
    html += `<div class="sdrop__sec"><p class="sdrop__label">Artists, Albums &amp; Playlists</p>${entsList.map((it) => {
      ents.set(it.src, it);
      items.push({ type: 'open', src: it.src });
      return `<button class="sdrop__row" type="button" role="option" data-drop="${items.length - 1}">${img(it.artwork, it.kind === 'artist' ? 'round' : '', 40)}<span><b>${E(it.title)}</b><small>${E(it.kind[0].toUpperCase() + it.kind.slice(1))} \u00b7 ${E(it.group || '')}</small></span></button>`;
    }).join('')}</div>`;
  }

  if (!html) {
    html = `<div class="sdrop__empty">No instant matches for \u201c${E(q)}\u201d. Press Enter to search more.</div>`;
  } else {
    html += `<button class="sdrop__all" type="button" data-pickq="${E(q)}">See all results for \u201c${E(q)}\u201d</button>`;
  }

  dropItems = items;
  dropSelIdx = -1;
  d.innerHTML = html;
  d.hidden = false;
  $('topQ').setAttribute('aria-expanded', 'true');
}

const liveTopSearch = debounce(async (q) => {
  if (searchAbortTop) searchAbortTop.abort();
  if (!q) { renderEmptyDrop(); return; }
  const local = localMatches(q);
  renderResultsDrop(q, null, local);
  searchAbortTop = new AbortController();
  try {
    const res = await searchInstant(q, { signal: searchAbortTop.signal });
    if ($('topQ').value.trim() !== q) return;
    renderResultsDrop(q, res, local);
  } catch (err) {
    if (err && err.name === 'AbortError') return;
  }
}, CONFIG.searchDebounceMs);

$('topQ').addEventListener('input', () => {
  const q = $('topQ').value.trim();
  $('topClear').hidden = !$('topQ').value;
  liveTopSearch(q);
});
$('topQ').addEventListener('focus', () => {
  const q = $('topQ').value.trim();
  if (!q) renderEmptyDrop();
  else liveTopSearch(q);
});
$('topQ').addEventListener('keydown', (e) => {
  const d = $('searchDrop');
  if (d.hidden) return;
  const rowsEls = d.querySelectorAll('[data-drop]');
  if (!rowsEls.length) return;
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    dropSelIdx = (dropSelIdx + 1) % rowsEls.length;
    rowsEls.forEach((el, idx) => el.classList.toggle('sel', idx === dropSelIdx));
    rowsEls[dropSelIdx].scrollIntoView({ block: 'nearest' });
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    dropSelIdx = dropSelIdx <= 0 ? rowsEls.length - 1 : dropSelIdx - 1;
    rowsEls.forEach((el, idx) => el.classList.toggle('sel', idx === dropSelIdx));
    rowsEls[dropSelIdx].scrollIntoView({ block: 'nearest' });
  } else if (e.key === 'Enter' && dropSelIdx >= 0 && dropItems[dropSelIdx]) {
    e.preventDefault();
    activateDropItem(dropItems[dropSelIdx]);
  }
});

function activateDropItem(item) {
  saveRecentQ($('topQ').value.trim());
  closeSearchDrop();
  if (item.type === 'song') {
    const l = lists.get(item.listKey);
    if (l) playList(l, item.idx, { radioSeed: true });
  } else if (item.type === 'open') {
    location.hash = '#/open/' + encodeURIComponent(item.src);
  }
}

$('topClear').addEventListener('click', () => {
  $('topQ').value = '';
  $('topClear').hidden = true;
  $('topQ').focus();
  renderEmptyDrop();
});
$('topForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const q = $('topQ').value.trim();
  if (!q) return;
  saveRecentQ(q);
  closeSearchDrop();
  location.hash = `#/search?q=${encodeURIComponent(q)}`;
});
document.addEventListener('click', (e) => {
  if (!e.target.closest('#topSearchWrap')) closeSearchDrop();
});

/* ---------- full search page (#/search) ---------- */
function renderSearchEmpty(resEl) {
  const recHtml = recentQ.length
    ? `<div class="ssec"><div class="sechead"><h2 class="sec sec--tight">Recent Searches</h2><button class="chip chip--sm" type="button" data-clear-rq>Clear all</button></div>
       <div class="chips">${recentQ.map((q) => `<span class="chipchip"><button type="button" data-pickq="${E(q)}">${ic('clock')}${E(q)}</button><button type="button" data-rm-rq="${E(q)}" aria-label="Remove">${ic('x')}</button></span>`).join('')}</div></div>`
    : '';
  const trendHtml = `<div class="ssec"><h2 class="sec sec--tight">${ic('fire')} Trending Searches</h2>
    <div class="chips">${CONFIG.trendingSearches.map((q) => `<button class="chip" type="button" data-pickq="${E(q)}">${E(q)}</button>`).join('')}</div></div>`;
  const browseHtml = `<div class="ssec"><h2 class="sec sec--tight">Browse Moods &amp; Viral Charts</h2>
    <div class="moodgrid">${CONFIG.moods.filter((m) => m.key !== 'all').map((m) =>
      `<a class="moodtile" href="#/charts/${m.chart}" style="background:${m.grad}"><span>${E(m.label)}</span>${m.key === 'insta' ? ic('fire') : ic('chart')}</a>`
    ).join('')}</div></div>`;
  resEl.innerHTML = recHtml + trendHtml + browseHtml;
}

async function runSearchResults(q, kind, my) {
  const resEl = $('res');
  if (!resEl) return;
  if (!q) { renderSearchEmpty(resEl); return; }

  const local = localMatches(q);
  if (local.length && (kind === 'all' || kind === 'songs')) {
    resEl.innerHTML = `<div class="ssec"><h2 class="sec sec--tight">In Your Library</h2>${rows(local, { radioSeed: true })}</div><div id="remoteRes">${'<div class="sk sk--row"></div>'.repeat(5)}</div>`;
  } else {
    resEl.innerHTML = `<div id="remoteRes">${'<div class="sk sk--row"></div>'.repeat(6)}</div>`;
  }
  const remote = $('remoteRes');

  if (searchAbortPage) searchAbortPage.abort();
  searchAbortPage = new AbortController();

  try {
    if (kind === 'all') {
      const r = await searchInstant(q, { signal: searchAbortPage.signal });
      if (my !== token || !remote) return;
      const total = (r.songs.length + r.artists.length + r.albums.length + r.playlists.length + (r.top ? 1 : 0));
      if (!total) {
        remote.innerHTML = local.length ? '' : state('No music found', `Nothing matched \u201c${q}\u201d. Try another spelling.`);
        return;
      }
      let out = '';
      if (r.top) {
        const t = r.top;
        if (t.kind) {
          ents.set(t.src, t);
          out += `<div class="ssec"><h2 class="sec sec--tight">Top Result</h2><button class="topmatch" type="button" data-open="${E(t.src)}">${img(t.artwork, t.kind === 'artist' ? 'round' : '', 80)}<div><span class="badge">${E(t.kind[0].toUpperCase() + t.kind.slice(1))}</span><h3>${E(t.title)}</h3><p class="muted">${E(t.group || '')}</p></div></button></div>`;
        } else {
          const tk = reg([t]);
          out += `<div class="ssec"><h2 class="sec sec--tight">Top Result</h2><button class="topmatch" type="button" data-l="${tk}" data-i="0" data-rseed="1">${img(t.artwork, '', 80)}<div><span class="badge">Song</span><h3>${E(t.title)}</h3><p class="muted">${E(t.group || '')}</p></div><span class="btn btn--pri">${ic('play')}Play</span></button></div>`;
        }
      }
      if (r.songs.length) {
        pageList = r.songs;
        out += `<div class="ssec"><div class="sechead"><h2 class="sec sec--tight">Songs</h2><button class="seclink" type="button" data-kind="songs">See all</button></div>${rows(r.songs.slice(0, 8), { radioSeed: true })}</div>`;
      }
      if (r.artists.length) {
        out += `<div class="ssec"><div class="sechead"><h2 class="sec sec--tight">Artists</h2><button class="seclink" type="button" data-kind="artists">See all</button></div>${shelf(r.artists)}</div>`;
      }
      if (r.albums.length) {
        out += `<div class="ssec"><div class="sechead"><h2 class="sec sec--tight">Albums</h2><button class="seclink" type="button" data-kind="albums">See all</button></div>${shelf(r.albums)}</div>`;
      }
      if (r.playlists.length) {
        out += `<div class="ssec"><div class="sechead"><h2 class="sec sec--tight">Playlists</h2><button class="seclink" type="button" data-kind="playlists">See all</button></div>${shelf(r.playlists)}</div>`;
      }
      remote.innerHTML = out;
      markCur();
      return;
    }

    const items = await searchAll(kind, q, { signal: searchAbortPage.signal, limit: 25 });
    if (my !== token || !remote) return;
    if (!items.length) {
      remote.innerHTML = local.length ? '' : state('No music found', `Nothing matched \u201c${q}\u201d. Try another tab or spelling.`);
      return;
    }
    pageList = items;
    remote.innerHTML = kind === 'songs'
      ? rows(items, { radioSeed: true, showPlays: true })
      : `<div class="grid">${items.map((t) => card(t)).join('')}</div>`;
    markCur();
  } catch (err) {
    if (err && err.name === 'AbortError') return;
    if (my === token && remote) remote.innerHTML = state('Search hiccup', 'Couldn\u2019t reach the music service.', retry);
  }
}

const livePageSearch = debounce((q) => {
  const kind = LS.get('sk', 'all');
  const cleanQ = q.trim();
  const desired = cleanQ ? `#/search?q=${encodeURIComponent(cleanQ)}` : '#/search';
  if (location.hash !== desired) history.replaceState(null, '', desired);
  if ($('topQ')) { $('topQ').value = q; $('topClear').hidden = !q; }
  runSearchResults(cleanQ, kind, token);
}, CONFIG.searchDebounceMs);

async function search(q) {
  const my = token;
  const kind = LS.get('sk', 'all');
  if ($('topQ')) { $('topQ').value = q; $('topClear').hidden = !q; }
  put(`<h1 class="pg">Search</h1>
    <form class="top__search top__search--big" id="bigForm" role="search">
      ${ic('search')}
      <input id="bigQ" type="search" value="${E(q)}" placeholder="Type a song, artist, album or viral sound..." autocomplete="off" aria-label="Search">
      <button class="search__clear" id="bigClear" type="button" aria-label="Clear search"${q ? '' : ' hidden'}>${ic('x')}</button>
    </form>
    <div class="chips chips--scroll" role="tablist">${['all', 'songs', 'artists', 'albums', 'playlists'].map((k) =>
      `<button class="chip${k === kind ? ' on' : ''}" type="button" role="tab" aria-selected="${k === kind}" data-kind="${k}">${k[0].toUpperCase() + k.slice(1)}</button>`
    ).join('')}</div>
    <div id="res"></div>`, { transition: false });

  const bq = $('bigQ');
  bq.addEventListener('input', () => {
    $('bigClear').hidden = !bq.value;
    livePageSearch(bq.value);
  });
  $('bigClear').addEventListener('click', () => {
    bq.value = '';
    $('bigClear').hidden = true;
    history.replaceState(null, '', '#/search');
    if ($('topQ')) { $('topQ').value = ''; $('topClear').hidden = true; }
    bq.focus();
    renderSearchEmpty($('res'));
  });
  if (!q) {
    renderSearchEmpty($('res'));
    setTimeout(() => bq.focus(), 40);
    return;
  }
  await runSearchResults(q, kind, my);
}

/* ---------- library, playlists, queue ---------- */
function library() {
  put(`<h1 class="pg">Your Library</h1>${guestBox('Sign in to sync your library & taste profile.')}<div class="grid">
    <a class="card" href="#/liked"><span class="card__img" style="display:grid;place-items:center;background:var(--grad);color:#fff">${ic('heart')}</span><b>Liked Songs</b><small>${likes.length} songs</small></a>
    <a class="card" href="#/recent"><span class="card__img" style="display:grid;place-items:center">${ic('clock')}</span><b>Recently Played</b><small>${recent.length} songs</small></a>
    <a class="card" href="#/playlists"><span class="card__img" style="display:grid;place-items:center">${ic('list')}</span><b>Your Playlists</b><small>${pls.length} playlists</small></a>
    <a class="card" href="#/queue"><span class="card__img" style="display:grid;place-items:center">${ic('radio')}</span><b>Queue &amp; Radio</b><small>${player.tracks.length} songs</small></a>
  </div>
  ${likes.length + recent.length + pls.length ? '' : state('Your library is waiting for its first song.', 'Like a song or create a playlist and it shows up here.')}`);
}

function songsPage(title, list, empty, sub, opts = {}) {
  pageList = list;
  put(list.length
    ? hero(list[0].artwork, title, sub) + `<div style="height:14px"></div>${rows(list, opts)}`
    : `<h1 class="pg">${E(title)}</h1>${state(empty[0], empty[1])}`);
  markCur();
}
const liked = () => songsPage('Liked Songs', likes, ['No liked songs yet.', 'Tap the heart on any song to save it here.'], `${likes.length} songs`, { radioSeed: false });
const recentPage = () => songsPage('Recently Played', recent, ['Nothing played yet.', 'Songs you listen to will show up here.'], `${recent.length} songs`, { radioSeed: true });

function queuePage({ scrollTop = true } = {}) {
  const cur = player.current;
  const up = player.getUpcoming();
  const userQ = up.filter((x) => !x.track.auto);
  const radioQ = up.filter((x) => x.track.auto);

  const qRows = (arr) => `<div class="rows">${arr.map(({ track: t, orderPos }, i) => {
    const d = player.durationOf(t);
    return `<div class="row" data-src="${E(t.src)}">
      <span class="row__n" data-n="${i + 1}">${i + 1}</span>
      <button class="row__main" type="button" data-qplay="${orderPos}">${img(t.artworkSmall || t.artwork, '', 48)}<span class="row__t"><b>${E(t.title)}</b><small>${E(t.group || '')}${t.auto ? ' \u00b7 Taste Radio' : ''}</small></span></button>
      <span class="row__d">${d ? fmtTime(d) : ''}</span>
      <div class="qctrls">
        ${orderPos > player.pos + 1 ? `<button class="ctl ctl--sm" type="button" data-qmove="${orderPos}:-1" aria-label="Move up">${ic('up')}</button>` : ''}
        <button class="ctl ctl--sm" type="button" data-qrm="${orderPos}" aria-label="Remove">${ic('x')}</button>
      </div>
    </div>`;
  }).join('')}</div>`;

  let h = `<div class="sechead"><h1 class="pg" style="margin:8px 0">Queue &amp; Radio</h1>
    <div class="chips" style="margin:0">
      <button class="chip${player.autoplay ? ' on' : ''}" type="button" data-toggle-auto>${ic('radio')}Autoplay: ${player.autoplay ? 'ON' : 'OFF'}</button>
      ${cur ? `<button class="chip" type="button" data-refresh-radio>${ic('sparkle')}Refresh Radio</button>` : ''}
      ${up.length ? `<button class="chip" type="button" data-clear-q>${ic('trash')}Clear Upcoming</button>` : ''}
    </div></div>`;

  if (cur) {
    h += `<h2 class="sec">Now Playing</h2>${rows([cur], { radioSeed: false })}`;
  }
  if (userQ.length) {
    h += `<h2 class="sec">Next in Queue (${userQ.length})</h2>${qRows(userQ)}`;
  }
  if (radioQ.length) {
    h += `<h2 class="sec">${ic('sparkle')} Autoplay Radio \u00b7 Based on your taste (${radioQ.length})</h2>${qRows(radioQ)}`;
  }
  if (!cur && !up.length) {
    h += state('Queue is empty.', 'Play a song from Home or Search and Taste Radio will keep the vibe going.');
  }
  put(h, { transition: false, scrollTop });
  markCur();
}

function playlists() {
  put(`<h1 class="pg">Playlists</h1>
    <button class="btn btn--pri" type="button" data-newpl>${ic('plus')}New playlist</button>
    ${user ? '' : '<p class="muted" style="margin-top:10px">Playlists are saved on this device. Sign in to sync everywhere.</p>'}
    <h2 class="sec">Your playlists</h2>` +
    (pls.length
      ? `<div class="grid">${pls.map((p) => `<a class="card" href="#/pl/${E(encodeURIComponent(p.id))}"><span class="card__img">${img(p.tracks[0] && p.tracks[0].artwork)}</span><b>${E(p.name)}</b><small>${p.tracks.length} songs</small></a>`).join('')}</div>`
      : state('Add some music and make it yours.', 'Create a playlist, then tap \u22ef on any song.')));
}

function plPage(id) {
  const p = pls.find((x) => x.id === id);
  if (!p) { location.hash = '#/playlists'; return; }
  pageList = p.tracks;
  put((p.tracks.length ? hero(p.tracks[0].artwork, p.name, `Your Playlist \u00b7 ${p.tracks.length} songs`) : `<h1 class="pg">${E(p.name)}</h1>`) +
    `<div class="chips" style="margin-top:14px"><button class="chip" type="button" data-rename="${E(id)}">Rename</button><button class="chip" type="button" data-delpl="${E(id)}">${ic('trash')}Delete</button></div>` +
    (p.tracks.length ? rows(p.tracks, { rm: true }) : state('Add some music and make it yours.', 'Tap \u22ef on any song to add it here.')));
  markCur();
}

/* ---------- deep-linkable artist / album / playlist detail ---------- */
async function detail(rawSrc) {
  const my = token;
  const src = String(rawSrc || '');
  const colonIdx = src.indexOf(':');
  const cached = ents.get(src);
  const kind = (cached && cached.kind) || (colonIdx > 0 ? src.slice(0, colonIdx) : '');
  const seokey = (cached && cached.seokey) || (colonIdx > 0 ? src.slice(colonIdx + 1) : '');
  if (!kind || !seokey || !['artist', 'album', 'playlist'].includes(kind)) {
    location.hash = '#/home';
    return;
  }

  put(`<h1 class="pg">${E((cached && cached.title) || 'Loading\u2026')}</h1><div class="sk" style="height:180px;border-radius:24px;margin-bottom:14px"></div>${'<div class="sk sk--row"></div>'.repeat(6)}`);
  try {
    let meta;
    if (kind === 'artist') meta = await getArtistDetails(seokey, cached && cached.title);
    else if (kind === 'album') meta = await getAlbumDetails(seokey, cached && cached.title);
    else meta = await getPlaylistDetails(seokey, { limit: 60 });
    if (my !== token) return;

    const list = meta.tracks || [];
    pageList = list;
    let eyebrow = kind === 'artist' ? 'Artist' : kind === 'album' ? 'Album' : 'Playlist';
    if (kind === 'artist' && meta.followerCount) eyebrow = `${meta.isVerified ? '\u2713 Verified Artist' : 'Artist'} \u00b7 ${fmtCount(meta.followerCount)} followers`;
    if (kind === 'album') eyebrow = [meta.year ? String(meta.year) : '', meta.group || 'Album', `${list.length} songs`].filter(Boolean).join(' \u00b7 ');
    if (kind === 'playlist') eyebrow = `Playlist \u00b7 ${list.length} songs`;

    const radioBtn = list.length ? `<button class="btn btn--ghost" style="width:auto" type="button" data-radio-page>${ic('radio')}Radio</button>` : '';
    const art = meta.artwork || (cached && cached.artwork) || (list[0] && list[0].artwork) || '';
    const desc = meta.bio ? `<p class="detail__bio">${E(meta.bio.slice(0, 260))}${meta.bio.length > 260 ? '\u2026' : ''}</p>` : '';

    put(
      hero(art, meta.title || meta.name || (cached && cached.title) || 'Music', eyebrow, kind === 'artist' ? 'hero--artist' : '', radioBtn) +
      desc +
      `<h2 class="sec">${kind === 'artist' ? 'Popular Songs' : 'Songs'}</h2>` +
      (list.length ? rows(list, { showPlays: true }) : state('No songs found', 'This item has no playable songs right now.'))
    );
    markCur();
  } catch {
    if (my === token) put(state('Something went wrong.', 'We couldn\u2019t open this page.', retry));
  }
}

/* ---------- settings, profile, about, developer ---------- */
function settings() {
  const th = LS.get('theme', 'dark');
  const q = CONFIG.quality;
  const xf = player.crossfadeSec;
  const chips = (name, vals, cur, labelFn = (v) => String(v)[0].toUpperCase() + String(v).slice(1)) =>
    `<div class="chips">${vals.map((v) => `<button class="chip${String(v) === String(cur) ? ' on' : ''}" type="button" data-set="${name}:${v}" aria-pressed="${String(v) === String(cur)}">${E(labelFn(v))}</button>`).join('')}</div>`;

  put(`<h1 class="pg">Settings</h1>
  <div class="panelbox"><h2>Account</h2><p class="muted">${user ? E(user.email) : 'Guest mode. Data stays safely on this device.'}</p>${user ? '<button class="chip" style="margin-top:8px" type="button" data-logout>Log out</button>' : `<button class="btn btn--google" style="width:auto;margin-top:10px" type="button" data-signin>${ic('google')}Continue with Google</button>`}</div>
  <div class="panelbox"><h2>Appearance</h2>${chips('theme', ['dark', 'light', 'system'], th)}</div>
  <div class="panelbox"><h2>Audio Quality</h2>${chips('quality', ['low', 'medium', 'high'], q, (v) => v === 'high' ? 'High (320 kbps)' : v === 'medium' ? 'Medium (160 kbps)' : 'Low (96 kbps)')}<p class="muted">Applies to the next song you play.</p></div>
  <div class="panelbox"><h2>Smart Autoplay Radio</h2>${chips('autoplay', ['on', 'off'], player.autoplay ? 'on' : 'off', (v) => v === 'on' ? 'Enabled' : 'Off')}<p class="muted">Automatically queues similar songs matching your taste when a track or list plays.</p></div>
  <div class="panelbox"><h2>Smooth Transitions (Crossfade)</h2>${chips('xfade', [0, 2, 3, 5, 8], xf, (v) => v === 0 ? 'Off' : `${v}s`)}<p class="muted">Dual-deck equal-power fade between songs. Automatically bypassed if device volume is locked.</p></div>
  <div class="panelbox"><h2>Keyboard Shortcuts</h2><p class="muted"><b>Space</b> Play / Pause &nbsp;\u00b7&nbsp; <b>\u2190 / \u2192</b> Seek 5s &nbsp;\u00b7&nbsp; <b>/</b> Search &nbsp;\u00b7&nbsp; <b>Esc</b> Close panel</p></div>
  <div class="panelbox"><h2>Data &amp; Backup</h2>
    <p class="muted" style="margin-bottom:10px">Likes, playlists, listening history &amp; taste signals are stored locally (and synced to Firebase when signed in).</p>
    <div class="chips">
      <button class="chip" type="button" data-export>${ic('download')}Export Backup</button>
      <label class="chip" style="cursor:pointer"><input type="file" id="importFile" accept="application/json" hidden>Import Backup</label>
      <button class="chip" type="button" data-clear-rq>Clear Search History</button>
      <button class="chip" type="button" data-reset-taste>Reset Taste Profile</button>
      <button class="chip chip--danger" type="button" data-clear>${ic('trash')}Clear All Data</button>
    </div>
  </div>
  <div class="panelbox"><h2>About</h2><a class="chip" href="#/about">About MusiShine v${E(CONFIG.version)}</a></div>`);

  const imp = $('importFile');
  if (imp) {
    imp.addEventListener('change', async () => {
      const f = imp.files && imp.files[0];
      if (!f) return;
      try {
        const parsed = JSON.parse(await f.text());
        if (Array.isArray(parsed.likes)) { likes = union(parsed.likes, likes, 'src'); LS.set('likes', likes); }
        if (Array.isArray(parsed.recent)) { recent = union(parsed.recent, recent, 'src').slice(0, 40); LS.set('recent', recent); }
        if (Array.isArray(parsed.pls)) { pls = union(parsed.pls, pls, 'id'); LS.set('pls', pls); }
        if (parsed.taste) taste.mergeData(parsed.taste);
        toast('Backup imported!');
        settings();
      } catch {
        toast('Invalid backup file.');
      }
    });
  }
}

function about() {
  put(`<h1 class="pg">About MusiShine</h1>
  <div class="panelbox">
    <p>MusiShine is a modern music streaming experience designed around discovery, Instagram viral hits, personalized taste radio, and buttery-smooth playback.</p>
    <div class="stats"><div><b>${E(CONFIG.version)}</b><span class="muted">Version</span></div><div><b>Anurag Haldhar</b><span class="muted">Developer</span></div></div>
    <p class="brand-word" style="font-size:20px">Music Streaming Platform</p>
  </div>
  <h2 class="sec">Credits</h2>
  <div class="panelbox"><p class="muted">Music catalogue &amp; charts: JioSaavn-compatible API (educational use). HLS fallback: hls.js. Sign-in &amp; cloud sync (when enabled): Firebase Auth &amp; Firestore with Google OAuth. Android wrapper: Capacitor &amp; WebToNative compatible. Typeface: Inter.</p></div>`);
}

function developer() {
  put(`<a class="chip" href="#/profile" style="margin-top:8px">\u2039 Profile</a><h1 class="pg" style="margin-top:14px">About Developer</h1>
  <div class="panelbox"><div class="devhero"><span class="devhero__ring"><img src="assets/img/developer.webp" alt="Anurag Haldhar" width="160" height="160"></span></div>
  <h2 style="font-size:24px;text-align:center">Anurag Haldhar</h2><p class="muted" style="text-align:center">Music \u2022 Code \u2022 Creativity</p>
  <p style="margin:12px 0">Hi, I\u2019m Anurag, a developer and music creator who enjoys building technology projects, creating music, writing, and exploring new ideas.</p>
  <div class="skills">${['Web Development', 'JavaScript', 'API Integration', 'Linux', 'Git & GitHub', 'Cloud & DevOps', 'UI/UX', 'Music Production', 'Audio Editing', 'Mixing & Mastering'].map((s) => `<span class="chip">${E(s)}</span>`).join('')}</div>
  <div class="socials"><a href="https://github.com/Morningstaronu" target="_blank" rel="noopener noreferrer" aria-label="GitHub">${ic('github')}</a><a href="https://www.instagram.com/onu._raag" target="_blank" rel="noopener noreferrer" aria-label="Instagram">${ic('insta')}</a><a href="https://youtube.com/@onuraag" target="_blank" rel="noopener noreferrer" aria-label="YouTube">${ic('yt')}</a></div></div>`);
}

function profile() {
  const n = user ? user.name : 'Guest User';
  const ts = taste.getSummary();
  const tasteCard = ts.hasSignals
    ? `<div class="panelbox">
        <div class="sechead" style="margin-bottom:8px"><h2>${ic('sparkle')} Your Taste Profile</h2><button class="chip chip--sm" type="button" data-reset-taste>Reset</button></div>
        <div class="stats" style="margin:6px 0 12px">
          <div><b>${ts.totalPlays}</b><span class="muted">Listens</span></div>
          <div><b>${ts.completionRate}%</b><span class="muted">Completion</span></div>
          <div><b>${ts.topLanguages[0] ? E(ts.topLanguages[0].language[0].toUpperCase() + ts.topLanguages[0].language.slice(1)) : '\u2014'}</b><span class="muted">Top Vibe</span></div>
        </div>
        ${ts.topArtists.length ? `<p class="muted" style="margin-bottom:6px">Favorite Artists</p><div class="chips">${ts.topArtists.map((a) => a.id ? `<a class="chip" href="#/open/artist:${E(encodeURIComponent(a.id))}">${E(a.name)}</a>` : `<a class="chip" href="#/search?q=${E(encodeURIComponent(a.name))}">${E(a.name)}</a>`).join('')}</div>` : ''}
      </div>`
    : `<div class="panelbox"><h2>${ic('sparkle')} Your Taste Profile</h2><p class="muted">Play a few songs and like your favorites — MusiShine automatically learns your artists, language, and mood to power your personalized radio.</p></div>`;

  put(`<h1 class="pg">Profile</h1>
  <div class="panelbox" style="display:flex;gap:16px;align-items:center"><span class="avatar" style="width:72px;height:72px;font-size:28px">${user && user.avatar ? img(user.avatar, '', 72) : E(n[0])}</span><div><h2 style="font-size:22px">${E(n)}</h2>${user ? `<p class="muted">${E(user.email)}</p>` : '<p class="muted">Guest Listener</p>'}</div></div>
  ${tasteCard}
  <a class="devcard" href="#/developer"><span class="devcard__ph"><img src="assets/img/developer.webp" alt="" width="72" height="72"></span><span class="devcard__t"><b>About Developer</b><small>Anurag Haldhar \u00b7 Music \u2022 Code \u2022 Creativity</small></span><svg aria-hidden="true" style="transform:rotate(-90deg)"><use href="#i-down"/></svg></a>
  ${user ? '' : guestBox('Sign in to sync your library & taste across devices.')}
  <div class="stats"><div><b>${likes.length}</b><span class="muted">Liked songs</span></div><div><b>${pls.length}</b><span class="muted">Playlists</span></div><div><b>${recent.length}</b><span class="muted">Recently played</span></div></div>
  <div class="chips"><a class="chip" href="#/settings">${ic('gear')}Settings</a>${user ? '<button class="chip" type="button" data-logout>Log out</button>' : ''}</div>`);
}

/* ---------- router ---------- */
function setTheme() {
  const t = LS.get('theme', 'dark');
  const r = t === 'system' ? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : t;
  document.documentElement.dataset.theme = r;
}

function route() {
  token++;
  closeSearchDrop();
  const [path, qs = ''] = location.hash.slice(2).split('?');
  const [name, arg] = path.split('/');
  const key = name || 'home';
  document.querySelectorAll('[data-r]').forEach((a) => {
    const on = a.dataset.r === key || (key === 'pl' && a.dataset.r === 'playlists');
    a.classList.toggle('on', on);
    if (on) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  const q = new URLSearchParams(qs).get('q') || '';
  const routes = {
    home,
    charts: () => chartsPage(decodeURIComponent(arg || 'indiaTop50')),
    library,
    liked,
    recent: recentPage,
    queue: queuePage,
    playlists,
    settings,
    about,
    developer,
    profile,
    search: () => search(q),
    pl: () => plPage(decodeURIComponent(arg || '')),
    open: () => detail(decodeURIComponent(path.slice(5))),
  };
  (routes[key] || home)();
}
addEventListener('hashchange', route);

/* ---------- delegated click handler ---------- */
document.addEventListener('click', async (e) => {
  const q = (s) => e.target.closest(s);
  let b;
  if ((b = q('[data-nav]'))) { location.hash = b.dataset.nav; return; }
  if ((b = q('[data-open-np]'))) { closeNp(); location.hash = '#/open/' + encodeURIComponent(b.dataset.openNp); return; }
  if ((b = q('[data-drop]'))) { const it = dropItems[+b.dataset.drop]; if (it) activateDropItem(it); return; }
  if ((b = q('[data-pickq]'))) {
    const term = b.dataset.pickq;
    saveRecentQ(term);
    closeSearchDrop();
    location.hash = `#/search?q=${encodeURIComponent(term)}`;
    return;
  }
  if ((b = q('[data-rm-rq]'))) {
    const rm = b.dataset.rmRq;
    recentQ = recentQ.filter((x) => x !== rm);
    LS.set('recentQ', recentQ);
    const res = $('res');
    if (res) renderSearchEmpty(res);
    return;
  }
  if ((b = q('[data-clear-rq]'))) {
    recentQ = [];
    LS.set('recentQ', recentQ);
    toast('Search history cleared.');
    if (currentRouteKey() === 'search' && !($('bigQ') && $('bigQ').value.trim())) renderSearchEmpty($('res'));
    if (!$('searchDrop').hidden) renderEmptyDrop();
    return;
  }
  if ((b = q('[data-qf]'))) {
    quickFilter = b.dataset.qf;
    LS.set('qf', quickFilter);
    document.querySelectorAll('[data-qf]').forEach((el) => {
      const on = el.dataset.qf === quickFilter;
      el.classList.toggle('on', on);
      el.setAttribute('aria-pressed', String(on));
    });
    loadQuickPicks(quickFilter, token);
    return;
  }
  if ((b = q('[data-play-quick]'))) {
    const list = cachedQuick.length ? cachedQuick : await getInstaViralTracks(quickFilter).catch(() => []);
    if (list.length) playList(list, 0);
    else toast('Viral tracks are still loading\u2026');
    return;
  }
  if ((b = q('[data-play-insta]'))) {
    const list = cachedInsta.length ? cachedInsta : await getInstaViralTracks('all').catch(() => []);
    if (list.length) playList(list, 0);
    else toast('Insta viral tracks are still loading\u2026');
    return;
  }
  if ((b = q('[data-refresh-chart]'))) {
    const ck = b.dataset.refreshChart;
    toast('Refreshing chart\u2026');
    getChart(ck, { limit: 50, fresh: true }).then(() => chartsPage(ck)).catch(() => toast('Refresh failed.'));
    return;
  }
  if ((b = q('[data-signin]'))) { signIn(); return; }
  if ((b = q('[data-like]'))) { const [k, i] = b.dataset.like.split(':'); const l = lists.get(+k); if (l && l[+i]) toggleLike(l[+i]); return; }
  if ((b = q('[data-more]'))) { const [k, i] = b.dataset.more.split(':'); const l = lists.get(+k); if (l && l[+i]) openSheet(l[+i]); return; }
  if ((b = q('[data-add]'))) { const [k, i] = b.dataset.add.split(':'); const l = lists.get(+k); if (l && l[+i]) addToPlaylist(l[+i]); return; }
  if ((b = q('[data-rm]'))) {
    const plId = decodeURIComponent((location.hash.slice(2).split('?')[0].split('/')[1]) || '');
    const p = pls.find((x) => x.id === plId);
    if (p) { p.tracks.splice(+b.dataset.rm, 1); LS.set('pls', pls); plPage(p.id); }
    return;
  }
  if ((b = q('[data-qplay]'))) {
    const op = +b.dataset.qplay;
    if (op >= 0 && op < player.order.length) {
      player.pos = op;
      player.load(player.order[op], { play: true, fadeMs: player.crossfadeSec > 0 ? 320 : 0 });
    }
    return;
  }
  if ((b = q('[data-qrm]'))) { player.removeAt(+b.dataset.qrm); return; }
  if ((b = q('[data-qmove]'))) {
    const [posStr, dStr] = b.dataset.qmove.split(':');
    const fp = +posStr;
    player.moveInQueue(fp, fp + (+dStr));
    return;
  }
  if ((b = q('[data-toggle-auto]'))) {
    const next = !player.autoplay;
    player.setAutoplay(next);
    LS.set('autoplay', next);
    toast(next ? 'Smart Autoplay Radio ON' : 'Autoplay Radio OFF');
    if (currentRouteKey() === 'queue') queuePage();
    return;
  }
  if ((b = q('[data-refresh-radio]'))) {
    if (player.current) queueRadioFor(player.current, { force: true, silent: false, replaceAuto: true });
    return;
  }
  if ((b = q('[data-clear-q]'))) { player.clearUpcoming(); toast('Upcoming queue cleared.'); return; }
  if ((b = q('[data-radio-page]'))) { if (pageList.length) startRadio(pageList[0]); return; }
  if ((b = q('[data-l]'))) {
    const l = lists.get(+b.dataset.l);
    if (l) playList(l, +b.dataset.i, { radioSeed: b.dataset.rseed === '1' });
    return;
  }
  if ((b = q('[data-open]'))) { location.hash = '#/open/' + encodeURIComponent(b.dataset.open); return; }
  if ((b = q('[data-playall]'))) { player.setShuffle(false); if (pageList.length) { player.setTracks(pageList, { keepCurrent: false }); player.playIndex(0); } return; }
  if ((b = q('[data-shuffleall]'))) { if (pageList.length) { player.setTracks(pageList, { keepCurrent: false }); player.setShuffle(true); player.playIndex(Math.floor(Math.random() * pageList.length)); } return; }
  if ((b = q('[data-kind]'))) { LS.set('sk', b.dataset.kind); route(); return; }
  if ((b = q('[data-retry]'))) { route(); return; }
  if ((b = q('[data-newpl]'))) { const p = await newPlaylist(); if (p) playlists(); return; }
  if ((b = q('[data-rename]'))) {
    const p = pls.find((x) => x.id === b.dataset.rename);
    if (!p) return;
    const r = await ask(`<h2>Rename playlist</h2><input type="text" name="n" maxlength="60" value="${E(p.name)}" aria-label="Playlist name" required><button class="btn btn--pri" value="ok">Save</button>`);
    const n = (r.fd.get('n') || '').trim();
    if (r.v === 'ok' && n) { p.name = n.slice(0, 60); LS.set('pls', pls); plPage(p.id); }
    return;
  }
  if ((b = q('[data-delpl]'))) {
    const r = await ask('<h2>Delete this playlist?</h2><p class="muted">This can\u2019t be undone.</p><button class="btn btn--pri" value="del">Delete</button><button class="btn btn--ghost" value="x">Cancel</button>');
    if (r.v === 'del') { pls = pls.filter((x) => x.id !== b.dataset.delpl); LS.set('pls', pls); location.hash = '#/playlists'; }
    return;
  }
  if ((b = q('[data-set]'))) {
    const [k, v] = b.dataset.set.split(':');
    if (k === 'theme') { LS.set('theme', v); setTheme(); }
    else if (k === 'quality') { CONFIG.quality = v; LS.set('q', v); toast(`Audio quality set to ${v}.`); }
    else if (k === 'autoplay') { const on = v === 'on'; player.setAutoplay(on); LS.set('autoplay', on); }
    else if (k === 'xfade') { const sec = Number(v) || 0; player.setCrossfade(sec); LS.set('xfade', sec); toast(sec ? `Crossfade set to ${sec}s.` : 'Crossfade turned off.'); }
    settings();
    return;
  }
  if ((b = q('[data-export]'))) {
    const blob = new Blob([JSON.stringify({ app: 'MusiShine', version: CONFIG.version, exportedAt: Date.now(), likes, recent, pls, taste: taste.exportData() }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `musishine-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
    toast('Backup downloaded.');
    return;
  }
  if ((b = q('[data-reset-taste]'))) {
    const r = await ask('<h2>Reset your taste profile?</h2><p class="muted">Your likes and playlists stay safe. Recommendations will start fresh.</p><button class="btn btn--pri" value="ok">Reset</button><button class="btn btn--ghost" value="x">Cancel</button>');
    if (r.v === 'ok') { taste.reset(); toast('Taste profile reset.'); route(); }
    return;
  }
  if ((b = q('[data-logout]'))) {
    try { await auth.signOut(); } catch { /* ignore */ }
    user = null;
    LS.set('signed', false);
    likes = [];
    recent = [];
    pls = [];
    taste.reset();
    CLOUD.forEach((k) => localStorage.removeItem('ms.' + k));
    applyUser();
    location.hash = '#/home';
    return;
  }
  if ((b = q('[data-clear]'))) {
    const r = await ask('<h2>Clear all data on this device?</h2><p class="muted">This removes your likes, playlists, recent history, search history, and taste profile from this browser.</p><button class="btn btn--pri" value="del">Clear Everything</button><button class="btn btn--ghost" value="x">Cancel</button>');
    if (r.v === 'del') {
      likes = [];
      recent = [];
      pls = [];
      recentQ = [];
      taste.reset();
      ['likes', 'recent', 'pls', 'recentQ'].forEach((k) => LS.set(k, []));
      toast('All local data cleared.');
      settings();
    }
  }
});

// Desktop right-click context menu on song rows
document.addEventListener('contextmenu', (e) => {
  const row = e.target.closest('.row');
  if (!row) return;
  const moreBtn = row.querySelector('[data-more]');
  if (!moreBtn) return;
  e.preventDefault();
  const [k, i] = moreBtn.dataset.more.split(':');
  const l = lists.get(+k);
  if (l && l[+i]) openSheet(l[+i]);
});

document.addEventListener('submit', (e) => {
  if (e.target.id === 'bigForm') {
    e.preventDefault();
    const q = $('bigQ').value.trim();
    if (!q) return;
    saveRecentQ(q);
    location.hash = `#/search?q=${encodeURIComponent(q)}`;
  }
});

async function newPlaylist(first) {
  const r = await ask('<h2>New playlist</h2><input type="text" name="n" maxlength="60" placeholder="Name your playlist" aria-label="Playlist name" required><button class="btn btn--pri" value="ok">Create</button>');
  const n = (r.fd.get('n') || '').trim();
  if (r.v !== 'ok' || !n) return null;
  const p = { id: 'p' + Date.now().toString(36), name: n.slice(0, 60), tracks: first ? [slim(first)] : [] };
  pls = [p, ...pls];
  LS.set('pls', pls);
  return p;
}

async function addToPlaylist(t) {
  const r = await ask(`<h2>Add to playlist</h2>${pls.map((p) => `<button class="btn btn--ghost" value="${E(p.id)}">${E(p.name)}</button>`).join('')}<button class="btn btn--pri" value="new">${ic('plus')}New playlist</button>`);
  if (r.v === 'new') { if (await newPlaylist(t)) toast('Added to your new playlist.'); return; }
  const p = pls.find((x) => x.id === r.v);
  if (!p) return;
  if (p.tracks.some((x) => x.src === t.src)) { toast('Already in this playlist.'); return; }
  p.tracks.push(slim(t));
  LS.set('pls', pls);
  toast(`Added to ${p.name}.`);
}

/* ---------- account + boot ---------- */
function applyUser() {
  const n = user ? user.name : 'Guest';
  const av = user && user.avatar ? img(user.avatar, '', 36) : E(n[0]);
  $('sideName').textContent = n;
  $('sideAv').innerHTML = av;
  $('topAv').innerHTML = av;
}

function enter() {
  $('welcome').hidden = true;
  $('app').hidden = false;
  applyUser();
  // Avoid double route() when setting hash for the first time
  if (!location.hash) {
    history.replaceState(null, '', '#/home');
  }
  route();
}

$('guestBtn').addEventListener('click', () => {
  LS.set('mode', 'guest');
  enter();
});
matchMedia('(prefers-color-scheme: light)').addEventListener('change', setTheme);

(async function boot() {
  warmUp();
  setTheme();
  uiMode();
  uiVol();
  uiState();
  uiTrack();
  if (LS.get('signed', false) || LS.get('mode', '') === 'guest') enter();
  else $('welcome').hidden = false;
  if (window.msReady) window.msReady();

  const u = await auth.getUser();
  if (u) {
    user = u;
    LS.set('signed', true);
    await syncIn();
    applyUser();
    if ($('app').hidden) enter();
    else route();
  } else if (LS.get('signed', false)) {
    LS.set('signed', false);
  }
})();
