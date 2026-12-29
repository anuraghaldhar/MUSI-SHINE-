/* Synced lyrics from LRCLIB (free, no key). Needs window.msAudio from app.js. */
(() => {
  const $ = (id) => document.getElementById(id);
  const d = document.createElement('dialog');
  d.className = 'lyr';
  d.innerHTML = `<header><div><b></b><small></small></div><button type="button" class="chip" data-x>Close</button></header>
    <div class="lyr__body"></div>
    <footer><button type="button" class="chip" data-off="-0.5">Lyrics later</button><button type="button" class="chip" data-play></button><button type="button" class="chip" data-off="0.5">Lyrics earlier</button></footer>`;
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
    q('b').textContent = title; q('small').textContent = artist;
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
      body.innerHTML = '';
      for (const l of lines) {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'lyr__line'; b.textContent = l.text;
        b.onclick = () => { touched = 0; window.msAudio.currentTime = Math.max(0, l.t - offset); window.msAudio.play(); };
        body.append(b);
      }
    } catch { if (me === asked) message('Couldn’t load lyrics. Check your connection and open Lyrics again.'); }
  }

  function tick() {
    if (!d.open) return;
    requestAnimationFrame(tick);
    const a = window.msAudio;
    if (!a) return;
    const label = a.paused ? 'Play' : 'Pause';
    if (playBtn.textContent !== label) playBtn.textContent = label;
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
        body.scrollTo({ top: el.offsetTop - body.clientHeight * 0.4, behavior: 'smooth' });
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
