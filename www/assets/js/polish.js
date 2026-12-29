(() => {
  const $ = (id) => document.getElementById(id);
  const np = $('np'), player = $('player'), art = $('npArt');
  if (!np || !player) return;

  player.insertAdjacentHTML('beforeend', `<svg class="kitty" viewBox="0 0 52 36" aria-hidden="true">
    <path d="M6 36C4 20 7 3 11 3l9 8q6-2 12 0l9-8c4 0 7 17 5 33z" fill="#FFF9FC" stroke="#A78BFA" stroke-width="2"/>
    <g fill="none" stroke="#29243B" stroke-width="2" stroke-linecap="round">
      <path class="sleep" d="M14 22q4 3 8 0M30 22q4 3 8 0"/><path class="awake" d="M14 23q4-5 8 0M30 23q4-5 8 0"/>
      <path d="M23 28q3 3 6 0"/></g>
    <circle cx="12" cy="28" r="3" fill="#F9A8D4"/><circle cx="40" cy="28" r="3" fill="#F9A8D4"/></svg>`);

  // app.js toggles .is-playing on #np; mirror it to the player and tab title
  const title = document.title;
  const sync = () => {
    const on = np.classList.contains('is-playing');
    player.classList.toggle('is-on', on);
    document.title = on ? `♪ ${$('pTitle').textContent} · MusiShine` : title;
  };
  new MutationObserver(sync).observe(np, { attributes: true, attributeFilter: ['class'] });
  new MutationObserver(sync).observe($('pTitle'), { childList: true, characterData: true, subtree: true });

  let vinyl = false;
  try { vinyl = localStorage.getItem('ms-vinyl') === '1'; } catch {}
  np.classList.toggle('vinyl', vinyl);
  art.title = 'Tap for vinyl mode';
  art.addEventListener('click', () => {
    const v = np.classList.toggle('vinyl');
    try { localStorage.setItem('ms-vinyl', v ? '1' : '0'); } catch {}
  });

  // cassette reels under the cover
  $('npArt').closest('.np__artwrap')?.insertAdjacentHTML('afterend', '<div class="tape" aria-hidden="true"><i></i><span>Side A</span><i></i></div>');

  // heart burst
  for (const id of ['pLike', 'npLike']) $(id).addEventListener('click', (e) => {
    const b = e.currentTarget, r = b.getBoundingClientRect();
    setTimeout(() => {
      if (b.getAttribute('aria-pressed') !== 'true') return;
      for (let i = 0; i < 6; i++) {
        const h = document.createElement('span');
        h.className = 'pop'; h.textContent = '♥';
        h.style.cssText = `left:${r.left + r.width / 2 - 6}px;top:${r.top}px;--x:${Math.cos(i) * 40}px;--y:${-20 - Math.abs(Math.sin(i)) * 45}px`;
        document.body.append(h);
        setTimeout(() => h.remove(), 800);
      }
    }, 60);
  });

  // shortcuts: N next, P previous, M mute, L like
  const keys = { n: 'nxt', p: 'prv', m: 'mute', l: 'pLike' };
  document.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.repeat || /input|textarea/i.test(e.target.tagName)) return;
    const id = keys[e.key.toLowerCase()];
    if (id && !$('app').hidden) $(id).click();
  });
  sync();
})();
