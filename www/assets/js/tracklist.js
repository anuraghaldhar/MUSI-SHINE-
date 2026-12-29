import { escapeHtml, normalize, fmtTime } from './utils.js?v=12';

const OVERSCAN = 5;
const RETRY = '<br><button type="button" class="list__retry" data-retry>Try again</button>';

/**
 * Track library with live search.
 * Virtualised: only the rows that are on screen exist in the DOM, so
 * 135 songs or 50,000 songs feel exactly the same.
 */
export class TrackList {
  constructor({ player, list, inner, empty, input, clear, meta, onPick, onSearch, onOpen, tabs, crumb, crumbBack, crumbTitle }) {
    this.player = player;
    this.list = list;
    this.inner = inner;
    this.emptyEl = empty;
    this.input = input;
    this.clearBtn = clear;
    this.meta = meta;
    this.onPick = onPick;
    this.onSearch = onSearch || null;   // async (query) => tracks  (live API search)

    this.onOpen = onOpen || null;       // async (artist|playlist item) => tracks
    this.tabsEl = tabs || null;         // Songs | Artists | Playlists
    this.crumbEl = crumb || null;       // "Back" bar shown inside an artist / playlist
    this.crumbTitle = crumbTitle || null;
    this.mode = 'songs';
    this.opened = false;
    this._results = null;

    this.home = [];        // the opening list (trending etc.)
    this.pending = false;  // a search is waiting to run
    this.searchSeq = 0;
    this.searchError = false;
    this._searchTimer = 0;
    this.tracks = [];
    this.keys = [];        // normalised search text per track
    this.view = [];        // indices of tracks currently shown
    this.query = '';
    this.rowH = 58;
    this.loadError = false;
    this._range = '';
    this._raf = 0;

    this.list.addEventListener('scroll', () => this._schedule(), { passive: true });
    window.addEventListener('resize', () => { this._measure(); this._schedule(true); });

    this.inner.addEventListener('click', (e) => {
      const row = e.target.closest('.row');
      if (!row) return;
      this._pick(Number(row.dataset.i));
    });

    if (this.tabsEl) {
      this.tabsEl.addEventListener('click', (e) => {
        const b = e.target.closest('[data-mode]');
        if (b && b.dataset.mode !== this.mode) this._setMode(b.dataset.mode);
      });
    }
    if (crumbBack) crumbBack.addEventListener('click', () => this._back());
    this.emptyEl.addEventListener('click', (e) => { if (e.target.closest('[data-retry]')) this._retry(); });

    this.input.addEventListener('input', () => this.setQuery(this.input.value));
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this._enter();
      }
    });
    this.clearBtn.addEventListener('click', () => { this.setQuery(''); this.input.focus(); });

    for (const ev of ['track', 'state', 'duration', 'trackerror']) {
      this.player.addEventListener(ev, () => this._schedule(true));
    }
  }

  setTracks(tracks, { error = false } = {}) {
    this.home = tracks;
    this.loadError = error;
    if (this.onSearch) {
      if (this.query.trim().length >= 2) return;            // keep showing the search results
      this._show(tracks);
      return;
    }
    this.tracks = tracks;
    this.keys = tracks.map((t) => normalize(`${t.title} ${t.group}`));
    this._applyFilter(false);
  }

  setQuery(q) {
    this.query = q;
    this.clearBtn.hidden = !q;
    if (!this.onSearch) { this._applyFilter(true); return; }   // no API search: filter the list locally

    clearTimeout(this._searchTimer);
    const text = q.trim();
    if (text.length < 2) {                                     // back to the opening list
      this.searchSeq++;
      this.pending = false;
      this.searchError = false;
      this._resetView();
      this._show(this.home, { resetScroll: true });
      return;
    }
    this.opened = false;
    this._syncChrome();
    this.pending = true;                                       // search runs only when Enter / the keyboard's Search key is pressed
    this.meta.textContent = 'Press Enter to search';
  }

  focusSearch() { this.input.focus({ preventScroll: true }); }

  /** call when the panel becomes visible (sizes are 0 while hidden) */
  onShow() {
    this._measure();
    this._schedule(true);
    this.scrollToCurrent(false);
  }

  scrollToCurrent(smooth = true) {
    const cur = this._curIndex();
    const p = this.view.indexOf(cur);
    if (p < 0) return;
    const target = p * this.rowH - this.list.clientHeight / 2 + this.rowH / 2;
    this.list.scrollTo({ top: Math.max(0, target), behavior: smooth ? 'smooth' : 'auto' });
  }

  /* ------------------------------------------------ */
  /** play a row; if it came from search results, those results become the play queue */
  _pick(i) {
    if (!Number.isInteger(i) || !this.tracks[i]) return;
    if (this.tracks[i].kind) { this._open(this.tracks[i]); return; }   // artist / playlist: open it
    if (this.player.tracks !== this.tracks) this.player.setTracks(this.tracks);
    this.player.playIndex(i);
    this.onPick && this.onPick();
  }

  _syncChrome() {
    const searching = this.query.trim().length >= 2;
    if (this.tabsEl) this.tabsEl.hidden = !searching || this.opened;
    if (this.crumbEl) this.crumbEl.hidden = !this.opened;
  }

  _markTabs() {
    if (!this.tabsEl) return;
    for (const b of this.tabsEl.querySelectorAll('[data-mode]')) {
      const on = b.dataset.mode === this.mode;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-selected', String(on));
    }
  }

  _resetView() {
    this.mode = 'songs';
    this.opened = false;
    this._results = null;
    this._markTabs();
    this._syncChrome();
  }

  _setMode(m) {
    this.mode = m;
    this.opened = false;
    this._markTabs();
    this._syncChrome();
    const text = this.query.trim();
    if (text.length < 2) return;
    clearTimeout(this._searchTimer);
    this.pending = true;
    this.meta.textContent = 'Searching\u2026';
    this._runSearch(text);
  }

  async _open(item) {
    if (!this.onOpen || this._opening) return;               // ignore repeated taps while one is loading
    this._opening = true;
    const seq = ++this.searchSeq;
    this.meta.textContent = 'Loading\u2026';
    try {
      const tracks = await this.onOpen(item);
      if (seq !== this.searchSeq) return;
      this.opened = true;
      if (this.crumbTitle) this.crumbTitle.textContent = item.title;
      this._syncChrome();
      this._show(tracks, { resetScroll: true, label: `${tracks.length} songs` });
    } catch {
      if (seq !== this.searchSeq) return;
      this.meta.textContent = 'Could not open. Try again';
    } finally {
      this._opening = false;
    }
  }

  _back() {
    this.opened = false;
    this._syncChrome();
    const r = this._results;
    this._show(r || this.home, { resetScroll: true, label: r ? `${r.length} results` : '' });
  }

  async _enter() {
    const text = this.query.trim();
    if (text.length < 2) return;
    this.meta.textContent = 'Searching\u2026';
    await this._runSearch(text);                              // same search again is answered from cache
    this.input.blur();                                        // hides the phone keyboard; results stay on screen
  }

  _retry() {
    const text = this.query.trim();
    if (text.length < 2) return;
    this.pending = true;
    this.meta.textContent = 'Searching\u2026';
    this._runSearch(text, true);
  }

  async _runSearch(text, fresh = false) {
    const seq = ++this.searchSeq;
    try {
      const results = await this.onSearch(text, this.mode, { fresh });
      if (seq !== this.searchSeq) return;                     // a newer search replaced this one
      this.pending = false;
      this.searchError = false;
      this._results = results;
      this._show(results, { resetScroll: true, label: `${results.length} ${results.length === 1 ? 'result' : 'results'}` });
    } catch {
      if (seq !== this.searchSeq) return;
      this.pending = false;
      this.searchError = true;
      this._show([], { resetScroll: true, label: 'Search failed' });
    }
  }

  /** show a list of tracks as-is (home list or API search results) */
  _show(list, { resetScroll = false, label = '' } = {}) {
    this.tracks = list;
    this.view = list.map((_, i) => i);
    const n = list.length;
    this.meta.textContent = label || (this.loadError && !this.home.length ? 'Library unavailable' : 'Ultimate tracks');
    this._measure();
    this.inner.style.height = `${n * this.rowH}px`;
    if (resetScroll) this.list.scrollTop = 0;
    this._renderEmpty(this.onSearch ? this.query.trim().length >= 2 : this.query.trim().length > 0);
    this._schedule(true);
  }

  /** index (inside the list being shown) of the song that is playing, or -1 */
  _curIndex() {
    const c = this.player.current;
    if (!c) return -1;
    return this.tracks.findIndex((t) => t.src === c.src);
  }

  _applyFilter(resetScroll) {
    const tokens = normalize(this.query).split(/\s+/).filter(Boolean);
    if (!tokens.length) {
      this.view = this.tracks.map((_, i) => i);
    } else {
      const out = [];
      for (let i = 0; i < this.keys.length; i++) {
        const k = this.keys[i];
        if (tokens.every((t) => k.includes(t))) out.push(i);
      }
      this.view = out;
    }

    const total = this.tracks.length;
    this.meta.textContent = this.loadError && !total
      ? 'Library unavailable'
      : tokens.length
        ? `${this.view.length} of ${total} tracks`
        : `${total} ${total === 1 ? 'track' : 'tracks'}`;

    this._measure();
    this.inner.style.height = `${this.view.length * this.rowH}px`;
    if (resetScroll) this.list.scrollTop = 0;
    this._renderEmpty(tokens.length > 0);
    this._schedule(true);
  }

  _renderEmpty(searching) {
    if (this.view.length) { this.emptyEl.hidden = true; return; }
    this.emptyEl.hidden = false;
    if (searching && this.searchError) {
      this.emptyEl.innerHTML = `<b>Search failed.</b><br>Check your connection and try again.${this.opened ? '' : RETRY}`;
    } else if (searching) {
      this.emptyEl.innerHTML = `<b>No match</b><br>Nothing found for &ldquo;${escapeHtml(this.query.trim())}&rdquo;.${this.opened ? '' : RETRY}`;
    } else if (this.loadError) {
      this.emptyEl.innerHTML = '<b>Could not load songs.</b><br>Check that your JioSaavn API is online and the link in <code>assets/js/config.js</code> is correct.';
    } else {
      this.emptyEl.innerHTML = '<b>No songs yet.</b><br>Use the search box to find a song.';
    }
  }

  _measure() {
    const v = parseFloat(getComputedStyle(this.list).getPropertyValue('--row'));
    if (v > 0) this.rowH = v;
  }

  _schedule(force = false) {
    if (force) this._range = '';
    if (this._raf) return;
    this._raf = requestAnimationFrame(() => { this._raf = 0; this._render(); });
  }

  _render() {
    if (this.list.offsetParent === null) return;        // panel hidden
    const h = this.list.clientHeight || 400;
    const top = this.list.scrollTop;
    const start = Math.max(0, Math.floor(top / this.rowH) - OVERSCAN);
    const end = Math.min(this.view.length, Math.ceil((top + h) / this.rowH) + OVERSCAN);

    const cur = this._curIndex();
    const playing = this.player.playing;
    const sig = `${start}:${end}:${cur}:${playing}:${this.view.length}`;
    if (sig === this._range) return;
    this._range = sig;

    let html = '';
    for (let k = start; k < end; k++) {
      const i = this.view[k];
      const t = this.tracks[i];
      const isCur = i === cur;
      if (t.kind) {                                       // artist / playlist row
        const eart = t.artwork ? `<img class="row__img" src="${escapeHtml(t.artwork)}" alt="" width="48" height="48" loading="lazy" decoding="async">` : '';
        html += `<button type="button" class="row row--go${t.kind === 'artist' ? ' row--artist' : ''}" data-i="${i}" style="top:${k * this.rowH}px" aria-label="Open ${escapeHtml(t.title)}">` +
          `<span class="row__art">${eart}</span>` +
          `<span class="row__text"><span class="row__title">${escapeHtml(t.title)}</span><span class="row__artist">${escapeHtml(t.group)}</span></span>` +
          `<span class="row__chev" aria-hidden="true">&rsaquo;</span></button>`;
        continue;
      }
      const dur = this.player.durationOf(t);
      const state = isCur && playing
        ? '<span class="eq" aria-hidden="true"><i></i><i></i><i></i></span>'
        : '<svg aria-hidden="true"><use href="#i-play"/></svg>';
      html += `<button type="button" class="row${isCur ? ' is-current' : ''}${t.broken ? ' is-broken' : ''}" data-i="${i}" style="top:${k * this.rowH}px"` +
        ` aria-label="${isCur && playing ? 'Pause' : 'Play'} ${escapeHtml(t.title)}"${isCur ? ' aria-current="true"' : ''}>` +
        `<span class="row__num">${i + 1}</span>` +
        `<span class="row__art">${t.artwork ? `<img class="row__img" src="${escapeHtml(t.artwork)}" alt="" width="48" height="48" loading="lazy" decoding="async">` : ''}</span>` +
        `<span class="row__text"><span class="row__title">${escapeHtml(t.title)}</span>` +
        `${t.group ? `<span class="row__artist">${escapeHtml(t.group)}</span>` : ''}</span>` +
        `<span class="row__dur">${dur ? fmtTime(dur) : ''}</span>` +
        `<span class="row__btn">${state}</span></button>`;
    }
    this.inner.innerHTML = html;
  }
}
