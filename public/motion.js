// Movimiento con muelles: cada animación parte de donde está y de la velocidad que lleva,
// así que se puede cortar, agarrar con el dedo o cambiar de destino en cualquier momento.

export const calm = matchMedia('(prefers-reduced-motion: reduce)');
const wide = matchMedia('(min-width: 40rem)');
const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

const moving = new Set();
let last = 0;
let frame = 0;
function tick(now) {
  const dt = clamp((now - last) / 1000, 0.001, 0.064); // Tras un tirón no se salta media animación.
  last = now;
  for (const s of [...moving]) s.advance(dt);
  frame = moving.size ? requestAnimationFrame(tick) : 0;
}

export class Spring {
  constructor(value, apply) {
    Object.assign(this, { value, apply, velocity: 0, target: value });
  }

  // response: segundos que tarda, más o menos. damping: 1 sin rebote; menos, con él.
  to(target, { velocity = this.velocity, response = 0.36, damping = 1, done } = {}) {
    Object.assign(this, { target, velocity, damping, done, omega: (2 * Math.PI) / response });
    if (calm.matches) {
      this.set(target);
      done?.();
      return;
    }
    moving.add(this);
    if (!frame) {
      last = performance.now();
      frame = requestAnimationFrame(tick);
    }
  }

  // Lo deja quieto en un sitio, por ejemplo, bajo el dedo.
  set(value) {
    moving.delete(this);
    this.value = value;
    this.velocity = 0;
    this.apply(value);
  }

  get active() {
    return moving.has(this);
  }

  // Solución exacta del muelle: va igual a 60 que a 120 imágenes por segundo.
  advance(dt) {
    const { omega: w, damping: z } = this;
    const x = this.value - this.target;
    const v = this.velocity;
    const decay = Math.exp(-z * w * dt);
    let next;
    if (z < 1) {
      const wd = w * Math.sqrt(1 - z * z);
      const b = (v + z * w * x) / wd;
      const [cos, sin] = [Math.cos(wd * dt), Math.sin(wd * dt)];
      next = decay * (x * cos + b * sin);
      this.velocity = decay * ((b * wd - z * w * x) * cos - (x * wd + z * w * b) * sin);
    } else {
      const b = v + w * x;
      next = decay * (x + b * dt);
      this.velocity = decay * (b - w * (x + b * dt));
    }
    this.value = this.target + next;
    if (Math.abs(next) < 0.002 * (this.scale ?? 100) && Math.abs(this.velocity) < 0.05 * (this.scale ?? 100)) {
      const { done } = this;
      this.set(this.target);
      done?.();
    } else this.apply(this.value);
  }
}

// Velocidad del dedo en sus últimos instantes, en píxeles por segundo.
function tracker() {
  let points = [];
  return {
    add(position, time) {
      points.push([position, time]);
      points = points.filter(([, t]) => time - t < 110);
    },
    velocity(time) {
      const [first, end] = [points[0], points.at(-1)];
      return !first || time - end[1] > 80 || end[1] === first[1] ? 0 : ((end[0] - first[0]) / (end[1] - first[1])) * 1000;
    },
  };
}
// Dónde acabaría lo lanzado si se dejara deslizar.
const project = (velocity) => velocity * 0.4;
// Más allá del límite sigue al dedo cada vez menos.
const rubber = (over, size) => Math.sign(over) * size * (1 - 1 / ((Math.abs(over) * 0.55) / size + 1));

const buzz = () => {
  if (navigator.userActivation?.hasBeenActive) navigator.vibrate?.(8);
};

// ---------- Respuesta al tocar ----------

