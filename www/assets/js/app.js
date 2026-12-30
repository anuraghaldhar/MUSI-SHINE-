import { CONFIG } from './config.js?v=33';
import { $, fmtTime, escapeHtml as E } from './utils.js?v=14';
import { loadLibrary, fetchInstaViral, searchAll, openEntity, warmUp, clearUrlCache } from './library.js?v=33';
import { Player } from './player.js?v=43';
import { Boost } from './boost.js?v=14';
import { TasteEngine } from './taste.js?v=33';
import * as auth from './auth.js?v=14';

/* ---------- storage & cloud sync ---------- */
const LS = {
  get: (k, d) => { try { const v = JSON.parse(localStorage.getItem('ms.' + k)); return v == null ? d : v; } catch { return d; } },
  set: (k, v) => {
    try { localStorage.setItem('ms.' + k, JSON.stringify(v)); } catch { /* full or blocked */ }
    if (user && CLOUD.includes(k)) pushCloud(k, v);
  },
};
const CLOUD = ['likes', 'recent', 'pls', 'taste'];
const dirty = {}; let pt = 0;
function pushCloud(k, v) {
  dirty[k] = v; clearTimeout(pt);
  pt = setTimeout(() => {
    const d = { ...dirty };
    for (const x in dirty) delete dirty[x];
    auth.cloudSave(user.id, d).catch(() => toast('Couldn\u2019t sync right now. Saved on this device.'));
  }, 1200);
}
const union = (a, b, key) => {
  const seen = new Set(), out = [];
  for (const x of [...a, ...b]) {
    const id = x[key];
    if (!seen.has(id)) { seen.add(id); out.push(x); }
  }
  return out;
};
async function syncIn() {
  try {
    const c = (await auth.cloudLoad(user.id)) || {};
    likes = union(c.likes || [], likes, 'src');
    recent = union(c.recent || [], recent, 'src').slice(0, 40);
    pls = union(c.pls || [], pls, 'id');
    if (c.taste) taste.mergeCloud(c.taste);
    localStorage.setItem('ms.likes', JSON.stringify(likes));
    localStorage.setItem('ms.recent', JSON.stringify(recent));
    localStorage.setItem('ms.pls', JSON.stringify(pls));
    await auth.cloudSave(user.id, { likes, recent, pls, taste: taste.data }, { name: user.name, email: user.email });
  } catch {
    toast('Signed in, but sync failed. Your data is safe on this device.');
  }
}

const slim = (t) => ({ src: t.src, trackId: t.trackId, title: t.title, group: t.group, artwork: t.artwork, duration: t.duration });
let likes = LS.get('likes', []), recent = LS.get('recent', []), pls = LS.get('pls', []);
let user = null, token = 0;
let viralCat = LS.get('viralCat', 'all');
let searchAbort = null;
let searchDebounce = 0;
let autoFetching = false;
let sleepTimer = 0;
let sleepEndAt = 0;

const taste = new TasteEngine({
  onSync: (data) => { if (user) pushCloud('taste', data); },
});

const DEF = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4c2a9a"/><stop offset="1" stop-color="#9d2a68"/></linearGradient></defs><rect width="10" height="10" fill="url(#g)"/><path d="M4 6.8V3l3-.6v3.8" fill="none" stroke="#fff" stroke-opacity=".8" stroke-width=".5"/><circle cx="3.3" cy="6.9" r=".8" fill="#fff" fill-opacity=".8"/><circle cx="6.3" cy="6.3" r=".8" fill="#fff" fill-opacity=".8"/></svg>');
const isLiked = (t) => !!t && likes.some((x) => x.src === t.src);
const ic = (n) => `<svg aria-hidden="true"><use href="#i-${n}"/></svg>`;
const img = (u, cls = '') => `<img${cls ? ` class="${cls}"` : ''} src="${E(u || DEF)}" alt="" loading="lazy" decoding="async" width="160" height="160" onerror="this.onerror=null;this.src='${DEF}'">`;

/* ---------- toast + dialog ---------- */
let tt = 0;
function toast(m, ms = 2800) {
  const t = $('toast');
  t.textContent = m;
  t.classList.add('on');
  clearTimeout(tt);
  tt = setTimeout(() => t.classList.remove('on'), ms);
}
function ask(html) {
  const m = $('modal'), b = $('modalBody');
  return new Promise((res) => {
    b.innerHTML = html; m.returnValue = '';
    m.addEventListener('close', () => res({ v: m.returnValue, fd: new FormData(b) }), { once: true });
    m.showModal();
  });
}
async function signIn() {
  if (!auth.authReady()) {
    await ask('<h2>Google sign-in isn\u2019t set up yet</h2><p class="muted">Add the Firebase config in <code>assets/js/config.js</code> to enable cloud sync. Until then, Guest mode has everything.</p><button class="btn btn--pri" value="ok">Got it</button>');
    return;
  }
  try {
    user = await auth.signInGoogle();
    LS.set('signed', true);
    await syncIn();
    enter();
    toast(`Welcome, ${user.name.split(' ')[0]}!`);
  } catch (e) {
    toast(e && e.code === 'auth/popup-closed-by-user' ? 'Sign-in cancelled.' : 'Sign-in failed. Please try again.');
  }
}

/* ---------- player ---------- */
const audio = new Audio();
window.msAudio = audio; // used by lyrics.js
const boost = new Boost(audio, CONFIG.musicBoost);
if (!(window.Hls && window.Hls.isSupported())) boost.failed = true;
audio.addEventListener('play', () => boost.resume());
['pointerup', 'keydown'].forEach((ev) => window.addEventListener(ev, () => boost.enable(), { capture: true, passive: true }));

let lastListened = '';
const initAutoplay = LS.get('autoplay', true); // on unless the user turns it off
const initCrossfade = LS.get('crossfade', CONFIG.crossfade);
const player = new Player(audio, { fadeMs: CONFIG.fadeMs, crossfade: initCrossfade });
player.autoplay = initAutoplay;

const sv = parseFloat(localStorage.getItem('ms.vol'));
const startVol = Number.isFinite(sv) ? Math.min(Math.max(sv, 0), 1) : CONFIG.defaultMusicVolume;
player.setVolume(startVol);

function playList(list, i) {
  // from Search: play the chosen song, then same-mood songs instead of other versions of it
  if (['search', 'home', 'explore'].includes(currentRouteKey()) && player.autoplay && list[i]) {
    lastSearch = decodeURIComponent((currentRouteKey() === 'search' ? location.hash.split('q=')[1] || '' : '').split('&')[0]);
    player.setTracks([list[i]]);
    player.playIndex(0);
    fillAutoplayQueue(list[i]);
    return;
  }
  lastSearch = '';
  if (player.tracks !== list) player.setTracks(list);
  player.playIndex(i);
}
const lists = new Map(); let lid = 0;
const reg = (l) => { lists.set(++lid, l); if (lists.size > 80) lists.delete(lists.keys().next().value); return lid; };
const ents = new Map();

const paint = (el) => el.style.setProperty('--p0', `${(el.value / (el.max || 1)) * 100}%`);
const seeks = [[$('seek'), $('tCur'), $('tDur')], [$('npSeek'), $('npCur'), $('npDur')]];
let dragging = false;
for (const [s, c] of seeks) {
  s.addEventListener('input', () => { dragging = true; paint(s); if (Number.isFinite(audio.duration)) c.textContent = fmtTime((s.value / 1000) * audio.duration); });
  s.addEventListener('change', () => { player.seek(s.value / 1000); dragging = false; });
}

