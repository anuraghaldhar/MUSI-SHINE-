/* Roaming cat: walks, sits, sleeps, dances to music. Tap for hearts. */
(() => {
  const cat = document.createElement('button');
  cat.type = 'button'; cat.className = 'mcat sit'; cat.setAttribute('aria-label', 'Pet the cat');
  cat.innerHTML = `<i></i><svg viewBox="0 0 80 60" aria-hidden="true"><g stroke="#2B2350" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" fill="#FFD9A8">
    <path class="tail" fill="none" d="M18 42C4 42 4 24 12 18"/>
    <path class="leg a" d="M24 46v10h6V46"/><path class="leg b" d="M48 46v10h6V46"/>
    <ellipse cx="36" cy="40" rx="21" ry="13"/>
    <path d="M42 30L44 6l10 9h8l10-9 2 24q-2 13-16 13T42 30z"/>
    <g class="open" fill="#2B2350"><circle cx="51" cy="27" r="2"/><circle cx="66" cy="27" r="2"/></g>
    <path class="shut" fill="none" d="M48 27q3 3 6 0M63 27q3 3 6 0"/>
    <path fill="none" d="M55 33q2 3 4 0q2 3 4 0"/></g>
    <g fill="#FF8FB1"><circle cx="48" cy="33" r="3"/><circle cx="69" cy="33" r="3"/></g></svg>`;
  document.body.append(cat);
  const say = cat.querySelector('i');
  let x = 16;
  const mood = (m) => { cat.classList.remove('walk', 'sit', 'sleep', 'dance'); cat.classList.add(m); say.textContent = m === 'sleep' ? 'z z' : m === 'dance' ? '♪' : ''; };

  (function live() {
    const playing = document.getElementById('np')?.classList.contains('is-playing');
    const roll = Math.random();
    let wait = 3500;
    if (roll < 0.5) {
      const nx = 8 + Math.random() * Math.max(0, innerWidth - 80);
      wait = Math.abs(nx - x) * 18 + 200;
      cat.style.transitionDuration = `${wait}ms`;
      cat.classList.toggle('left', nx < x);
      x = nx; mood('walk'); cat.style.translate = `${x}px 0`;
    } else mood(playing ? 'dance' : roll < 0.75 ? 'sit' : 'sleep');
    setTimeout(live, wait);
  })();

  cat.onclick = () => {
    say.textContent = ['meow ♥', 'purr…', 'prrr ♪'][Math.floor(Math.random() * 3)];
    cat.classList.add('hop'); setTimeout(() => cat.classList.remove('hop'), 500);
  };
})();