const PRESSABLE = 'button, .button, .card, .book, .chip, .dish > a, #bar a';
export function feelPresses() {
  let pressed = null;
  let start = null;
  const release = () => {
    pressed?.classList.remove('pressed');
    pressed = null;
  };
  addEventListener('pointerdown', (e) => {
    release();
    const target = e.target.closest?.(PRESSABLE);
    if (!e.isPrimary || e.button || !target || target.disabled || target.matches('li')) return;
    pressed = target;
    start = e;
    target.classList.add('pressed');
  }, { passive: true });
  addEventListener('pointermove', (e) => {
    if (pressed && Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY) > 12) release();
  }, { passive: true });
  for (const type of ['pointerup', 'pointercancel', 'blur']) addEventListener(type, release, { passive: true });
  addEventListener('change', (e) => {
    if (e.target.matches?.('.switch input, .ingredients input')) buzz();
  });
}

// ---------- Paneles ----------

// Abre un <dialog> que sube desde abajo. Al cerrarlo deja de estorbar al momento, y termina de irse por su cuenta.
// Con drag se puede arrastrar hacia abajo para cerrarlo, también a mitad de una animación.
export function present(dialog, { drag = false } = {}) {
  const nativeClose = dialog.close;
  let distance = 1;
  let state = 'open'; // open, dismissing (aún se puede agarrar), leaving (cerrado, yéndose) o gone
  const floating = () => drag && wide.matches; // En pantallas grandes es una ventana centrada.
  const y = new Spring(0, (value) => {
    const shown = clamp(1 - value / distance, 0, 1);
    dialog.style.translate = `0 ${value}px`;
    dialog.style.setProperty('--shade', shown);
    dialog.style.opacity = floating() ? shown : '';
    if (state === 'open' || state === 'gone' || shown > 0.02) return;
    if (state === 'leaving') dialog.remove();
    else finish();
  });
  const finish = () => {
    state = 'gone';
    y.set(distance);
    nativeClose.call(dialog);
  };
  const dismiss = (velocity) => {
    if (state !== 'open') return;
    state = 'dismissing';
    y.to(distance, { velocity, response: 0.32 });
  };

  dialog.close = (value) => {
    if (!dialog.open) return;
    nativeClose.call(dialog, value);
    if (state === 'gone') return;
    state = 'leaving';
    if (calm.matches || !dialog.showPopover) return dialog.remove();
    // Como popover sigue por encima de todo, pero ya no recibe toques.
    dialog.inert = true;
    dialog.setAttribute('aria-hidden', 'true');
    dialog.popover = 'manual';
    dialog.showPopover();
    y.to(distance, { response: 0.32 });
  };
  dialog.addEventListener('close', () => {
    if (state !== 'leaving') dialog.remove();
  });
  // Escape. El selector de archivos también lanza «cancel», y ese no es para cerrar.
  dialog.addEventListener('cancel', (e) => {
    if (e.target !== dialog) return;
    e.preventDefault();
    dismiss();
  });

  document.body.append(dialog);
  dialog.showModal();
  distance = floating() ? 48 : dialog.offsetHeight;
  y.set(distance);
  y.to(0, { response: 0.4 });
  if (!drag) return;

  // Tocar fuera lo cierra; tocar otra vez mientras se va lo quita ya.
  let pressedOutside = false;
  const outside = ({ target, clientX, clientY }) => {
    const box = dialog.getBoundingClientRect();
    return target === dialog && (clientY < box.top || clientY > box.bottom || clientX < box.left || clientX > box.right);
  };
  dialog.addEventListener('pointerdown', (e) => { pressedOutside = outside(e); });
  dialog.addEventListener('click', (e) => {
    // El teclado también lanza clics, sin posición.
    if (!pressedOutside || !e.clientY || !outside(e)) return;
    if (state === 'dismissing') finish();
    else dismiss();
  });

  let grab = null;
  const begin = (x, startY, target, time) => {
    const caught = y.active;
    grab = { x, y: startY, from: y.value, target, claimed: false, caught, wasDismissing: state === 'dismissing', track: tracker() };
    grab.track.add(startY, time);
    if (caught) y.set(y.value);
  };
  const atTop = (node) => {
    for (; node && node !== dialog.parentNode; node = node.parentElement) if (node.scrollTop > 0) return false;
    return true;
  };
  // Devuelve si el gesto es para mover el panel, y no para desplazar lo de dentro.
  const move = (x, at, time) => {
    if (!grab) return false;
    const [dx, dy] = [x - grab.x, at - grab.y];
    if (!grab.claimed) {
      if (Math.hypot(dx, dy) < 4) return false;
      if (!grab.caught && (dy <= 0 || Math.abs(dx) > dy || !atTop(grab.target))) {
        grab = null;
        return false;
      }
      grab.claimed = true;
      state = 'open';
    }
    grab.track.add(at, time);
    const wanted = grab.from + dy;
    y.set(wanted < 0 ? rubber(wanted, dialog.offsetHeight) : wanted);
    return true;
  };
  const end = (time) => {
    if (!grab) return;
    const { claimed, caught, wasDismissing, track } = grab;
    grab = null;
    if (!claimed) {
      if (!caught) return;
      state = 'open';
      return wasDismissing ? dismiss(0) : y.to(0, { velocity: 0 });
    }
    const velocity = track.velocity(time);
    if (y.value + project(velocity) > dialog.offsetHeight * 0.4) {
      buzz();
      dismiss(velocity);
    } else y.to(0, { velocity, damping: velocity ? 0.82 : 1 });
  };
  dialog.addEventListener('touchstart', (e) => {
    if (e.touches.length > 1 || outside({ target: e.target, clientX: e.touches[0].clientX, clientY: e.touches[0].clientY })) return;
    begin(e.touches[0].clientX, e.touches[0].clientY, e.target, e.timeStamp);
  }, { passive: true });
  dialog.addEventListener('touchmove', (e) => {
    if (move(e.touches[0].clientX, e.touches[0].clientY, e.timeStamp) && e.cancelable) e.preventDefault();
  }, { passive: false });
  for (const type of ['touchend', 'touchcancel']) dialog.addEventListener(type, (e) => end(e.timeStamp));
}