function uiTime() {
  // count a song as listened after 30s, so skips do not steer the mix
  const cur = player.current;
  if (cur && audio.currentTime > 30 && cur.src !== lastListened) { lastListened = cur.src; taste.recordListen(cur); }
  if (dragging) return;
  const d = audio.duration, ok = Number.isFinite(d) && d > 0;
  const pct = ok ? Math.round((audio.currentTime / d) * 1000) : 0;
  for (const [s, c, dd] of seeks) {
    c.textContent = fmtTime(audio.currentTime);
    dd.textContent = ok ? fmtTime(d) : (player.current ? fmtTime(player.durationOf(player.current)) : '0:00');
    s.disabled = !ok; s.value = pct; paint(s);
  }
  const mp = $('miniProg');
  if (mp) mp.style.setProperty('--mp', `${ok ? (audio.currentTime / d) * 100 : 0}%`);
}

let suggest = null;
function uiTrack() {
  const t = player.current, sg = !t && suggest ? suggest.list[suggest.i] : null;
  $('pTitle').textContent = t ? t.title : (sg ? sg.title : 'Pick a song');
  $('pSub').textContent = t ? (t.group || 'MusiShine') : (sg ? (sg.group || 'MusiShine') : 'MusiShine');
  $('pArt').src = (t && t.artwork) || (sg && sg.artwork) || DEF;
  $('npArt').src = (t && t.artwork) || DEF;
  $('npTitle').textContent = t ? t.title : '-';
  $('npSub').textContent = t ? t.group : '';
  $('npSource').textContent = t && t.viral ? 'Trending' : (t && t.autoQueued ? 'Picked for your taste' : 'Now Playing');
  $('npBg').style.backgroundImage = t && t.artwork ? `url("${t.artwork.replace(/"/g, '%22')}")` : 'none';
  document.title = t ? `${t.title} \u00b7 MusiShine` : 'MusiShine - Music Streaming Platform';
  uiLike(); uiTime(); markCur();
}

function uiState() {
  const p = !audio.paused;
  for (const id of ['ply', 'plyMini', 'npPly']) {
    const b = $(id);
    b.querySelector('use').setAttribute('href', p ? '#i-pause' : '#i-play');
    b.setAttribute('aria-label', p ? 'Pause' : 'Play');
  }
  $('np').classList.toggle('is-playing', p);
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
  for (const id of ['autoBtn', 'npAuto']) {
    const b = $(id);
    if (b) b.setAttribute('aria-pressed', String(player.autoplay));
  }
}

function uiVol() {
  const v = audio.muted ? 0 : audio.volume;
  $('vol').value = Math.round(v * 100); paint($('vol'));
  $('mute').querySelector('use').setAttribute('href', v === 0 ? '#i-mute' : '#i-volume');
}

function uiLike() {
  const t = player.current, on = isLiked(t);
  for (const id of ['pLike', 'npLike']) {
    $(id).setAttribute('aria-pressed', String(on));
    $(id).setAttribute('aria-label', on ? 'Remove from Liked Songs' : 'Like');
  }
}

function markCur() {
  const c = player.current, p = !audio.paused;
  document.querySelectorAll('.row').forEach((r) => {
    const on = !!c && r.dataset.src === c.src;
    r.classList.toggle('cur', on);
    const n = r.querySelector('.row__n');
    if (n) n.innerHTML = on && p ? '<span class="eq" aria-hidden="true"><i></i><i></i><i></i></span>' : E(n.dataset.n);
  });
  document.querySelectorAll('.card[data-src]').forEach((k) => k.classList.toggle('cur', !!c && k.dataset.src === c.src));
  document.querySelectorAll('.qp').forEach((q) => {
    const on = !!c && q.dataset.src === c.src;
    q.classList.toggle('cur', on);
  });
}

/* ---------- smart autoplay radio ---------- */
let lastSearch = '';
async function fillAutoplayQueue(seedTrack, { playNow = false, notify = false } = {}) {
  if (autoFetching) return;
  autoFetching = true;
  try {
    const exclude = new Set([
      ...player.tracks.map((t) => t.src),
      ...recent.slice(0, 12).map((t) => t.src),
    ]);
    const recs = await taste.buildRecommendations(seedTrack, {
      searchAll,
      excludeSrcs: exclude,
      limit: 12,
      search: lastSearch,
      fallbackQueries: CONFIG.trendingSearches || [],
    });
    if (!recs.length) return;
    const prevLen = player.tracks.length;
    const added = player.appendTracks(recs);
    if (added > 0) {
      if (notify) null;
      if (playNow) player.playIndex(prevLen);
      if (currentRouteKey() === 'queue') queuePage();
    }
  } catch { /* silent fail so playback continues */ }
  finally { autoFetching = false; }
}

player.addEventListener('track', uiTrack);
player.addEventListener('tracks', uiTrack);
player.addEventListener('time', uiTime);
player.addEventListener('duration', uiTime);
player.addEventListener('state', uiState);
player.addEventListener('mode', uiMode);
player.addEventListener('volume', uiVol);
player.addEventListener('buffering', (e) => ['ply', 'npPly'].forEach((id) => $(id).classList.toggle('buf', !!e.detail)));
player.addEventListener('empty', () => toast('Pick a song to start listening.'));
player.addEventListener('blocked', () => toast('Tap play to start the music.'));
player.addEventListener('trackerror', (e) => toast(`Can\u2019t play \u201c${e.detail.title}\u201d. Skipping...`));
player.addEventListener('completed', (e) => taste.recordComplete(e.detail));
player.addEventListener('skip', (e) => {
  if (e.detail) taste.recordSkip(e.detail.track, e.detail.elapsed, e.detail.duration);
});
// keep about 10 songs: old ones leave from the front, new ones join at the end
player.addEventListener('track', () => {
  if (!player.autoplay || !player.current) return;
  setTimeout(async () => {
    player.trim(10);
    if (player.tracks.length - 1 - player.index <= 4) {
      await fillAutoplayQueue(player.current);
      player.trim(10);
    }
    if (currentRouteKey() === 'queue') queuePage();
  }, 300);
});
player.addEventListener('nearend', (e) => fillAutoplayQueue(e.detail, { playNow: false }));
player.addEventListener('needautoplay', (e) => fillAutoplayQueue(e.detail, { playNow: true, notify: true }));

let lastRec = '';
audio.addEventListener('playing', () => {
  const t = player.current;
  if (!t || t.src === lastRec) return;
  lastRec = t.src;
  recent = [slim(t), ...recent.filter((x) => x.src !== t.src)].slice(0, 40);
  LS.set('recent', recent);
  taste.recordPlayStart(t);
});

for (const id of ['ply', 'plyMini', 'npPly']) $(id).addEventListener('click', () => {
  if (!player.current && suggest) playList(suggest.list, suggest.i);
  else player.toggle();
});
for (const id of ['nxt', 'npNxt']) $(id).addEventListener('click', () => player.next());
for (const id of ['prv', 'npPrv']) $(id).addEventListener('click', () => player.prev());
for (const id of ['shuf', 'npShuf']) $(id).addEventListener('click', () => player.setShuffle(!player.shuffle));
for (const id of ['rep', 'npRep']) $(id).addEventListener('click', () => player.cycleRepeat());
for (const id of ['autoBtn', 'npAuto']) $(id).addEventListener('click', () => {
  const on = !player.autoplay;
  player.setAutoplay(on);
  LS.set('autoplay', on);
  toast(on ? 'Smart Autoplay Radio: On' : 'Smart Autoplay Radio: Off');
});

