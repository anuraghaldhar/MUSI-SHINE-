/* Lyrics for the current song, fetched from LRCLIB (free, no key). */
(() => {
  const $ = (id) => document.getElementById(id);
  const d = document.createElement('dialog');
  d.className = 'lyr';
  d.innerHTML = '<form method="dialog"><b></b><button class="chip">Close</button></form><p></p>';
  document.body.append(d);
  const head = d.querySelector('b'), body = d.querySelector('p');
  let asked = 0;
  const tidy = (s) => s.replace(/\(.*?\)|\[.*?\]/g, '').split(' - ')[0].trim();
  async function find(params) {
    const r = await fetch('https://lrclib.net/api/search?' + new URLSearchParams(params), { signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(r.status);
    return (await r.json()).find((x) => x.plainLyrics);
  }
  $('npLyrics').addEventListener('click', async () => {
    const me = ++asked, title = tidy($('npTitle').textContent), artist = $('npSub').textContent.split(/[,·]/)[0].trim();
    head.textContent = title;
    body.textContent = 'Loading lyrics…';
    d.showModal();
    let text;
    try {
      const hit = await find({ track_name: title, artist_name: artist }) || await find({ q: `${title} ${artist}` });
      text = hit ? hit.plainLyrics : 'No lyrics found for this song yet.';
    } catch { text = 'Couldn’t load lyrics. Check your connection and tap Lyrics again.'; }
    if (me === asked) body.textContent = text;
  });
})();