// ---------- Cambio de pantalla ----------

// Lo que se mueve al cambiar: todo menos los selectores de pestañas, que se quedan en su sitio.
const parts = (root) => [...root.children].flatMap((n) => (n.matches('.views') ? [] : n.querySelector('.views') ? parts(n) : [n]));
let entering = null;

function glide(nodes, { x, opacity }, to, options) {
  const state = { x, opacity };
  const paint = () => {
    for (const n of nodes) {
      n.style.translate = state.x ? `${state.x}px` : '';
      n.style.opacity = state.opacity >= 1 ? '' : state.opacity;
    }
  };
  const move = new Spring(x, (v) => { state.x = v; paint(); });
  const fade = new Spring(opacity, (v) => { state.opacity = clamp(v, 0, 1); paint(); });
  fade.scale = 1;
  paint();
  move.to(to.x, options);
  fade.to(to.opacity, { response: options.fade, done: options.done });
  return { state, stop: () => { move.set(0); fade.set(1); } };
}

// direction: 1 al entrar en algo, -1 al volver y 0 entre pestañas. La pantalla nueva se puede usar desde el primer momento.
export function changeScreen(view, swap, direction) {
  if (calm.matches || direction === null) {
    entering?.stop();
    entering = null;
    return swap();
  }
  const now = entering ? { ...entering.state } : { x: 0, opacity: 1 };
  entering?.stop();
  const width = Math.min(view.clientWidth, 480);
  if (direction) {
    const ghost = document.createElement('div');
    ghost.className = 'ghost';
    ghost.inert = true;
    ghost.setAttribute('aria-hidden', 'true');
    const inner = document.createElement('div');
    inner.className = 'screen';
    const scrolled = scrollY;
    inner.append(...view.childNodes);
    ghost.append(inner);
    document.body.append(ghost);
    ghost.scrollTop = scrolled;
    glide([...inner.children], now, { x: -direction * width * 0.14, opacity: 0 }, { response: 0.4, fade: 0.2, done: () => ghost.remove() });
  }
  swap();
  entering = glide(direction ? [...view.children] : parts(view), { x: direction * width * 0.28, opacity: 0 }, { x: 0, opacity: 1 }, { response: 0.4, fade: direction ? 0.36 : 0.24 });
}