$('vol').addEventListener('input', () => {
  const v = $('vol').value / 100;
  audio.muted = false;
  player.setVolume(v);
  try { localStorage.setItem('ms.vol', String(v)); } catch { /* ignore */ }
});
$('mute').addEventListener('click', () => { audio.muted = !audio.muted; uiVol(); });
$('npOpen').addEventListener('click', () => {
  if (player.current) { $('np').hidden = false; $('npClose').focus(); }
  else if (suggest) { playList(suggest.list, suggest.i); $('np').hidden = false; }
  else toast('Pick a song to start listening.');
});
$('npClose').addEventListener('click', () => { $('np').hidden = true; });
for (const id of ['qBtn', 'npQ']) $(id).addEventListener('click', () => { $('np').hidden = true; location.hash = '#/queue'; });

/* ---------- Now Playing extra pills ---------- */
$('npRadio').addEventListener('click', async () => {
  if (!player.current) return;
  toast('Finding similar songs for your taste...');
  await fillAutoplayQueue(player.current, { playNow: false, notify: true });
});

const SPEEDS = [1, 1.25, 1.5, 0.75];
$('npSpeed').addEventListener('click', () => {
  const idx = (SPEEDS.indexOf(player.speed) + 1) % SPEEDS.length;
  const s = SPEEDS[idx];
  player.setSpeed(s);
  $('npSpeed').querySelector('span').textContent = `${s}x`;
  toast(`Playback speed: ${s}x`);
});

const SLEEP_OPTS = [0, 15, 30, 45, 60];
let sleepIdx = 0;
function updateSleepLabel() {
  if (!sleepEndAt) { $('npSleepTxt').textContent = 'Timer'; $('npSleep').setAttribute('aria-pressed', 'false'); return; }
  const left = Math.max(0, Math.ceil((sleepEndAt - Date.now()) / 60000));
  $('npSleepTxt').textContent = `${left}m`;
  $('npSleep').setAttribute('aria-pressed', 'true');
}
$('npSleep').addEventListener('click', () => {
  clearTimeout(sleepTimer);
  sleepIdx = (sleepIdx + 1) % SLEEP_OPTS.length;
  const mins = SLEEP_OPTS[sleepIdx];
  if (!mins) { sleepEndAt = 0; updateSleepLabel(); toast('Sleep timer off'); return; }
  sleepEndAt = Date.now() + mins * 60000;
  updateSleepLabel();
  toast(`Sleep timer set for ${mins} minutes`);
  sleepTimer = setTimeout(() => {
    player.pause();
    sleepEndAt = 0;
    sleepIdx = 0;
    updateSleepLabel();
    toast('Sleep timer ended. Playback paused.');
  }, mins * 60000);
});
setInterval(updateSleepLabel, 30000);

$('npShare').addEventListener('click', async () => {
  const t = player.current;
  if (!t) return;
  const text = `Listening to "${t.title}"${t.group ? ` by ${t.group}` : ''} on MusiShine`;
  const url = `${location.origin}${location.pathname}#/search?q=${encodeURIComponent(t.title)}`;
  if (navigator.share) {
    try { await navigator.share({ title: t.title, text, url }); return; } catch { /* cancelled */ }
  }
  try { await navigator.clipboard.writeText(`${text} - ${url}`); toast('Song link copied!'); }
  catch { toast('Could not copy link.'); }
});

/* ---------- Now Playing touch gestures (swipe down to close, left/right to skip) ---------- */
let touchStartX = 0, touchStartY = 0;
$('np').addEventListener('touchstart', (e) => {
  if (e.touches.length !== 1) return;
  touchStartX = e.touches[0].clientX;
  touchStartY = e.touches[0].clientY;
}, { passive: true });
$('np').addEventListener('touchend', (e) => {
  if (!touchStartY || e.target.closest('input')) return;
  const dx = e.changedTouches[0].clientX - touchStartX;
  const dy = e.changedTouches[0].clientY - touchStartY;
  touchStartX = 0; touchStartY = 0;
  if (dy > 90 && Math.abs(dy) > Math.abs(dx) * 1.4) { $('np').hidden = true; return; }
  if (Math.abs(dx) > 85 && Math.abs(dx) > Math.abs(dy) * 1.6) {
    if (dx < 0) player.next();
    else player.prev();
  }
}, { passive: true });

/* ---------- likes (fixed duplicate save bug) ---------- */
function toggleLike(t) {
  if (!t) return;
  const wasLiked = isLiked(t);
  if (wasLiked) {
    likes = likes.filter((x) => x.src !== t.src);
  } else {
    likes = [{ ...slim(t), added: Date.now() }, ...likes];
    if (!user && !sessionStorage.getItem('ms.likeHint')) {
      sessionStorage.setItem('ms.likeHint', '1');
      toast('Saved on this device. Sign in to sync everywhere.');
    }
  }
  LS.set('likes', likes);
  taste.recordLike(t, !wasLiked);
  uiLike();
  document.querySelectorAll('.row .like[data-like]').forEach((b) => {
    const r = b.closest('.row');
    if (r) b.setAttribute('aria-pressed', String(likes.some((x) => x.src === r.dataset.src)));
  });
}
$('pLike').addEventListener('click', () => toggleLike(player.current));
$('npLike').addEventListener('click', () => toggleLike(player.current));

document.addEventListener('keydown', (e) => {
  const tag = (e.target.tagName || '').toLowerCase(), typing = tag === 'input' || tag === 'textarea';
  if (e.key === '/' && !typing) { e.preventDefault(); if ($('topQ').offsetParent) $('topQ').focus(); else location.hash = '#/search'; return; }
  if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.code === 'Space' && tag !== 'button' && tag !== 'a') { e.preventDefault(); player.toggle(); }
  else if (e.key === 'ArrowRight' && tag !== 'button') player.seekBy(5);
  else if (e.key === 'ArrowLeft' && tag !== 'button') player.seekBy(-5);
  else if (e.key === 'Escape') $('np').hidden = true;
});
if ('mediaSession' in navigator) audio.addEventListener('play', () => { navigator.mediaSession.playbackState = 'playing'; });

/* ---------- templates ---------- */
function card(it, key, i) {
  if (it.kind) {
    ents.set(it.src, it);
    return `<button class="card${it.kind === 'artist' ? ' card--artist' : ''}" type="button" data-open="${E(it.src)}"><span class="card__img">${img(it.artwork)}</span><b>${E(it.title)}</b><small>${E(it.group)}</small></button>`;
  }
  return `<button class="card" type="button" data-l="${key}" data-i="${i}" data-src="${E(it.src)}" aria-label="Play ${E(it.title)}"><span class="card__img">${img(it.artwork)}<span class="card__play">${ic('play')}</span></span><b>${E(it.title)}</b><small>${E(it.group)}</small></button>`;
}
const shelf = (items) => { const k = reg(items); return `<div class="shelf">${items.map((t, i) => card(t, k, i)).join('')}</div>`; };

function quickGrid(items) {
  const k = reg(items);
  return `<div class="quick">${items.map((t, i) => `
    <button class="qp${player.current && player.current.src === t.src ? ' cur' : ''}" type="button" data-l="${k}" data-i="${i}" data-src="${E(t.src)}" aria-label="Play ${E(t.title)}">
      ${img(t.artwork)}
      <span class="qp__meta">
        <b>${E(t.title)}</b>
        <small>${E(t.group || 'Trending')}</small>
      </span>
      <span class="qp__play">${ic('play')}</span>
    </button>`).join('')}</div>`;
}

