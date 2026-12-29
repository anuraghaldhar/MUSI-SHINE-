/* Synced lyrics from LRCLIB (free, no key). Needs window.msAudio from app.js. */
(() => {
  const $ = (id) => document.getElementById(id);
  const d = document.createElement('dialog');
  d.className = 'lyr';
  const btn = (id, icon, label) => `<button type="button" data-go="${id}" aria-label="${label}"><svg><use href="#i-${icon}"/></svg></button>`;
  d.innerHTML = `<img class="lyr__bg" alt="">
    <header><button type="button" data-x aria-label="Close"><svg viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg></button><div><small>Lyrics</small><strong>MusiShine</strong></div><button type="button" data-go="npQ" aria-label="Queue"><svg viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h10"/></svg></button></header>
    <section class="lyr__song"><img alt=""><div><b></b><small></small><time></time></div></section>
    <div class="lyr__body"></div>
    <p class="lyr__tag"></p>
    <div class="tape" aria-hidden="true"><i></i><span>Side A</span><i></i></div>
    <div class="lyr__seek"><input type="range" min="0" max="1000" value="0" aria-label="Seek"></div>
    <div class="lyr__ctl">${btn('npShuf', 'shuffle', 'Shuffle')}${btn('npPrv', 'prev', 'Previous')}<button type="button" data-play></button>${btn('npNxt', 'next', 'Next')}${btn('npRep', 'repeat', 'Repeat')}</div>`;
  document.body.append(d);
  const q = (s) => d.querySelector(s), body = q('.lyr__body'), playBtn = q('[data-play]');
  let lines = [], cur = -1, asked = 0, offset = 0, touched = 0;

  const tidy = (s) => s.replace(/\(.*?\)|\[.*?\]/g, '').split(' - ')[0].trim();
  const parse = (lrc) => lrc.split('\n').flatMap((row) => {
    const text = row.replace(/\[[^\]]*\]/g, '').trim();
    return [...row.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)].map((m) => ({ t: m[1] * 60 + +m[2], text: text || '♪' }));
  }).sort((a, b) => a.t - b.t);

  async function search(params) {
    const r = await fetch('https://lrclib.net/api/search?' + new URLSearchParams(params), { signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(r.status);
    return r.json();
  }
  // prefer synced lyrics whose length is closest to the song being played
  function best(list) {
    const len = window.msAudio?.duration || 0;
    const gap = (x) => (len ? Math.abs((x.duration || 0) - len) : 0);
    const synced = list.filter((x) => x.syncedLyrics && gap(x) < 8).sort((a, b) => gap(a) - gap(b));
    return synced[0] || list.find((x) => x.plainLyrics);
  }
  const message = (t) => { body.innerHTML = ''; const p = document.createElement('p'); p.textContent = t; body.append(p); };

  async function load() {
    const me = ++asked, title = tidy($('npTitle').textContent), artist = $('npSub').textContent.split(/[,·]/)[0].trim();
    q('.lyr__song b').textContent = title; q('.lyr__song small').textContent = $('npSub').textContent;
    q('.lyr__song img').src = q('.lyr__bg').src = $('npArt').src;
    q('.lyr__tag').textContent = '';
    lines = []; cur = -1; offset = 0; body.scrollTop = 0; d.classList.remove('synced');
    message('Loading lyrics…');
    try {
      let hit = best(await search({ track_name: title, artist_name: artist }));
      if (!hit?.syncedLyrics) hit = best(await search({ q: `${title} ${artist}` })) || hit;
      if (me !== asked) return;
      if (!hit) return message('No lyrics found for this song yet.');
      if (!hit.syncedLyrics) return message(hit.plainLyrics);
      lines = parse(hit.syncedLyrics);
      d.classList.add('synced');
      q('.lyr__tag').textContent = '✦ Lyrics synced';
      body.innerHTML = '';
      for (const l of lines) {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'lyr__line'; b.textContent = l.text;
        b.onclick = () => { touched = 0; window.msAudio.currentTime = Math.max(0, l.t - offset); window.msAudio.play(); };
        body.append(b);
      }
    } catch { if (me === asked) message('Couldn’t load lyrics. Check your connection and open Lyrics again.'); }
  }

  const seek = q('.lyr__seek input');
  let dragging = false;
  const fmt = (n) => (Number.isFinite(n) ? `${Math.floor(n / 60)}:${String(Math.floor(n % 60)).padStart(2, '0')}` : '0:00');
  seek.oninput = () => { dragging = true; };
  seek.onchange = () => { dragging = false; const a = window.msAudio; if (a.duration) a.currentTime = (seek.value / 1000) * a.duration; };
  d.querySelectorAll('[data-go]').forEach((b) => { b.onclick = () => { if (b.dataset.go === 'npQ') d.close(); $(b.dataset.go).click(); }; });

  function tick() {
    if (!d.open) return;
    requestAnimationFrame(tick);
    const a = window.msAudio;
    if (!a) return;
    const label = a.paused ? '▶' : '❚❚';
    if (playBtn.textContent !== label) { playBtn.textContent = label; playBtn.setAttribute('aria-label', a.paused ? 'Play' : 'Pause'); }
    d.classList.toggle('is-playing', !a.paused);
    const time = `${fmt(a.currentTime)} / ${fmt(a.duration)}`;
    q('time').textContent = time;
    if (a.duration && !dragging) seek.value = (a.currentTime / a.duration) * 1000;
    seek.style.setProperty('--p', `${seek.value / 10}%`);
    if (!lines.length) return;
    let i = -1;
    while (i + 1 < lines.length && lines[i + 1].t <= a.currentTime + offset + 0.2) i++;
    const els = body.children;
    if (i !== cur) {
      cur = i;
      [...els].forEach((el, n) => { el.classList.toggle('on', n === i); el.classList.toggle('past', n < i); });
      touched = touched && Date.now() - touched < 3000 ? touched : 0;
      if (!touched) {
        const el = els[Math.max(i, 0)];
        body.scrollTo({ top: el.offsetTop - (body.clientHeight - el.offsetHeight) / 2, behavior: 'smooth' });
      }
    }
  }

  // let the person scroll freely for 3 seconds before following again
  for (const ev of ['wheel', 'touchmove']) body.addEventListener(ev, () => { touched = Date.now(); }, { passive: true });
  q('[data-x]').onclick = () => d.close();
  playBtn.onclick = () => $('npPly').click();
  d.querySelectorAll('[data-off]').forEach((b) => { b.onclick = () => { offset += +b.dataset.off; cur = -2; touched = 0; }; });
  d.addEventListener('keydown', (e) => e.stopPropagation());
  new MutationObserver(() => { if (d.open) load(); }).observe($('npTitle'), { childList: true, characterData: true, subtree: true });
  $('npLyrics').addEventListener('click', () => { d.showModal(); load(); requestAnimationFrame(tick); });
})();