// ---------- Selector de pestañas ----------

// La pastilla resbala hasta la opción elegida, también si las pestañas se han vuelto a pintar en otra pantalla.
let shownTabs = new Map();
// Las de un panel van aparte: no hacen olvidar las de la pantalla que hay debajo.
export function slideTabs(view, { panel = false } = {}) {
  const before = panel ? new Map() : shownTabs;
  const shown = new Map();
  if (!panel) shownTabs = shown;
  for (const nav of view.querySelectorAll('.views')) {
    const key = nav.className;
    const previous = before.get(key);
    const paint = () => {
      nav.style.setProperty('--x', `${x.value}px`);
      nav.style.setProperty('--w', `${w.value}px`);
    };
    const x = new Spring(previous?.x.value ?? 0, paint);
    const w = new Spring(previous?.w.value ?? 0, paint);
    const place = (animate) => {
      const chosen = nav.querySelector('[aria-pressed=true], [aria-current]');
      if (!chosen?.offsetWidth) return;
      if (animate && w.value) {
        x.to(chosen.offsetLeft, { response: 0.34, damping: 0.82 });
        w.to(chosen.offsetWidth, { response: 0.34 });
      } else {
        w.set(chosen.offsetWidth);
        x.set(chosen.offsetLeft);
      }
    };
    paint();
    x.velocity = previous?.x.velocity ?? 0;
    place(Boolean(previous));
    new MutationObserver(() => place(true)).observe(nav, { childList: true, subtree: true, attributeFilter: ['aria-pressed', 'aria-current'] });
    let width = nav.offsetWidth;
    new ResizeObserver(() => {
      if (nav.offsetWidth !== width) place(false);
      width = nav.offsetWidth;
    }).observe(nav);
    shown.set(key, { x, w });
  }
}

// ---------- Páginas que se pasan con el dedo ----------

export function pager(stage, track, count, onSwipe) {
  let page = 0;
  let grab = null;
  const x = new Spring(0, (value) => { track.style.translate = `${value}px`; });
  const size = () => stage.clientWidth;
  stage.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' || !e.isPrimary) return;
    grab = { id: e.pointerId, x: e.clientX, y: e.clientY, from: x.value, claimed: x.active, page, track: tracker() };
    grab.track.add(e.clientX, e.timeStamp);
    if (x.active) x.set(x.value); // Se para bajo el dedo.
  });
  stage.addEventListener('pointermove', (e) => {
    if (e.pointerId !== grab?.id) return;
    const dx = e.clientX - grab.x;
    if (!grab.claimed) {
      if (Math.abs(dx) < 6 || Math.abs(dx) < Math.abs(e.clientY - grab.y)) return;
      grab.claimed = true;
      stage.setPointerCapture(e.pointerId);
    }
    grab.track.add(e.clientX, e.timeStamp);
    const wanted = grab.from + dx;
    const end = -(count - 1) * size();
    x.set(wanted > 0 ? rubber(wanted, size()) : wanted < end ? end + rubber(wanted - end, size()) : wanted);
  });
  const release = (e) => {
    if (e.pointerId !== grab?.id) return;
    const { claimed, track: speed, page: from } = grab;
    grab = null;
    if (!claimed) return;
    const velocity = e.type === 'pointerup' ? speed.velocity(e.timeStamp) : 0;
    const wanted = clamp(Math.round(-(x.value + project(velocity)) / size()), Math.max(0, from - 1), Math.min(count - 1, from + 1));
    x.velocity = velocity;
    if (wanted === page) settle();
    else {
      buzz();
      onSwipe(wanted);
    }
  };
  stage.addEventListener('pointerup', release);
  stage.addEventListener('pointercancel', release);
  const settle = () => x.to(-page * size(), { response: 0.38, damping: 0.9 });
  new ResizeObserver(() => { if (!grab) x.set(-page * size()); }).observe(stage);
  return (to) => {
    page = to;
    settle();
  };
}