function rows(list, { rm = false, queueMode = false } = {}) {
  const k = reg(list);
  return `<div class="rows">${list.map((t, i) => {
    const d = player.durationOf(t);
    const autoBadge = queueMode && t.autoQueued ? '<span class="row__tag">For You</span>' : '';
    const rightBtns = queueMode
      ? `<div class="q-acts">
          ${i > 0 ? `<button class="like row__qbtn" type="button" data-qmv="${i}:-1" aria-label="Move up">${ic('up')}</button>` : ''}
          ${i < list.length - 1 ? `<button class="like row__qbtn" type="button" data-qmv="${i}:1" aria-label="Move down">${ic('down')}</button>` : ''}
          <button class="like rm" type="button" data-qrm="${i}" aria-label="Remove from queue">${ic('plus')}</button>
        </div>`
      : `<button class="like row__qbtn" type="button" data-qnext="${k}:${i}" title="Play next" aria-label="Play ${E(t.title)} next">${ic('playnext')}</button>` +
        (rm
          ? `<button class="like rm" type="button" data-rm="${i}" aria-label="Remove ${E(t.title)}">${ic('plus')}</button>`
          : `<button class="like" type="button" data-add="${k}:${i}" aria-label="Add ${E(t.title)} to a playlist">${ic('plus')}</button>`);
    return `<div class="row" data-src="${E(t.src)}">
      <span class="row__n" data-n="${i + 1}">${i + 1}</span>
      <button class="row__main" type="button" data-l="${k}" data-i="${i}" aria-label="Play ${E(t.title)}">
        ${img(t.artwork)}
        <span class="row__t"><b>${E(t.title)}${autoBadge}</b><small>${E(t.group)}</small></span>
      </button>
      <span class="row__d">${d ? fmtTime(d) : ''}</span>
      <button class="like" type="button" data-like="${k}:${i}" aria-pressed="${isLiked(t)}" aria-label="Like ${E(t.title)}">${ic('heart')}</button>
      ${rightBtns}
    </div>`;
  }).join('')}</div>`;
}

const skel = (n = 6) => `<div class="shelf">${'<div class="sk sk--card"></div>'.repeat(n)}</div>`;
const state = (t, s = '', extra = '') => `<div class="state"><b>${E(t)}</b><span>${E(s)}</span>${extra}</div>`;
const retry = '<button class="btn btn--pri" type="button" data-retry>Try again</button>';
const guestBox = (t) => user ? '' : `<div class="panelbox"><b>${E(t)}</b><p class="muted" style="margin:6px 0 12px">Browsing and playing stay free, no account needed.</p><button class="btn btn--google" style="width:auto" type="button" data-signin>${ic('google')}Continue with Google</button></div>`;
const hero = (art, title, sub, kind = '') => `<section class="hero ${kind}">${kind === 'hero--artist' ? `<span class="hero__ring">${img(art, 'hero__art')}</span>` : img(art, 'hero__art')}<div class="hero__txt"><p class="muted">${E(sub)}</p><h1>${E(title)}</h1><div class="acts"><button class="btn btn--pri" type="button" data-playall>${ic('play')}Play</button><button class="btn btn--ghost" style="width:auto" type="button" data-shuffleall>${ic('shuffle')}Shuffle</button></div></div></section>`;

let pageList = [];
const V = $('view');
function put(html, { transition = true } = {}) {
  const apply = () => { V.innerHTML = html; V.scrollTop = 0; };
  if (transition && document.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    return document.startViewTransition(apply).updateCallbackDone;
  }
  apply();
  return Promise.resolve();
}

/* ---------- pages ---------- */
function greet() {
  const h = new Date().getHours();
  const g = h < 12 ? 'Good Morning' : h < 17 ? 'Good Afternoon' : 'Good Evening';
  return `${g}${user ? ', ' + E(user.name.split(' ')[0]) : ''}`;
}

function homeHeroHtml() {
  return `<section class="brandhero" aria-label="Welcome to Musi Shine">
    <div class="brandhero__txt">
      <h1>${greet()}</h1>
      <p>Feel the music. Your picks are ready.</p>
      <button class="sec__act" type="button" data-quickradio>${ic('radio')} Taste Radio</button>
      <a class="brandhero__by" href="#/developer"><img src="assets/img/developer.webp" alt="" width="34" height="34"><span>by <b>Anurag Haldhar</b></span></a>
    </div>
    <svg class="mascot" viewBox="0 0 140 130" aria-hidden="true">
      <circle cx="68" cy="74" r="44" fill="#FFF9FC"/>
      <path d="M22 76a46 46 0 0 1 92 0" fill="none" stroke="#29243B" stroke-width="7" stroke-linecap="round"/>
      <rect x="14" y="64" width="18" height="34" rx="9" fill="#A78BFA"/><rect x="104" y="64" width="18" height="34" rx="9" fill="#A78BFA"/>
      <path d="M48 72q6-8 12 0M76 72q6-8 12 0M56 88q12 13 24 0" fill="none" stroke="#29243B" stroke-width="4" stroke-linecap="round"/>
      <circle cx="47" cy="86" r="6" fill="#F9A8D4"/><circle cx="89" cy="86" r="6" fill="#F9A8D4"/>
      <text class="n" x="112" y="30" font-size="28" fill="#29243B">&#9835;</text><path d="M24 14l3 8 8 3-8 3-3 8-3-8-8-3 8-3z" fill="#FDE68A"/>
    </svg>
  </section>`;
}

const VIRAL_TABS = [
  ['all', 'All Viral'],
  ['hindi', 'Hindi'],
  ['punjabi', 'Punjabi Beats'],
  ['global', 'Global Viral'],
];

async function loadViralSection(myToken) {
  const box = $('qpGrid');
  if (!box) return;
  box.innerHTML = '<div class="sk sk--row"></div>'.repeat(6);
  let items = [];
  try { items = await fetchInstaViral(viralCat); } catch { /* ignore */ }
  if (myToken !== token) return;
  if (!items.length) {
    box.innerHTML = state('Couldn\u2019t load trending songs', 'Check your connection and tap retry.', retry);
    return;
  }
  if (!player.current) {
    suggest = { list: items, i: 0 };
    uiTrack();
  }
  box.innerHTML = quickGrid(items.slice(0, 8));
}

async function home() {
  const my = token;
  const topArtist = taste.topArtists(1)[0];

  const HOME_SECTIONS = [
    ['taste', topArtist ? `Because you listen to ${topArtist.name}` : 'Picked For Your Taste', () =>
      taste.buildRecommendations(null, { searchAll, limit: 18, fallbackQueries: CONFIG.randomQueries })],
    ['trend', 'Trending Now in India', () => searchAll('songs', 'trending songs india 2026')],
    ['new', 'Fresh Releases', () => searchAll('songs', 'new hindi songs 2026')],
    ['arts', 'Popular Artists', async () => (await Promise.all(CONFIG.randomQueries.map((n) => searchAll('artists', n)
      .then((l) => l.find((x) => String(x.title || x.name).toLowerCase() === n.toLowerCase()) || l[0]).catch(() => null)))).filter(Boolean)],
    ['pls', 'Trending Playlists', () => searchAll('playlists', 'top hits 2026')],
    ['rec', 'Late Night & Romantic Vibes', () => searchAll('songs', 'romantic hindi songs')],
  ];

  let h = homeHeroHtml();
  // Quick Picks: Instagram Viral & Reels Trending
  h += `<section id="h-quick">
    <h2 class="sec">
      <span class="sec__head">Quick Picks</span>
    </h2>
    <div class="chips chips--scroll" role="tablist" aria-label="Viral categories">
      ${VIRAL_TABS.map(([id, label]) => `<button class="chip${viralCat === id ? ' on' : ''}" type="button" role="tab" aria-selected="${viralCat === id}" data-vcat="${id}">${E(label)}</button>`).join('')}
    </div>
    <div id="qpGrid">${'<div class="sk sk--row"></div>'.repeat(6)}</div>
  </section>`;

  if (recent.length) h += `<section id="h-recent"><h2 class="sec">Recently Played <a class="sec__act" href="#/recent">See all</a></h2>${shelf(recent.slice(0, 12))}</section>`;

  for (const [id, t] of HOME_SECTIONS) {
    h += `<section id="h-${id}"><h2 class="sec">${E(t)}</h2>${skel()}</section>`;
  }
  await put(h); // wait until the page is on screen before filling it
  if (my !== token) return;

  // Load Instagram Viral Quick Picks + all personalized shelves concurrently
  loadViralSection(my);

  let ok = 0;
  await Promise.all(HOME_SECTIONS.map(async ([id, , fn]) => {
    let items = [];
    try { items = await fn(); } catch { /* section hidden below */ }
    if (my !== token) return;
    const s = $('h-' + id);
    if (!s) return;
    if (!items.length) { s.remove(); return; }
    ok++;
    s.querySelector('.shelf').outerHTML = shelf(items.slice(0, 20));
  }));

  if (my === token && !ok && !recent.length) {
    put(`${homeHeroHtml()}${state('Something went wrong.', 'We couldn\u2019t reach the music service. Check your connection and try again.', retry)}`);
  }
}

