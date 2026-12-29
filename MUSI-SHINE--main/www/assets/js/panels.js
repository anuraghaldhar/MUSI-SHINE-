/** Opens / closes the Tracks and About panels with a cinematic slide. */
export class Panels {
  constructor({ scene, panels, onOpen = {} }) {
    this.scene = scene;
    this.panels = panels;           // { tracks: { el, buttons: [] }, about: { el, buttons: [] } }
    this.onOpen = onOpen;
    this.current = null;
    this.lastFocus = null;

    for (const [name, p] of Object.entries(panels)) {
      p.el.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => this.close()));
      p.el.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); this.close(); } });
    }
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && this.current) this.close(); });
  }

  toggle(name, opts) { this.current === name ? this.close() : this.open(name, opts); }

  open(name, { focusSearch = false } = {}) {
    if (this.current === name) {
      if (focusSearch && this.onOpen.search) this.onOpen.search();
      return;
    }
    if (this.current) this._hide(this.current, true);
    else this.lastFocus = document.activeElement;

    const p = this.panels[name];
    this.current = name;
    p.el.hidden = false;
    p.el.classList.remove('is-closing');
    p.el.classList.add('is-opening');
    p.el.addEventListener('animationend', () => p.el.classList.remove('is-opening'), { once: true });
    this.scene.classList.add('panel-open');
    this._aria(name);

    this.onOpen[name] && this.onOpen[name]();
    if (focusSearch && this.onOpen.search) this.onOpen.search();
    else { p.el.tabIndex = -1; p.el.style.outline = 'none'; p.el.focus({ preventScroll: true }); }
  }

  close() {
    if (!this.current) return;
    const name = this.current;
    this.current = null;
    this.scene.classList.remove('panel-open');
    this._hide(name, false);
    this._aria(null);
    const f = this.lastFocus;
    this.lastFocus = null;
    if (f && document.contains(f) && f.focus && f.offsetParent !== null) f.focus({ preventScroll: true });
  }

  _hide(name, instant) {
    const el = this.panels[name].el;
    el.classList.remove('is-opening');
    if (instant) { el.hidden = true; el.classList.remove('is-closing'); return; }
    el.classList.add('is-closing');
    const done = () => { if (el.classList.contains('is-closing')) { el.hidden = true; el.classList.remove('is-closing'); } };
    el.addEventListener('animationend', done, { once: true });
    setTimeout(done, 600);                                   // safety net (reduced motion etc.)
  }

  _aria(active) {
    for (const [name, p] of Object.entries(this.panels)) {
      p.buttons.forEach((b) => b.setAttribute('aria-expanded', String(name === active)));
    }
  }
}