/* ---------- Real-time live search ---------- */
function searchDiscoveryHtml() {
  const rec = taste.recentSearches;
  let out = '';
  if (rec.length) {
    out += `<div class="sblock"><div class="sblock__h">Recent searches <button class="sec__act" type="button" data-clrsrch>Clear</button></div><div class="chips">${rec.map((q) => `<button class="chip" type="button" data-sq="${E(q)}">${ic('clock')}${E(q)}<span class="chip__x" data-rmsq="${E(q)}" aria-label="Remove">\u00d7</span></button>`).join('')}</div></div>`;
  }
  out += `<div class="sblock"><div class="sblock__h">Trending in India</div><div class="chips">${(CONFIG.trendingSearches || []).map((q) => `<button class="chip" type="button" data-sq="${E(q)}">${ic('fire')}${E(q)}</button>`).join('')}</div></div>`;
  return out + `<div class="sblock"><div class="sblock__h">Moods</div>${moodsHtml()}</div>`;
}

async function runLiveSearch(q, kind, myToken) {
  const res = $('res');
  const status = $('sStatus');
  if (!res) return;
  const query = String(q || '').trim();
  if (!query) {
    if (status) status.textContent = '';
    res.innerHTML = searchDiscoveryHtml();
    return;
  }
  if (searchAbort) searchAbort.abort();
  searchAbort = new AbortController();
  const sig = searchAbort.signal;

  if (status) status.textContent = `Searching ${kind}...`;
  res.innerHTML = '<div class="sk sk--row"></div>'.repeat(5);

  try {
    const items = await searchAll(kind, query, { signal: sig });
    if (myToken !== token || sig.aborted) return;
    if (!items.length) {
      if (status) status.textContent = '';
      res.innerHTML = state('No music found', `Nothing matched \u201c${query}\u201d. Try another spelling or tab.`);
      return;
    }
    pageList = items;
    if (status) status.textContent = `${items.length} ${kind} found`;
    res.innerHTML = kind === 'songs' ? rows(items) : `<div class="grid">${items.map((t) => card(t)).join('')}</div>`;
    markCur();
    if (kind === 'songs') addRelated(items, res, sig, myToken);
  } catch (err) {
    if (err && err.name === 'AbortError') return;
    if (myToken === token) {
      if (status) status.textContent = '';
      res.innerHTML = state('Something went wrong.', 'The search didn\u2019t go through.', retry);
    }
  }
}

/* Spotify-style: after the matches, show more songs by the top result's artist */
async function addRelated(items, res, sig, myToken) {
  const artist = String(items[0].group || '').split(/,|&/)[0].trim();
  if (!artist) return;
  const found = await searchAll('songs', artist, { signal: sig }).catch(() => []);
  if (myToken !== token || sig.aborted || !res.isConnected) return;
  const seen = new Set(items.map((t) => t.title.toLowerCase()));
  const more = found.filter((t) => !seen.has(t.title.toLowerCase()) && seen.add(t.title.toLowerCase())).slice(0, 12);
  if (!more.length) return;
  res.insertAdjacentHTML('beforeend', `<h2 class="sec">More like this · ${E(artist)}</h2>${rows(more)}`);
  markCur();
}

async function search(q) {
  const my = token, kind = LS.get('sk', 'songs');
  put(`<h1 class="pg">Search</h1>
    <form class="top__search" id="bigForm" style="max-width:640px;margin-bottom:12px">
      ${ic('search')}
      <input id="bigQ" type="search" value="${E(q)}" placeholder="Type to search songs, artists, albums..." autocomplete="off" aria-label="Search">
      <button class="search__clr" type="button" id="bigClr" aria-label="Clear search" ${q ? '' : 'hidden'}>${ic('close')}</button>
    </form>
    <div class="chips" role="tablist">
      ${['songs', 'artists', 'albums', 'playlists'].map((k) => `<button class="chip${k === kind ? ' on' : ''}" type="button" role="tab" aria-selected="${k === kind}" data-kind="${k}">${k[0].toUpperCase() + k.slice(1)}</button>`).join('')}
    </div>
    <p class="s-status" id="sStatus" aria-live="polite"></p>
    <div id="res"></div>`, { transition: false });

  const bq = $('bigQ');
  const bc = $('bigClr');
  if (bq) {
    bq.addEventListener('input', () => {
      const val = bq.value;
      if (bc) bc.hidden = !val;
      if ($('topQ')) { $('topQ').value = val; $('topClr').hidden = !val; }
      clearTimeout(searchDebounce);
      searchDebounce = setTimeout(() => {
        const cleanQ = val.trim();
        history.replaceState(null, '', cleanQ ? `#/search?q=${encodeURIComponent(cleanQ)}` : '#/search');
        runLiveSearch(cleanQ, LS.get('sk', 'songs'), token);
      }, CONFIG.searchDebounceMs || 260);
    });
    if (!q) bq.focus();
  }
  if (bc) bc.addEventListener('click', () => {
    if (bq) { bq.value = ''; bq.focus(); }
    bc.hidden = true;
    if ($('topQ')) { $('topQ').value = ''; $('topClr').hidden = true; }
    history.replaceState(null, '', '#/search');
    runLiveSearch('', LS.get('sk', 'songs'), token);
  });

  if (q) taste.addSearch(q);
  await runLiveSearch(q, kind, my);
}

function library() {
  const tops = taste.topArtists(4);
  put(`<h1 class="pg">Your Library</h1>${guestBox('Sign in to sync your personal library & taste.')}
    <div class="grid">
      <a class="card" href="#/liked"><span class="card__img" style="display:grid;place-items:center;background:var(--grad)">${ic('heart')}</span><b>Liked Songs</b><small>${likes.length} songs</small></a>
      <a class="card" href="#/recent"><span class="card__img" style="display:grid;place-items:center">${ic('clock')}</span><b>Recently Played</b><small>${recent.length} songs</small></a>
      <a class="card" href="#/playlists"><span class="card__img" style="display:grid;place-items:center">${ic('list')}</span><b>Your Playlists</b><small>${pls.length} playlists</small></a>
      <a class="card" href="#/queue"><span class="card__img" style="display:grid;place-items:center">${ic('queue')}</span><b>Up Next Queue</b><small>${player.tracks.length} songs</small></a>
    </div>
    ${tops.length ? `<h2 class="sec">Your Top Taste Artists</h2><div class="chips">${tops.map((a) => `<button class="chip" type="button" data-sq="${E(a.name)}">${ic('spark')}${E(a.name)}</button>`).join('')}</div>` : ''}
    ${likes.length + recent.length + pls.length ? '' : state('Your library is waiting for its first song.', 'Like a song or make a playlist and it shows up here.')}`);
}

function songsPage(title, list, empty, sub) {
  pageList = list;
  put(list.length ? hero(list[0].artwork, title, sub) + `${playBar(list)}${rows(list)}` : `<h1 class="pg">${E(title)}</h1>${state(empty[0], empty[1])}`);
  markCur();
}
const liked = () => songsPage('Liked Songs', likes, ['Your library is waiting for its first song.', 'Tap the heart on any song to save it here.'], `${likes.length} songs`);
const recentPage = () => songsPage('Recently Played', recent, ['Nothing played yet.', 'Songs you listen to will show up here.'], `${recent.length} songs`);

function queuePage() {
  pageList = player.tracks;
  if (!player.tracks.length) {
    put(`<h1 class="pg">Up Next</h1>${state('Your queue is empty.', 'Pick any song or start Taste Radio to fill the queue.', '<button class="btn btn--pri" type="button" data-quickradio>Start Taste Radio</button>')}`);
    return;
  }
  put(`<h1 class="pg">Up Next</h1>
    <div class="chips">
      <button class="chip${player.autoplay ? ' on' : ''}" type="button" data-toggleauto>${ic('spark')}Autoplay: ${player.autoplay ? 'On' : 'Off'}</button>
      <button class="chip" type="button" data-fillradio>${ic('radio')}Add similar songs</button>
      <button class="chip" type="button" data-clearq>${ic('trash')}Clear queue</button>
    </div>
    ${rows(player.tracks, { queueMode: true })}`);
  markCur();
}

function playlists() {
  put(`<h1 class="pg">Playlists</h1><button class="btn btn--pri" type="button" data-newpl>${ic('plus')}New playlist</button>${user ? '' : '<p class="muted" style="margin-top:10px">Playlists are saved on this device. Sign in to keep them everywhere.</p>'}<h2 class="sec">Your playlists</h2>` +
    (pls.length ? `<div class="grid">${pls.map((p) => `<a class="card" href="#/pl/${E(p.id)}"><span class="card__img">${img(p.tracks[0] && p.tracks[0].artwork)}</span><b>${E(p.name)}</b><small>${p.tracks.length} songs</small></a>`).join('')}</div>` : state('Add some music and make it yours.', 'Create a playlist, then use + on any song.')));
}

function plPage(id) {
  const p = pls.find((x) => x.id === id);
  if (!p) { location.hash = '#/playlists'; return; }
  pageList = p.tracks;
  put((p.tracks.length ? hero(p.tracks[0].artwork, p.name, `${p.tracks.length} songs`) : `<h1 class="pg">${E(p.name)}</h1>`) +
    `<div class="chips" style="margin-top:14px"><button class="chip" type="button" data-rename="${E(id)}">Rename</button><button class="chip" type="button" data-delpl="${E(id)}">Delete</button></div>` +
    (p.tracks.length ? playBar(p.tracks) + rows(p.tracks, { rm: true }) : state('Add some music and make it yours.', 'Use + on any song to add it here.')));
  markCur();
}

async function detail(src) {
  const my = token, it = ents.get(src);
  if (!it) { location.hash = '#/home'; return; }
  put(`<h1 class="pg">${E(it.title)}</h1>` + '<div class="sk sk--row"></div>'.repeat(6));
  try {
    const list = await openEntity(it);
    if (my !== token) return;
    pageList = list;
    const label = it.kind === 'artist' ? 'Artist' : it.kind === 'album' ? 'Album' : 'Playlist';
    put(hero(it.artwork, it.title, label, it.kind === 'artist' ? 'hero--artist' : '') + `<h2 class="sec">${it.kind === 'artist' ? 'Popular songs' : 'Tracks'}</h2>` + (list.length ? playBar(list) + rows(list) : state('No music found', 'This item has no songs yet.')));
    markCur();
  } catch { if (my === token) put(state('Something went wrong.', 'We couldn\u2019t open this page.', retry)); }
}

function settings() {
  const th = LS.get('theme', 'light'), q = CONFIG.quality;
  const chips = (name, vals, cur) => `<div class="chips">${vals.map((v) => `<button class="chip${v === cur ? ' on' : ''}" type="button" data-set="${name}:${v}" aria-pressed="${v === cur}">${v[0].toUpperCase() + v.slice(1)}</button>`).join('')}</div>`;
  put(`<h1 class="pg">Settings</h1>
  <div class="panelbox"><h2>Account</h2><p class="muted">${user ? E(user.email) : 'Guest mode. Data stays on this device.'}</p>${user ? '<button class="chip" type="button" style="margin-top:8px" data-logout>Log out</button>' : `<button class="btn btn--google" style="width:auto;margin-top:8px" type="button" data-signin>${ic('google')}Continue with Google</button>`}</div>
  <div class="panelbox"><h2>Appearance</h2>${chips('theme', ['dark', 'light', 'system'], th)}</div>
  <div class="panelbox"><h2>Audio Quality</h2>${chips('quality', ['low', 'medium', 'high'], q)}<p class="muted">Low (96k) \u2022 Medium (160k) \u2022 High (320k). Clears cache immediately for the next song.</p></div>
  <div class="panelbox"><h2>Smart Playback</h2>
    <div class="setrow"><div><b>Smooth Audio Transitions</b><p class="muted">Gentle fade-in / fade-out when switching or pausing tracks</p></div><button class="chip${player.crossfade ? ' on' : ''}" type="button" data-togglefade>${player.crossfade ? 'On' : 'Off'}</button></div>
    <p class="muted" style="margin-top:8px">Shortcuts: Space (play/pause), Left/Right arrows (seek 5s), / (search).</p>
  </div>
  <div class="panelbox"><h2>Privacy &amp; Taste Data</h2><p class="muted">Your taste profile, likes, playlists, and search history stay private in your browser (or your Firebase account when signed in).</p><div class="chips" style="margin-top:10px"><button class="chip" type="button" data-resettaste>Reset Taste Profile</button><button class="chip" type="button" data-clear>Clear All Local Data</button></div></div>
  <div class="panelbox"><h2>About</h2><a class="chip" href="#/about">About MusiShine</a></div>`);
}

function about() {
  put(`<h1 class="pg">About MusiShine</h1>
  <div class="panelbox"><p>MusiShine is a modern music streaming experience built around discovery, real-time Instagram viral picks, smart taste-based autoplay, and smooth listening.</p><div class="stats"><div><b>2.0.0</b><span class="muted">Version</span></div><div><b>Anurag Haldhar</b><span class="muted">Developer</span></div></div><p class="brand-word" style="font-size:20px">Music Streaming Platform</p></div>
  <h2 class="sec">Credits</h2><div class="panelbox"><p class="muted">Music catalogue and streams: JioSaavn-compatible API (educational use). HLS playback: hls.js. Sign-in &amp; cloud sync (when enabled): Firebase Auth &amp; Firestore. Typeface: Inter.</p></div>`);
}

function developer() {
  put(`<a class="chip" href="#/profile" style="margin-top:8px">\u2039 Profile</a><h1 class="pg" style="margin-top:14px">About Developer</h1>
  <div class="panelbox"><div class="devhero"><span class="devhero__ring"><img src="assets/img/developer.webp" alt="Anurag Haldhar" width="160" height="160"></span></div><h2 style="font-size:24px;text-align:center">Anurag Haldhar</h2><p class="muted" style="text-align:center">Music \u2022 Code \u2022 Creativity</p><p style="margin:12px 0">Hi, I\u2019m Anurag, a developer and music creator who enjoys building technology projects, creating music, writing, and exploring new ideas.</p>
  <div class="skills">${['Web Development', 'JavaScript', 'API Integration', 'Linux', 'Git & GitHub', 'Cloud & DevOps', 'UI/UX', 'Music Production', 'Audio Editing', 'Mixing & Mastering'].map((s) => `<span class="chip">${E(s)}</span>`).join('')}</div>
  <div class="socials"><a href="https://github.com/anuraghaldhar" target="_blank" rel="noopener noreferrer" aria-label="GitHub">${ic('github')}</a><a href="https://www.instagram.com/anuraag_haldhar" target="_blank" rel="noopener noreferrer" aria-label="Instagram">${ic('insta')}</a><a href="https://youtube.com/@onuraag" target="_blank" rel="noopener noreferrer" aria-label="YouTube">${ic('yt')}</a></div></div>`);
}

function profile() {
  const n = user ? user.name : 'Guest User';
  const tops = taste.topArtists(5);
  put(`<h1 class="pg">Profile</h1>
  <div class="panelbox" style="display:flex;gap:16px;align-items:center"><span class="avatar" style="width:72px;height:72px;font-size:28px">${user && user.avatar ? img(user.avatar) : E(n[0])}</span><div><h2 style="font-size:22px">${E(n)}</h2>${user ? `<p class="muted">${E(user.email)}</p>` : '<p class="muted">Taste engine learning locally</p>'}</div></div>
  <a class="devcard" href="#/developer"><span class="devcard__ph"><img src="assets/img/developer.webp" alt="" width="72" height="72"></span><span class="devcard__t"><b>About Developer</b><small>Anurag Haldhar \u00b7 Music \u2022 Code \u2022 Creativity</small></span><svg aria-hidden="true" style="transform:rotate(-90deg)"><use href="#i-down"/></svg></a>
  ${user ? '' : guestBox('Sign in to sync your library & taste.')}
  <div class="stats"><div><b>${likes.length}</b><span class="muted">Liked songs</span></div><div><b>${pls.length}</b><span class="muted">Playlists</span></div><div><b>${recent.length}</b><span class="muted">Recently played</span></div></div>
  <div class="chips"><a class="chip" href="#/settings">${ic('gear')}Settings</a>${user ? '<button class="chip" type="button" data-logout>Log out</button>' : ''}</div>`);
}

/* ---------- explore + play all ---------- */
const MOODS = [['Romantic','\u{1F495}','#F9A8D4','romantic hindi songs'],['Chill','\u2601\uFE0F','#C4B5FD','lofi chill hindi'],['Party','\u{1F389}','#FDE68A','party songs'],['Sad','\u{1F327}\uFE0F','#BFDBFE','sad hindi songs'],['Workout','\u26A1','#FDBA9B','workout songs'],['Punjabi','\u{1F941}','#BBF7D0','punjabi hits'],['Devotional','\u{1FA94}','#FED7AA','bhakti songs'],['Retro','\u{1F4FB}','#DDD6FE','90s hindi hits']];
const moodsHtml = () => `<div class="moods">${MOODS.map(([n, e, c, q]) => `<button class="mood" type="button" style="--c:${c}" data-sq="${q}">${n}<i aria-hidden="true">${e}</i></button>`).join('')}</div>`;
function explore() { put(`<h1 class="pg">Explore by mood</h1>${moodsHtml()}`); }
function playBar(list) {
  if (!list.length) return '';
  const d = list.map((t) => Number(player.durationOf(t)) || 0);
  const mins = d.every(Boolean) ? `, ${Math.round(d.reduce((a, b) => a + b, 0) / 60)} min` : '';
  return `<div class="chips" style="margin-top:14px;align-items:center"><button class="btn btn--pri" type="button" data-all="play">${ic('play')}Play all</button><button class="btn chip" type="button" data-all="shuffle">${ic('shuffle')}Shuffle</button><span class="muted">${list.length} songs${mins}</span></div>`;
}
$('view').addEventListener('click', (e) => {
  const b = e.target.closest('[data-all]');
  const r = b ? [...$('view').querySelectorAll('.row__main')] : [];
  if (!r.length) return;
  const mix = b.dataset.all === 'shuffle', s = $('shuf');
  if ((s.getAttribute('aria-pressed') === 'true') !== mix) s.click();
  r[mix ? Math.floor(Math.random() * r.length) : 0].click();
});

/* ---------- router ---------- */
function setTheme() {
  const t = LS.get('theme', 'light');
  const r = t === 'system' ? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : t;
  document.documentElement.dataset.theme = r;
}
function currentRouteKey() {
  const [path] = location.hash.slice(2).split('?');
  return (path || 'home').split('/')[0] || 'home';
}
function route() {
  token++;
  const [path, qs = ''] = location.hash.slice(2).split('?'), [name, arg] = path.split('/');
  const key = name || 'home';
  document.querySelectorAll('[data-r]').forEach((a) => {
    const on = a.dataset.r === key || (key === 'pl' && a.dataset.r === 'playlists');
    a.classList.toggle('on', on);
    on ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current');
  });
  const q = new URLSearchParams(qs).get('q') || '';
  if (key !== 'search' && searchAbort) { searchAbort.abort(); searchAbort = null; }
  ({ home, explore, library, liked, recent: recentPage, queue: queuePage, playlists, settings, about, developer, profile,
    search: () => search(q), pl: () => plPage(decodeURIComponent(arg || '')), open: () => detail(decodeURIComponent(path.slice(5))) }[key] || home)();
}
addEventListener('hashchange', route);

/* ---------- delegated click handler ---------- */
document.addEventListener('click', async (e) => {
  const q = (s) => e.target.closest(s);
  let b;
  if ((b = q('[data-rmsq]'))) {
    e.stopPropagation();
    taste.removeSearch(b.dataset.rmsq);
    runLiveSearch('', LS.get('sk', 'songs'), token);
    return;
  }
  if ((b = q('[data-clrsrch]'))) {
    taste.clearSearches();
    runLiveSearch('', LS.get('sk', 'songs'), token);
    return;
  }
  if ((b = q('[data-sq]'))) {
    const query = b.dataset.sq;
    if ($('topQ')) { $('topQ').value = query; $('topClr').hidden = false; }
    location.hash = `#/search?q=${encodeURIComponent(query)}`;
    return;
  }
  if ((b = q('[data-vcat]'))) {
    viralCat = b.dataset.vcat;
    LS.set('viralCat', viralCat);
    document.querySelectorAll('[data-vcat]').forEach((c) => {
      const on = c.dataset.vcat === viralCat;
      c.classList.toggle('on', on);
      c.setAttribute('aria-selected', String(on));
    });
    loadViralSection(token);
    return;
  }
  if ((b = q('[data-quickradio]'))) {
    toast('Building your Taste Radio...');
    const recs = await taste.buildRecommendations(player.current, { searchAll, limit: 20, fallbackQueries: CONFIG.trendingSearches });
    if (recs.length) { player.setTracks(recs); player.playIndex(0); toast('Playing Taste Radio'); }
    else toast('Could not load radio right now.');
    return;
  }
  if ((b = q('[data-fillradio]'))) {
    toast('Adding songs matching your taste...');
    await fillAutoplayQueue(player.current, { playNow: false, notify: true });
    return;
  }
  if ((b = q('[data-toggleauto]'))) {
    const on = !player.autoplay;
    player.setAutoplay(on);
    LS.set('autoplay', on);
    toast(on ? 'Smart Autoplay: On' : 'Smart Autoplay: Off');
    if (currentRouteKey() === 'settings') settings();
    else if (currentRouteKey() === 'queue') queuePage();
    return;
  }
  if ((b = q('[data-togglefade]'))) {
    const on = !player.crossfade;
    player.crossfade = on;
    LS.set('crossfade', on);
    toast(on ? 'Smooth Transitions: On' : 'Smooth Transitions: Off');
    if (currentRouteKey() === 'settings') settings();
    return;
  }
  if ((b = q('[data-qnext]'))) {
    const [k, i] = b.dataset.qnext.split(':');
    const t = lists.get(+k) && lists.get(+k)[+i];
    if (t) { player.playNext(t); toast(`Playing \u201c${t.title}\u201d next`); }
    return;
  }
  if ((b = q('[data-qmv]'))) {
    const [idx, dir] = b.dataset.qmv.split(':').map(Number);
    player.moveTrack(idx, idx + dir);
    queuePage();
    return;
  }
  if ((b = q('[data-qrm]'))) {
    player.removeAt(+b.dataset.qrm);
    queuePage();
    return;
  }
  if ((b = q('[data-clearq]'))) {
    player.clearQueue({ keepCurrent: true });
    toast('Queue cleared');
    queuePage();
    return;
  }
  if ((b = q('[data-signin]'))) { signIn(); return; }
  if ((b = q('[data-like]'))) { const [k, i] = b.dataset.like.split(':'); toggleLike(lists.get(+k)[+i]); return; }
  if ((b = q('[data-add]'))) { const [k, i] = b.dataset.add.split(':'); addToPlaylist(lists.get(+k)[+i]); return; }
  if ((b = q('[data-rm]'))) {
    const p = pls.find((x) => x.id === decodeURIComponent(location.hash.split('/')[2]));
    if (p) { p.tracks.splice(+b.dataset.rm, 1); LS.set('pls', pls); plPage(p.id); }
    return;
  }
  if ((b = q('[data-l]'))) { const l = lists.get(+b.dataset.l); if (l) playList(l, +b.dataset.i); return; }
  if ((b = q('[data-open]'))) { location.hash = '#/open/' + encodeURIComponent(b.dataset.open); return; }
  if ((b = q('[data-playall]'))) { player.setShuffle(false); if (pageList.length) { player.setTracks(pageList); player.playIndex(0); } return; }
  if ((b = q('[data-shuffleall]'))) { if (pageList.length) { player.setTracks(pageList); player.setShuffle(true); player.playIndex(Math.floor(Math.random() * pageList.length)); } return; }
  if ((b = q('[data-kind]'))) { LS.set('sk', b.dataset.kind); route(); return; }
  if ((b = q('[data-retry]'))) { route(); return; }
  if ((b = q('[data-newpl]'))) { newPlaylist(); return; }
  if ((b = q('[data-rename]'))) {
    const p = pls.find((x) => x.id === b.dataset.rename);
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
    else if (k === 'quality') { CONFIG.quality = v; LS.set('q', v); clearUrlCache(); toast(`Audio quality: ${v.toUpperCase()}`); }
    settings();
    return;
  }
  if ((b = q('[data-resettaste]'))) {
    taste.reset();
    toast('Taste profile reset');
    settings();
    return;
  }
  if ((b = q('[data-logout]'))) {
    try { await auth.signOut(); } catch { /* ignore */ }
    user = null; LS.set('signed', false);
    likes = []; recent = []; pls = [];
    ['likes', 'recent', 'pls'].forEach((k) => localStorage.removeItem('ms.' + k));
    applyUser();
    location.hash = '#/home';
    return;
  }
  if ((b = q('[data-clear]'))) {
    likes = []; recent = []; pls = [];
    ['likes', 'recent', 'pls'].forEach((k) => LS.set(k, []));
    taste.reset();
    toast('All local data cleared.');
    settings();
  }
});

async function newPlaylist(first) {
  const r = await ask('<h2>New playlist</h2><input type="text" name="n" maxlength="60" placeholder="Name your playlist" aria-label="Playlist name" required><button class="btn btn--pri" value="ok">Create</button>');
  const n = (r.fd.get('n') || '').trim();
  if (r.v !== 'ok' || !n) return null;
  const p = { id: 'p' + Date.now().toString(36), name: n.slice(0, 60), tracks: first ? [slim(first)] : [] };
  pls = [p, ...pls]; LS.set('pls', pls); return p;
}
async function addToPlaylist(t) {
  const r = await ask(`<h2>Add to playlist</h2>${pls.map((p) => `<button class="btn btn--ghost" value="${E(p.id)}">${E(p.name)}</button>`).join('')}<button class="btn btn--pri" value="new">${ic('plus')}New playlist</button>`);
  if (r.v === 'new') { if (await newPlaylist(t)) toast('Added to your new playlist.'); return; }
  const p = pls.find((x) => x.id === r.v); if (!p) return;
  if (p.tracks.some((x) => x.src === t.src)) { toast('Already in this playlist.'); return; }
  p.tracks.push(slim(t)); LS.set('pls', pls); toast(`Added to ${p.name}.`);
}

/* ---------- desktop top bar real-time search ---------- */
const go = (q) => { location.hash = `#/search?q=${encodeURIComponent(q.trim())}`; };
const topQ = $('topQ'), topClr = $('topClr');
topQ.addEventListener('input', () => {
  const val = topQ.value;
  topClr.hidden = !val;
  clearTimeout(searchDebounce);
  searchDebounce = setTimeout(() => {
    const cleanQ = val.trim();
    if (!cleanQ) {
      if (currentRouteKey() === 'search') {
        if ($('bigQ')) $('bigQ').value = '';
        history.replaceState(null, '', '#/search');
        runLiveSearch('', LS.get('sk', 'songs'), token);
      }
      return;
    }
    if (currentRouteKey() !== 'search') {
      location.hash = `#/search?q=${encodeURIComponent(cleanQ)}`;
    } else {
      if ($('bigQ')) { $('bigQ').value = cleanQ; if ($('bigClr')) $('bigClr').hidden = false; }
      history.replaceState(null, '', `#/search?q=${encodeURIComponent(cleanQ)}`);
      runLiveSearch(cleanQ, LS.get('sk', 'songs'), token);
    }
  }, CONFIG.searchDebounceMs || 260);
});
topClr.addEventListener('click', () => {
  topQ.value = ''; topClr.hidden = true; topQ.focus();
  if (currentRouteKey() === 'search') {
    if ($('bigQ')) $('bigQ').value = '';
    history.replaceState(null, '', '#/search');
    runLiveSearch('', LS.get('sk', 'songs'), token);
  }
});
$('topForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const q = topQ.value.trim();
  if (q) { taste.addSearch(q); go(q); }
});
document.addEventListener('submit', (e) => {
  if (e.target.id === 'bigForm') {
    e.preventDefault();
    const q = $('bigQ').value.trim();
    if (q) { taste.addSearch(q); go(q); }
  }
});

/* ---------- account + boot ---------- */
function applyUser() {
  const n = user ? user.name : 'Guest', av = user && user.avatar ? img(user.avatar) : E(n[0]);
  $('sideName').textContent = n; $('sideAv').innerHTML = av; $('topAv').innerHTML = av;
}
function enter() {
  $('welcome').hidden = true; $('app').hidden = false;
  applyUser();
  if (!location.hash) location.hash = '#/home';
  route();
}
$('guestBtn').addEventListener('click', () => { LS.set('mode', 'guest'); enter(); });
matchMedia('(prefers-color-scheme: light)').addEventListener('change', setTheme);

(async function boot() {
  warmUp(); setTheme();
  const q = LS.get('q', null); if (q) CONFIG.quality = q;
  uiMode(); uiVol(); uiState(); uiTrack();
  if (LS.get('signed', false) || LS.get('mode', '') === 'guest') enter();
  else $('welcome').hidden = false;
  if (window.msReady) window.msReady();
  const u = await auth.getUser();
  if (u) {
    user = u; LS.set('signed', true);
    await syncIn(); applyUser();
    if (!$('app').hidden) route(); else enter();
  } else if (LS.get('signed', false)) LS.set('signed', false);
})();
