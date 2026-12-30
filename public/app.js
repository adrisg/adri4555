import { changeScreen, feelPresses, pager, present, slideTabs } from '/motion.js';

const view = document.querySelector('#view');
const toast = document.querySelector('#toast');
const bar = document.querySelector('#bar');
const SHARED = 'compartido';

// ---------- Utilidades ----------

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.flat().filter((c) => c != null && c !== false));
  return node;
}

const ICONS = {
  home: 'M4 11l8-7 8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z',
  books: 'M5 4h4v16H5zM9 4h4v16H9zM14 5l4-1 3 15-4 1z',
  plus: 'M12 5v14M5 12h14',
  back: 'M15 5l-7 7 7 7',
  next: 'M9 5l7 7-7 7',
  close: 'M6 6l12 12M18 6L6 18',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM16 16l5 5',
  calendar: 'M4 6h16v14H4zM4 10.500h16M8 3.500v4M16 3.500v4',
  cart: 'M3 4h2.500l2.200 11h10l2-8H6.300M9 19.500h.01M16.500 19.500h.01',
  pencil: 'M4 20l1-4L16 5l3 3L8 19z',
  settings: 'M4 7h9M19 7h1M4 17h1M11 17h9M16 4.500v5M8 14.500v5',
  share: 'M12 15V4M8 7.500L12 3.500l4 3.500M6 11H5v9h14v-9h-1',
  up: 'M6 15l6-6 6 6',
  down: 'M6 9l6 6 6-6',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.500 20.500c0-4 3.500-6 7.500-6s7.500 2 7.500 6',
  camera: 'M4 8h4l1.5-3h5L16 8h4v11H4zM12 16.5a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4z',
  people: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20c0-4 3-6 6.500-6s6.500 2 6.500 6M16 4.500a3.500 3.500 0 0 1 0 6.500M18 14.500c2.300.8 3.500 2.700 3.500 5.500',
  sound: 'M4 9.500v5h3.500L12 19V5L7.500 9.500zM15.500 9a4 4 0 0 1 0 6M18 6.500a8 8 0 0 1 0 11',
};
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}
function iconLink(name, label, href) {
  const link = el('a', { href, className: 'button round quiet' }, icon(name));
  link.setAttribute('aria-label', label);
  return link;
}
function iconButton(name, label, onclick) {
  const button = el('button', { type: 'button', className: 'round quiet', onclick }, icon(name));
  button.setAttribute('aria-label', label);
  return button;
}

// Recorta la foto con la comida en el centro, o lo más cerca que se pueda sin dejar huecos.
function centerOn(img, x, y) {
  const { width, height } = img.getBoundingClientRect();
  const scale = Math.max(width / img.naturalWidth, height / img.naturalHeight);
  const place = (point, size, box) => {
    const spare = size * scale - box;
    return spare > 1 ? Math.min(1, Math.max(0, (point * size * scale - box / 2) / spare)) * 100 : 50;
  };
  img.style.objectPosition = `${place(x, img.naturalWidth, width)}% ${place(y, img.naturalHeight, height)}%`;
}

// Foto o, si no hay o no carga, la inicial sobre gris.
function cover(name, image) {
  const box = el('span', { className: 'cover' }, [...name.trim()][0] ?? '?');
  box.setAttribute('aria-hidden', 'true');
  if (image) {
    const img = el('img', { src: image, alt: '', loading: 'lazy' });
    const focus = /#foco=(\d+),(\d+)$/.exec(image);
    if (focus) img.addEventListener('load', () => centerOn(img, focus[1] / 100, focus[2] / 100));
    img.addEventListener('error', () => img.remove());
    box.append(img);
  }
  return box;
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function minutes(n) {
  if (!n) return null;
  const h = Math.floor(n / 60);
  const m = Math.round(n % 60);
  return [h && `${h} h`, m && `${m} min`].filter(Boolean).join(' ');
}

let toastTimer;
function say(message, { busy = false, sticky = busy, actions = [] } = {}) {
  clearTimeout(toastTimer);
  toast.hidden = !message;
  // Al ocultarse conserva el texto, para que no se vacíe mientras se va.
  if (message) toast.replaceChildren(...[busy && el('span', { className: 'spinner' }), el('span', { textContent: message }), ...actions].filter(Boolean));
  if (message && !sticky) toastTimer = setTimeout(() => say(), 5000);
}

// Lo que hará falta se pide ya al apoyar el dedo en un enlace, sin esperar a que se levante.
const early = new Map();
function warm(hash) {
  const [, page, id, sub] = hash.split('/');
  const paths = ['/me', page === 'receta' && id && !sub && `/recipes/${id}`, page === 'descubrir' && id && `/discover/${id}`].filter(Boolean);
  for (const path of paths) {
    const found = api(path);
    found.catch(() => {}); // Si falla, lo dirá quien lo necesite.
    early.set(path, { found, until: performance.now() + 1500 });
  }
}
addEventListener('pointerdown', (e) => {
  const link = e.isPrimary && !e.button && e.target.closest?.('a[href^="#/"]');
  if (link) warm(link.getAttribute('href'));
}, { passive: true });

async function api(path, options = {}) {
  const ready = early.get(path);
  if (options.method && options.method !== 'GET') early.clear(); // Lo pedido antes de un cambio ya no vale.
  else if (ready) {
    early.delete(path);
    if (performance.now() < ready.until) return ready.found;
  }
  let res;
  try {
    res = await fetch(`/api${path}`, {
      ...options,
      headers: options.body ? { 'content-type': 'application/json' } : {},
    });
  } catch {
    throw new Error('Sin conexión con el servidor.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error ?? 'Algo ha fallado.'), { status: res.status });
  return data;
}
const send = (method, path, body) => api(path, { method, body: body && JSON.stringify(body) });

// Ejecuta una acción y enseña el error, si lo hay, en vez de dejarla a medias en silencio.
const attempt = (work) => async (event) => {
  event?.preventDefault();
  try {
    await work(event);
  } catch (err) {
    if (err.status === 401) showLogin();
    else say(err.message);
  }
};

// ---------- Paneles ----------

function openSheet(title, ...content) {
  const heading = el('h2', { textContent: title, id: 'sheet-title' });
  const sheet = el('dialog', { className: 'sheet' }, heading, ...content);
  sheet.setAttribute('aria-labelledby', 'sheet-title');
  present(sheet, { drag: true });
  return sheet;
}

function ask(title, detail, action) {
  return new Promise((resolve) => {
    let answer = false;
    const sheet = openSheet(title,
      el('p', { className: 'muted', textContent: detail }),
      el('div', { className: 'actions' },
        el('button', { textContent: action, onclick: () => { answer = true; sheet.close(); } }),
        el('button', { className: 'quiet', textContent: 'Cancelar', onclick: () => sheet.close() }),
      ),
    );
    sheet.addEventListener('close', () => resolve(answer));
  });
}

// ---------- Importar ----------

// Pone lo compartido en la cola del servidor y muestra el recetario, donde aparece su miniatura.
// Lo que se lee sale en Descubrir, y se avisa antes: de los enlaces, la primera vez; de lo propio, siempre.
async function warnPublishing({ text = '', url = '', images = [] }) {
  const seen = `aviso-publicar-${me.user.id}`;
  const fromLink = !images.length && /https?:\/\//i.test(`${url} ${text}`);
  if (fromLink && localStorage.getItem(seen)) return;
  const accepted = await ask('Se publicará en Descubrir', fromLink
    ? 'Las recetas que la app lee de un enlace se publican en Descubrir, donde las ven las demás cuentas. No se dice quién las ha guardado.'
    : `Las demás cuentas verán la receta, con su foto si la tiene. No se dice quién la ha guardado, salvo que la modifiques. Después puedes quitarla. Si prefieres que no se publique, escríbela a mano.`, 'Leer y publicar');
  if (!accepted) throw new Error('No se ha leído la receta.');
  if (fromLink) localStorage.setItem(seen, 'si');
}

async function importRecipe(payload, { publish = true } = {}) {
  // Un enlace de la propia app no se lee ni se publica: solo se copia.
  const own = /(?:\/r\/|#\/compartida\/)[0-9a-f]{32}\b/.test(`${payload.url ?? ''} ${payload.text ?? ''}`);
  if (publish && !own) await warnPublishing(payload);
  const { recipe, added, job } = await send('POST', '/import', { ...payload, publish: publish && !own });
  if (recipe) {
    say(added ? `Guardada en «${recipe.cookbookName}».` : `Esta receta ya estaba en «${recipe.cookbookName}».`);
    return go(`#/receta/${recipe.id}`);
  }
  await go(bookLink(job.cookbookId));
}

const bookLink = (id) => (id === me.cookbooks[0].id ? '#/' : `#/recetario/${id}`);

function go(hash) {
  if ((location.hash || '#/') === hash) return render();
  location.hash = hash;
}

// Las fotos del móvil son enormes: reducirlas ahorra datos y coste.
async function shrink(blob, size = 1568) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(blob);
  } catch {
    throw new Error('No se puede abrir esa imagen. Prueba con una captura de pantalla.');
  }
  const scale = Math.min(1, size / Math.max(bitmap.width, bitmap.height));
  const canvas = el('canvas', { width: Math.round(bitmap.width * scale), height: Math.round(bitmap.height * scale) });
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return { mediaType: 'image/jpeg', data: canvas.toDataURL('image/jpeg', 0.85).split(',')[1] };
}

let sharing = false;
async function processShared() {
  if (!('caches' in window) || sharing || !(await caches.has(SHARED))) return;
  const cache = await caches.open(SHARED);
  const saved = await cache.match('/compartido/datos');
  if (!saved) return;
  sharing = true;
  try {
    const { images: count, ...payload } = await saved.json();
    const images = [];
    for (let i = 0; i < count; i++) images.push(await shrink(await (await cache.match(`/compartido/${i}`)).blob()));
    await importRecipe({ ...payload, images });
    await caches.delete(SHARED);
  } catch (err) {
    if (err.status === 401) return showLogin();
    say(err.message, {
      sticky: true,
      actions: [
        el('button', { className: 'primary', textContent: 'Reintentar', onclick: processShared }),
        el('button', { textContent: 'Descartar', onclick: async () => { await caches.delete(SHARED); say(); } }),
      ],
    });
  } finally {
    sharing = false;
  }
}

let draftTitle = ''; // El nombre escrito en el panel, para el formulario de la receta nueva.

// Dos pestañas: crear una receta propia, o leer una que ya existe.
function openAdd() {
  const { cookbooks } = me;
  const text = el('textarea', { rows: 4, placeholder: 'Pega un enlace o el texto de la receta' });
  text.setAttribute('aria-label', 'Enlace o texto de la receta');
  let target = currentBook ?? cookbooks[0].id;
  // Cada pestaña tiene su selector, y los dos marcan siempre el mismo recetario.
  const targets = [1, 2].map(() => {
    const input = el('select', {}, cookbooks.map((b) => el('option', { value: b.id, textContent: b.name, selected: b.id === target })));
    input.addEventListener('change', () => {
      target = Number(input.value);
      for (const other of targets) other.input.value = target;
    });
    return { input, row: cookbooks.length > 1 && el('label', {}, 'Guardar en', input) };
  });
  const problem = problemLine();
  const photo = el('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true });
  const read = el('button', { className: 'primary', textContent: 'Leer receta' });
  const pick = el('button', { type: 'button', className: 'quiet', onclick: () => photo.click() }, icon('camera'), 'Usar fotos');

  async function submit(makePayload) {
    problem.hidden = true;
    read.disabled = pick.disabled = true;
    try {
      const payload = { ...(await makePayload()), cookbookId: target };
      await importRecipe(payload);
      sheet.close();
    } catch (err) {
      if (err.status === 401) return showLogin();
      problem.show(err.message);
    } finally {
      read.disabled = pick.disabled = false;
      photo.value = '';
    }
  }
  photo.addEventListener('change', () => {
    if (photo.files.length) submit(async () => ({ images: await Promise.all([...photo.files].slice(0, 5).map(shrink)) }));
  });
  const reading = el('form', {
    onsubmit: (event) => {
      event.preventDefault();
      if (text.value.trim()) submit(async () => ({ text: text.value }));
      else text.focus();
    },
  }, text, targets[0].row, !me.reads.unlimited && el('p', { className: 'muted', textContent: readsLeft() }), el('p', { className: 'muted', textContent: 'Lo que lea la app se publicará en Descubrir.' }), problem, read, pick, photo);

  // En el móvil no se entra directamente a escribir: saltaría el teclado y taparía las pestañas.
  const title = field('Nombre de la receta', { required: false, maxLength: 200, placeholder: 'Por ejemplo, Tortilla de patatas', autofocus: matchMedia('(pointer: fine)').matches });
  const creating = el('form', {
    onsubmit: (event) => {
      event.preventDefault();
      draftTitle = title.input.value.trim();
      go(`#/nueva/${target}`);
      sheet.close();
    },
  }, title.row, targets[1].row, el('p', { className: 'muted', textContent: 'La escribes tú, con sus ingredientes y sus pasos. Solo se publicará en Descubrir si quieres.' }), el('button', { className: 'primary', textContent: 'Continuar' }));

  const tabs = [['Crear receta', creating], ['Leer de…', reading]].map(([label, pane]) => ({
    pane,
    button: el('button', { type: 'button', textContent: label, onclick: () => show(pane) }),
  }));
  function show(chosen) {
    for (const { button, pane } of tabs) {
      button.setAttribute('aria-pressed', String(pane === chosen));
      pane.classList.toggle('away', pane !== chosen);
    }
  }
  show(creating);
  const sheet = openSheet('Añadir receta',
    el('div', { className: 'views two add-tabs' }, tabs.map(({ button }) => button)),
    el('div', { className: 'panes' }, creating, reading));
  slideTabs(sheet, { panel: true });
}

// ---------- Pantallas ----------
// Cada pantalla devuelve sus elementos; render() los muestra con una transición.

let me = null;
let currentBook = null;

function field(label, props) {
  const input = el('input', { required: true, ...props });
  return { input, row: el('label', {}, label, input) };
}

// Una invitación llega como #/invitacion/CODIGO: esa parte de la dirección no pasa por los registros del servidor.
const invitationCode = () => /^#\/invitacion\/([\w-]+)/.exec(location.hash)?.[1] ?? '';

const isSharedLink = () => location.hash.startsWith('#/compartida/');

function showLogin(creating = Boolean(invitationCode())) {
  say();
  closeDialogs();
  bar.hidden = true;
  const username = field('Nombre de usuario', { autocomplete: 'username', autocapitalize: 'none', maxLength: 30 });
  const password = field(creating ? 'Contraseña (mínimo 8 caracteres)' : 'Contraseña', {
    type: 'password',
    autocomplete: creating ? 'new-password' : 'current-password',
    minLength: creating ? 8 : 0,
  });
  const code = field('Código de invitación', { autocomplete: 'off', autocapitalize: 'none', value: invitationCode() });
  const form = el('form', {
    onsubmit: async (event) => {
      event.preventDefault();
      const body = { username: username.input.value, password: password.input.value };
      try {
        await send('POST', creating ? '/signup' : '/login', creating ? { ...body, code: code.input.value } : body);
        if (invitationCode()) history.replaceState(history.state, '', '/');
        say();
        if (await render()) await processShared();
      } catch (err) {
        say(err.message);
      }
    },
  },
  username.row,
  password.row,
  creating && code.row,
  el('button', { textContent: creating ? 'Crear cuenta' : 'Entrar' }),
  el('button', {
    type: 'button',
    className: 'quiet',
    textContent: creating ? 'Ya tengo cuenta' : 'Crear una cuenta',
    onclick: () => showLogin(!creating),
  }),
  isSharedLink() && el('button', { type: 'button', className: 'quiet', textContent: 'Volver a la receta', onclick: render }));
  view.replaceChildren(
    el('div', { className: 'welcome' },
      el('img', { src: '/icon-192.png', alt: '' }),
      el('h1', { textContent: creating ? 'Crea tu cuenta' : 'Tus recetas, listas para cocinar' }),
      form,
    ),
  );
  username.input.focus();
}

// Hueco para un error dentro de un panel, que tapa los avisos de abajo.
function problemLine() {
  const line = el('p', { className: 'error', hidden: true });
  line.setAttribute('role', 'alert');
  line.show = (text) => {
    line.textContent = text;
    line.hidden = false;
  };
  return line;
}

// Panel con un formulario: si algo falla, el error se ve dentro y no se pierde lo escrito.
function openForm(title, detail, fields, action, submit) {
  const problem = problemLine();
  const button = el('button', { textContent: action });
  const sheet = openSheet(title,
    detail && el('p', { className: 'muted', textContent: detail }),
    el('form', {
      onsubmit: async (event) => {
        event.preventDefault();
        problem.hidden = button.disabled = true;
        try {
          await submit();
          sheet.close();
        } catch (err) {
          if (err.status === 401) return showLogin();
          problem.show(err.message);
        } finally {
          button.disabled = false;
        }
      },
    }, fields.map((f) => f.row), problem, button),
  );
  return sheet;
}

function openNewUser() {
  const username = field('Nombre de usuario', { autocapitalize: 'none', autocomplete: 'off', maxLength: 30 });
  // Se ve al escribirla porque hay que dársela a la otra persona.
  const password = field('Contraseña (mínimo 8 caracteres)', { autocapitalize: 'none', autocomplete: 'off', minLength: 8, spellcheck: false });
  openForm('Nuevo usuario', 'Dale estos datos a la persona. Podrá cambiar la contraseña en Cuenta.', [username, password], 'Crear usuario', async () => {
    await send('POST', '/users', { username: username.input.value, password: password.input.value });
    await render();
    say('Usuario creado.');
  });
}

function openUsername() {
  const username = field('Nombre de usuario', { autocapitalize: 'none', autocomplete: 'username', maxLength: 30, value: me.user.username });
  openForm('Cambiar nombre', 'Es el nombre con el que entras y con el que te añaden a recetarios.', [username], 'Guardar', async () => {
    await send('POST', '/me/username', { username: username.input.value });
    await render();
    say('Nombre cambiado.');
  });
}

// Fuera de https el navegador no da acceso al portapapeles, así que se copia seleccionando el texto.
function openShare(recipe) {
  const sheet = openSheet('Compartir receta');
  const box = el('div', { className: 'actions' });
  sheet.append(box);
  const fill = () => {
    const token = recipe.shareToken;
    if (!token) {
      box.replaceChildren(
        el('p', { className: 'muted', textContent: 'Quien tenga el enlace podrá ver la receta sin cuenta, y guardarse una copia si tiene cuenta. Nadie podrá cambiar la tuya.' }),
        el('button', {
          className: 'primary',
          textContent: 'Crear enlace',
          onclick: attempt(async () => {
            ({ token: recipe.shareToken } = await send('POST', `/recipes/${recipe.id}/share`));
            fill();
          }),
        }),
      );
      return;
    }
    const { buttons, problem } = linkButtons(`${location.origin}/r/${token}`, `${recipe.title}:`);
    box.replaceChildren(...[
      el('p', { className: 'muted', textContent: 'Cualquiera con el enlace puede ver la receta, con los cambios que hagas. Quien la vea no puede cambiarla.' }),
      insecureNotice('Para compartir con alguien de fuera de tu red'),
      buttons,
      problem,
      el('button', {
        className: 'danger',
        textContent: 'Dejar de compartir',
        onclick: attempt(async () => {
          await send('DELETE', `/recipes/${recipe.id}/share`);
          recipe.shareToken = null;
          sheet.close();
          say('El enlace ya no funciona. Las copias que se hayan guardado siguen ahí.');
        }),
      }),
    ].filter(Boolean));
  };
  fill();
}

async function copyText(text, inside) {
  if (navigator.clipboard) return navigator.clipboard.writeText(text);
  const area = el('textarea', { value: text, readOnly: true, className: 'offscreen' });
  inside.append(area); // Dentro del panel: lo de fuera no se puede seleccionar mientras está abierto.
  area.select();
  const done = document.execCommand('copy');
  area.remove();
  if (!done) throw new Error('copiar');
}

// ---------- Límite de lecturas ----------

function readsLeft() {
  const { unlimited, left, limit, extra } = me.reads;
  if (unlimited) return null;
  return `${left === 1 ? 'Te queda' : 'Te quedan'} ${plural(left, 'lectura automática', 'lecturas automáticas')}. Tienes ${limit} al mes${extra ? ` y ${extra} extra` : ''}.`;
}
const readsOf = ({ unlimited, used, limit, extra }) =>
  (unlimited ? `${plural(used, 'lectura', 'lecturas')} este mes, sin límite` : `${used} de ${limit} lecturas este mes${extra ? `, ${extra} extra` : ''}`);
const countField = (label, props) => field(label, { type: 'number', inputMode: 'numeric', min: 0, step: 1, ...props });

function openDefaultReads(limit) {
  const number = countField('Lecturas al mes', { value: limit });
  openForm('Límite por defecto', 'Lo tienen todos los usuarios sin un límite propio. Los administradores no tienen límite.', [number], 'Guardar', async () => {
    await send('PUT', '/reads', { limit: Number(number.input.value) });
    await render();
    say('Límite cambiado.');
  });
}

function openUser(user, defaultLimit) {
  const { ownLimit, extra } = user.reads;
  const limit = countField('Lecturas al mes', { required: false, value: ownLimit ?? '', placeholder: `${defaultLimit}, el límite por defecto` });
  const more = countField('Lecturas extra', { value: extra });
  openForm(user.username, 'Las extra se gastan cuando se acaban las del mes, y no caducan.', [limit, more], 'Guardar', async () => {
    await send('PUT', `/users/${user.id}/reads`, { limit: limit.input.value === '' ? null : Number(limit.input.value), extra: Number(more.input.value) });
    await render();
    say('Límite cambiado.');
  }).append(el('button', {
    className: 'quiet',
    textContent: 'Hacer administrador',
    onclick: attempt(async () => {
      if (!(await ask(`¿Hacer administrador a ${user.username}?`, 'Podrá invitar, crear usuarios, cambiar los límites y nombrar a otros administradores.', 'Hacer administrador'))) return;
      await send('POST', `/users/${user.id}/admin`);
      await render();
    }),
  }));
}

// Botones de enviar y copiar un enlace, con el aviso si no se puede copiar.
function linkButtons(url, text) {
  const problem = problemLine();
  const copyButton = (label, value, className) => {
    const button = el('button', { className, textContent: label });
    button.addEventListener('click', async () => {
      try {
        await copyText(value, button.closest('dialog'));
        problem.hidden = true;
        button.textContent = 'Copiado';
        setTimeout(() => { button.textContent = label; }, 2000);
        button.focus();
      } catch {
        problem.show(`No se ha podido copiar. Cópialo a mano: ${value}`);
      }
    });
    return button;
  };
  const buttons = el('div', { className: 'actions' },
    navigator.share && el('button', {
      className: 'primary',
      textContent: 'Enviar enlace',
      onclick: () => navigator.share({ title: 'Recetario', text, url }).catch(() => {}), // Cerrar el menú de compartir no es un fallo.
    }),
    copyButton('Copiar enlace', url, navigator.share ? 'quiet' : 'primary'),
  );
  return { buttons, copyButton, problem };
}
const insecureNotice = (whom) => location.protocol !== 'https:' && el('p', {
  className: 'notice',
  textContent: `Has entrado por ${location.host} sin https, y el enlace llevará a esa misma dirección. ${whom}, entra antes por tu dirección con https.`,
});

async function openInvitation() {
  const { code } = await send('POST', '/invitations');
  const { buttons, copyButton, problem } = linkButtons(`${location.origin}/#/invitacion/${code}`, 'Crea tu cuenta en Recetario:');
  const sheet = openSheet('Invitación',
    el('p', { className: 'muted', textContent: 'Sirve para crear una sola cuenta y caduca en 7 días. Envíala ahora: no se volverá a mostrar.' }),
    insecureNotice('Para invitar a alguien de fuera de tu red'),
    buttons,
    el('p', { className: 'muted or', textContent: 'O dale solo el código' }),
    el('div', { className: 'code' }, el('span', { textContent: code }), copyButton('Copiar', code, 'quiet')),
    problem,
    el('button', { className: 'quiet close', textContent: 'Cerrar', onclick: () => sheet.close() }),
  );
  sheet.addEventListener('close', attempt(async () => {
    if (shownHash === '#/usuarios') await render();
  }));
}

function openPassword() {
  const current = field('Contraseña actual', { type: 'password', autocomplete: 'current-password' });
  const next = field('Contraseña nueva (mínimo 8 caracteres)', { type: 'password', autocomplete: 'new-password', minLength: 8 });
  openForm('Cambiar contraseña', 'Se cerrará la sesión en tus otros dispositivos.', [current, next], 'Cambiar contraseña', async () => {
    await send('POST', '/me/password', { current: current.input.value, next: next.input.value });
    say('Contraseña cambiada.');
  });
}

// Versión instalada y botón de actualizar. Mientras se instala, el servidor se reinicia y deja de responder un momento.
function updateSection(first) {
  const box = el('section');
  let update = first;
  let wanted = null; // Versión que había al pulsar «Actualizar».
  const day = (ms) => new Date(ms).toLocaleString('es', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  const request = (action, branch) => attempt(async () => {
    if (action === 'install') wanted = update.version;
    await send('POST', '/update', { action, branch });
    await refresh();
  });
  async function refresh() {
    const screen = turn;
    try {
      ({ update } = await api('/update'));
    } catch (err) {
      // Sin respuesta, o con el error de nginx, es que se está reiniciando: se vuelve a preguntar.
      if (err.status && err.status < 500) throw err;
    }
    if (screen !== turn) return;
    if (!update) return box.remove();
    if (wanted && !update.busy) {
      if (update.version !== wanted) return location.reload();
      wanted = null;
    }
    fill();
  }
  function branchPicker(branches) {
    const { input, row } = select('Instalar otra rama', branches.map(({ name, date }) => ({ id: name, name: `${name} (${day(date)})` })));
    return el('div', { className: 'branches' }, row,
      el('button', {
        className: 'quiet',
        textContent: 'Instalar esta rama',
        onclick: attempt(async () => {
          const name = input.value;
          if (!(await ask(`¿Instalar la rama «${name}»?`, 'La app se reiniciará con esa versión para todas las cuentas y con las mismas recetas. Podrás volver a la de ahora desde aquí.', 'Instalar'))) return;
          await request('install', name)();
        }),
      }));
  }
  function fill() {
    const { news, busy, installing, stuck, error, branch, branches } = update;
    const trying = branch && branch !== 'main';
    box.replaceChildren(...[
      el('h2', { textContent: 'Versión de la app' }),
      trying && el('p', { className: 'notice', textContent: `Estás probando la rama «${branch}».` }),
      stuck
        ? el('p', { className: 'error', textContent: 'El servidor no atiende la petición. Puede que el actualizador esté parado.' })
        : busy
          ? el('p', { className: 'busy' }, el('span', { className: 'spinner' }), installing ? 'Actualizando. Tarda unos minutos y la app se reiniciará.' : 'Buscando…')
          : el('p', { textContent: news.length ? 'Hay una versión nueva:' : `Tienes la última versión${trying ? ' de esta rama' : ''}.` }),
      !busy && news.length > 0 && el('ul', { className: 'news' }, news.map((n) => el('li', { textContent: n }))),
      !busy && error && el('p', { className: 'error', textContent: error }),
      el('p', { className: 'muted', textContent: `Instalada: ${update.version}, del ${day(update.date)}. Última comprobación: ${day(update.checkedAt)}.` }),
      !busy && el('div', { className: 'manage' },
        news.length > 0 && el('button', { className: 'primary', textContent: 'Actualizar', onclick: request('install') }),
        el('button', { className: 'quiet', textContent: 'Buscar actualizaciones', onclick: request('check') }),
      ),
      !busy && branches.length > 0 && branchPicker(branches),
    ].filter(Boolean));
    if (busy) poll(refresh);
  }
  fill();
  return box;
}

// Los administradores tienen pestañas: lo suyo, los usuarios, todas las recetas y la app.
function accountTabs(page) {
  if (!me.user.isAdmin) return null;
  // news dice qué hay pendiente en la pestaña, que lleva entonces un punto.
  const tab = (label, target, news) => {
    const link = el('a', { className: `button${news ? ' news-dot' : ''}`, href: `#/${target}`, textContent: label });
    if (news) link.setAttribute('aria-label', `${label}, ${news}`);
    if (target === page) link.setAttribute('aria-current', 'page');
    return link;
  };
  const tabs = el('nav', { className: 'views account-tabs' },
    tab('Mi cuenta', 'cuenta'),
    tab('Usuarios', 'usuarios', me.requests && 'hay peticiones'),
    tab('Recetas', 'todas', me.pendingTranslations && 'hay algunas sin traducir'),
    tab('App', 'app', me.updateAvailable && 'hay una versión nueva'));
  tabs.setAttribute('aria-label', 'Cuenta');
  return tabs;
}

// Todas las recetas del servidor. Se recuerda lo buscado al volver de una receta.
const placeName = ({ addedBy, cookbookName, owner }) => `${addedBy ?? 'Cuenta borrada'} · ${cookbookName}${owner === addedBy ? '' : `, de ${owner}`}`;
const every = { tab: 'originals', text: '' };
async function everyScreen() {
  const [all, pending] = await Promise.all([api('/admin/recipes'), api('/admin/translations')]);
  const translateNow = (recipe) => attempt(async () => {
    say(`Traduciendo «${recipe.title}»…`, { busy: true });
    await send('POST', `/admin/recipes/${recipe.id}/translate`);
    if (location.hash === '#/todas') await render();
    say('Traducida al español.');
  });
  const leave = (recipe) => attempt(async () => {
    await send('DELETE', `/admin/recipes/${recipe.id}/translate`);
    await render();
    say('Se queda en su idioma. Quien quiera podrá traducirla desde la receta.');
  });
  const list = el('ul', { className: 'grid' });
  const none = el('p', { className: 'muted' });
  const about = el('p', { className: 'muted' });
  const search = el('input', { type: 'search', value: every.text, placeholder: 'Buscar por nombre, usuario o web' });
  search.setAttribute('aria-label', 'Buscar en todas las recetas');
  const detail = (r) => {
    const where = r.places.length > 1 ? `En ${r.places.length} recetarios` : r.places.length ? placeName(r.places[0]) : 'Guardada, sin recetario';
    if (every.tab === 'modified') return r.originalTitle && r.originalTitle !== r.title ? `${where} · de «${r.originalTitle}»` : where;
    return r.versions.length ? `${where} · ${r.versions.length} ${r.versions.length === 1 ? 'modificada' : 'modificadas'}` : where;
  };
  const choices = [['originals', 'Originales'], ['modified', 'Modificadas']].map(([tab, label]) => ({
    tab,
    button: el('button', { textContent: `${label} (${all[tab].length})`, onclick: () => { every.tab = tab; fill(); } }),
  }));
  function fill() {
    for (const { button, tab } of choices) button.setAttribute('aria-pressed', String(tab === every.tab));
    about.textContent = every.tab === 'originals'
      ? 'Las recetas de todas las cuentas, como se guardaron. Siguen aquí aunque alguien las modifique.'
      : 'Las recetas que alguien ha cambiado a mano.';
    const words = plain(every.text).split(/\s+/).filter(Boolean);
    const items = all[every.tab];
    const found = items.filter((r) => {
      const text = plain([r.title, r.sourceUrl, ...r.places.map((p) => `${placeName(p)} ${p.owner}`)].filter(Boolean).join(' '));
      return words.every((w) => text.includes(w));
    });
    none.hidden = found.length > 0;
    none.textContent = items.length ? 'Nada coincide con la búsqueda.' : 'Todavía no hay ninguna.';
    list.replaceChildren(...found.map((r) => el('li', {},
      el('a', { className: 'card', href: `#/todas/${r.id}${r.view === 'receta' ? '' : `/${r.view}`}` },
        cover(r.title, r.image), el('strong', { textContent: r.title }), el('span', { className: 'muted', textContent: detail(r) })))));
  }
  search.addEventListener('input', () => { every.text = search.value; fill(); });
  fill();
  return [
    el('div', { className: 'narrow' }, accountTabs('todas'), el('h1', { textContent: 'Todas las recetas' }),
      pending.length > 0 && el('section', {},
        el('h2', { textContent: `En otro idioma (${pending.length})` }),
        el('ul', { className: 'requests' }, pending.map((q) => el('li', {},
          cover(q.title, q.image),
          el('div', {},
            el('strong', { textContent: q.title }),
            el('small', { className: 'muted' }, `En ${languageName(q.language)} · `, el('a', { href: `#/todas/${q.id}`, textContent: 'ver receta' })),
            el('div', { className: 'answers' },
              el('button', { textContent: 'Traducir', onclick: translateNow(q) }),
              el('button', { className: 'quiet', textContent: 'Dejar así', onclick: leave(q) })),
          ),
        ))))),
    el('div', { className: 'views two' }, choices.map(({ button }) => button)),
    about,
    el('div', { className: 'search' }, icon('search'), search),
    none,
    list,
  ];
}

// La original de una receta modificada, solo para verla.
async function originalScreen(id, back, path) {
  const r = await api(`${path}/${id}/original`);
  return recipeArticle({ ...r, note: 'Original' },
    el('div', { className: 'top' }, iconLink('back', 'Volver a la modificada', back)),
    r.sourceUrl && el('div', { className: 'manage' },
      el('a', { className: 'button quiet', href: r.sourceUrl, target: '_blank', rel: 'noreferrer', textContent: 'Abrir el enlace' })),
  );
}

async function everyRecipeScreen(id, saved) {
  const r = await api(`/admin/${saved ? 'originals' : 'recipes'}/${id}`);
  return recipeArticle({ ...r, addedBy: null },
    el('div', { className: 'top' },
      iconLink('back', 'Volver a todas las recetas', '#/todas'),
      el('span', { className: 'spacer' }),
      saved && el('button', { className: 'quiet', textContent: 'Guardar en mis recetas', onclick: attempt(() => importRecipe({ url: r.sourceUrl }, { publish: false })) }),
    ),
    el('div', { className: 'manage' },
      r.originalTitle && el('a', { className: 'button quiet', href: `#/todas/${id}/original`, textContent: 'Ver la original' }),
      r.places && el('section', { className: 'places' },
        el('h2', { textContent: 'Dónde está' }),
        el('ul', {}, r.places.map((p) => el('li', { textContent: placeName(p) })))),
      r.versions?.length > 0 && el('section', { className: 'places' },
        el('h2', { textContent: 'Modificadas' }),
        el('ul', {}, r.versions.map((v) => el('li', {}, el('a', { href: `#/todas/${v.id}`, textContent: v.title }), ` ${v.places.map(placeName).join(', ')}`)))),
      r.sourceUrl && el('a', { className: 'button quiet', href: r.sourceUrl, target: '_blank', rel: 'noreferrer', textContent: 'Abrir el enlace' }),
      !saved && r.sourceUrl && el('button', {
        className: 'quiet',
        textContent: 'Volver a leer',
        onclick: attempt(async () => {
          if (!(await ask('¿Volver a leer la receta?', `Se sustituirá por una lectura nueva en todos los recetarios donde nadie la haya cambiado${r.edited ? ', y también aquí, donde se perderán los cambios hechos a mano' : ''}.`, 'Volver a leer'))) return;
          await send('POST', `/admin/recipes/${id}/reread`);
          say('Se está leyendo. Tardará un poco en cambiar.');
        }),
      }),
    ),
  );
}

async function usersScreen() {
  const [users, invitations, { limit }, { reread, nutrition }] = await Promise.all([api('/users'), api('/invitations'), api('/reads'), api('/requests')]);
  const answer = (method, path, message, busy) => attempt(async () => {
    if (busy) say(busy, { busy: true });
    await send(method, path);
    if (location.hash === '#/usuarios') await render();
    say(message);
  });
  const requests = [
    ...reread.map((q) => ({ ...q, wants: 'volver a leerla', action: 'Volver a leer', path: `/requests/${q.id}`, done: 'Aceptada. Se está leyendo.' })),
    ...nutrition.map((q) => ({ ...q, wants: 'calcular las calorías', action: 'Calcular', path: `/nutrition-requests/${q.id}`, done: 'Aceptada. Calorías calculadas.', busy: 'Calculando las calorías…' })),
  ];
  const date = (ms) => new Date(ms).toLocaleDateString('es', { day: 'numeric', month: 'long' });
  return [
    el('div', { className: 'narrow' },
      accountTabs('usuarios'),
      el('h1', { textContent: 'Usuarios' }),
      requests.length > 0 && el('section', {},
        el('h2', { textContent: 'Peticiones' }),
        el('ul', { className: 'requests' }, requests.map((q) => el('li', {},
          cover(q.title, q.image),
          el('div', {},
            el('strong', { textContent: q.title }),
            el('small', { className: 'muted' }, `${q.username} pide ${q.wants} · `, el('a', { href: `#/todas/${q.recipeId}`, textContent: 'ver receta' })),
            el('div', { className: 'answers' },
              el('button', { textContent: q.action, onclick: answer('POST', q.path, q.done, q.busy) }),
              el('button', { className: 'quiet', textContent: 'Rechazar', onclick: answer('DELETE', q.path, 'Petición rechazada.') })),
          ),
        ))),
        el('h2', { textContent: 'Cuentas' })),
      el('ul', { className: 'people' }, users.map((u) => el('li', {},
        cover(u.username),
        el('span', {}, u.username + (u.isAdmin ? ' (administrador)' : ''), el('small', { className: 'muted', textContent: readsOf(u.reads) })),
        !u.isAdmin && el('button', { className: 'quiet', textContent: 'Gestionar', onclick: () => openUser(u, limit) }),
      ))),
      invitations.length > 0 && el('h2', { textContent: 'Invitaciones sin usar' }),
      invitations.length > 0 && el('ul', { className: 'people' }, invitations.map((i) => el('li', {},
        el('span', { textContent: `De ${i.createdBy}, caduca el ${date(i.expiresAt)}` }),
        el('button', {
          className: 'quiet',
          textContent: 'Anular',
          onclick: attempt(async () => {
            await send('DELETE', `/invitations/${i.id}`);
            await render();
          }),
        }),
      ))),
      el('div', { className: 'manage' },
        el('button', { onclick: attempt(openInvitation) }, icon('plus'), 'Invitar'),
        el('button', { className: 'quiet', textContent: 'Crear usuario', onclick: openNewUser }),
      ),
    ),
  ];
}

async function appScreen() {
  const [{ update }, { limit }] = await Promise.all([api('/update'), api('/reads')]);
  return [
    el('div', { className: 'narrow' },
      accountTabs('app'),
      el('h1', { textContent: 'App' }),
      update ? updateSection(update) : el('section', {},
        el('h2', { textContent: 'Versión de la app' }),
        el('p', { className: 'muted', textContent: 'El botón de actualizar no está activado. Se activa en el servidor, con: sudo bash deploy/boton-actualizar.sh activar' })),
      el('section', {},
        el('h2', { textContent: 'Lecturas automáticas' }),
        el('p', { textContent: `Cada usuario puede leer ${plural(limit, 'receta', 'recetas')} al mes con la IA, salvo que tenga un límite propio.` }),
        el('button', { className: 'quiet', textContent: 'Cambiar límite', onclick: () => openDefaultReads(limit) })),
    ),
  ];
}

function languageField() {
  const input = el('select', {}, Object.entries(me.languages).map(([value, name]) => el('option', { value, textContent: name[0].toUpperCase() + name.slice(1), selected: value === me.user.language })));
  input.addEventListener('change', attempt(async () => {
    await send('POST', '/me/language', { language: input.value });
    me.user.language = input.value;
    untranslated.clear();
    say('Idioma guardado.');
  }));
  return el('div', { className: 'language-field' },
    el('label', {}, 'Idioma de las recetas', input),
    el('p', { className: 'muted', textContent: 'En las recetas que estén en otro idioma podrás pulsar Traducir.' }));
}

function accountScreen() {
  const { username, isAdmin } = me.user;
  return [
    el('div', { className: 'narrow' },
      accountTabs('cuenta'),
      el('h1', { textContent: username }),
      isAdmin && el('p', { className: 'muted', textContent: 'Administrador' }),
      el('p', { textContent: 'Para que te añadan a un recetario, di este nombre de usuario.' }),
      !isAdmin && el('p', { textContent: readsLeft() }),
      languageField(),
      el('div', { className: 'manage' },
        el('button', { className: 'quiet', textContent: 'Cambiar nombre', onclick: openUsername }),
        el('button', { className: 'quiet', textContent: 'Cambiar contraseña', onclick: openPassword }),
        el('button', {
          className: 'quiet',
          textContent: 'Cerrar sesión',
          onclick: attempt(async () => {
            await send('POST', '/logout');
            await caches.delete(SHARED);
            history.replaceState(history.state, '', '/');
            showLogin();
          }),
        }),
      ),
    ),
  ];
}

function cookbooksScreen() {
  return [
    el('div', { className: 'top' }, el('h1', { textContent: 'Recetarios' })),
    el('ul', { className: 'books' },
      me.cookbooks.map((b) => el('li', {},
        el('a', { className: 'book', href: `#/recetario/${b.id}` },
          cover(b.name),
          el('span', {},
            el('strong', { textContent: b.name }),
            el('span', {
              className: 'muted',
              textContent: `${plural(b.recipeCount, 'receta', 'recetas')}, ${b.personal ? 'privado' : plural(b.memberCount, 'persona', 'personas')}`,
            }),
          ),
        ),
      )),
    ),
    el('button', { className: 'quiet', onclick: openNewCookbook }, icon('plus'), 'Nuevo recetario'),
  ];
}

function openNewCookbook() {
  const name = field('Nombre', { maxLength: 60, placeholder: 'Por ejemplo, Familia' });
  openForm('Nuevo recetario', 'Todas las personas que añadas verán sus recetas y podrán añadir más.', [name], 'Crear recetario', async () => {
    const { id } = await send('POST', '/cookbooks', { name: name.input.value });
    go(`#/recetario/${id}/personas`);
  });
}

// Gente de un recetario o de un calendario. kind es su nombre con artículo: «el recetario».
function peopleSection(path, group, kind, leaveHash) {
  const isOwner = group.ownerId === me.user.id;
  const manages = group.canManage ?? isOwner;
  const roleOf = (m) => (m.id === group.ownerId ? ` (creó ${kind})` : m.isAdmin ? ' (administrador)' : '');
  const username = field('Nombre de usuario', { autocapitalize: 'none', autocomplete: 'off' });
  const of = kind.replace(/^el /, 'del ');
  return [
    manages && el('form', {
      onsubmit: attempt(async () => {
        await send('POST', `${path}/members`, { username: username.input.value });
        await render();
        say('Cuenta añadida.');
      }),
    }, username.row, el('button', { textContent: 'Añadir' })),
    el('ul', { className: 'people' },
      group.members.map((m) => el('li', {},
        cover(m.username),
        el('span', { textContent: m.username + roleOf(m) }),
        isOwner && m.id !== me.user.id && m.isAdmin !== undefined && el('button', {
          className: 'quiet',
          textContent: m.isAdmin ? 'Quitar admin' : 'Hacer admin',
          onclick: attempt(async () => {
            await send('PUT', `${path}/members/${m.id}`, { isAdmin: !m.isAdmin });
            await render();
          }),
        }),
        manages && ![me.user.id, group.ownerId].includes(m.id) && (isOwner || !m.isAdmin) && el('button', {
          className: 'quiet',
          textContent: 'Quitar',
          onclick: attempt(async () => {
            if (!(await ask(`¿Quitar a ${m.username}?`, `Dejará de ver «${group.name}».`, 'Quitar'))) return;
            await send('DELETE', `${path}/members/${m.id}`);
            await render();
          }),
        }),
      )),
    ),
    el('button', {
      className: 'danger',
      textContent: isOwner ? `Borrar ${kind.slice(3)}` : `Salir ${of}`,
      onclick: attempt(async () => {
        const sure = isOwner
          ? await ask(`¿Borrar «${group.name}»?`, 'Se borrará todo lo que contiene para todo el mundo.', 'Borrar')
          : await ask(`¿Salir de «${group.name}»?`, kind === 'el calendario' ? 'Lo que añadiste seguirá apuntado, pero sin abrir tus recetas.' : 'Las recetas que añadiste seguirán en él.', 'Salir');
        if (!sure) return;
        await send('DELETE', isOwner ? path : `${path}/members/${me.user.id}`);
        location.hash = leaveHash;
      }),
    }),
  ];
}

async function peopleScreen(id) {
  const book = await api(`/cookbooks/${id}`);
  return [
    el('div', { className: 'top' }, iconLink('back', `Volver a ${book.name}`, `#/recetario/${id}`)),
    el('div', { className: 'narrow' },
      el('h1', { textContent: 'Personas' }),
      el('p', { className: 'muted', textContent: book.name }),
      !book.personal && peopleSection(`/cookbooks/${id}`, book, 'el recetario', '#/recetarios'),
    ),
  ];
}

const recipeCard = (r) => el('li', {},
  el('a', { className: 'card', href: `#/receta/${r.id}` },
    cover(r.title, r.image),
    el('strong', { textContent: r.title }),
    el('span', { className: 'muted', textContent: minutes(r.totalMinutes) ?? plural(r.ingredients, 'ingrediente', 'ingredientes') }),
  ),
);

function jobCard(job, refresh) {
  const failed = job.status === 'failed';
  const box = cover(job.title, job.image);
  box.classList.add('pending');
  if (!failed) box.append(el('span', { className: job.status === 'reading' ? 'spinner' : 'dots' }));
  const act = (method, path) => attempt(async () => {
    await send(method, path);
    await refresh();
  });
  return el('li', { className: 'card' },
    box,
    el('strong', { textContent: job.title }),
    el('span', { className: failed ? 'error' : 'muted', textContent: failed ? job.error : job.status === 'reading' ? 'Leyendo…' : 'En cola' }),
    el('div', { className: 'job-actions' },
      failed && el('button', { textContent: 'Reintentar', onclick: act('POST', `/jobs/${job.id}/retry`) }),
      el('button', { textContent: failed ? 'Descartar' : 'Cancelar', onclick: act('DELETE', `/jobs/${job.id}`) }),
    ),
  );
}

// Pregunta por la cola mientras quede algo por leer y se siga en la misma pantalla.
let pollTimer;
function poll(work, delay = 2500) {
  clearTimeout(pollTimer);
  const screen = turn;
  pollTimer = setTimeout(async () => {
    if (screen !== turn) return;
    try {
      if (document.visibilityState === 'visible') await work();
      else poll(work, delay);
    } catch (err) {
      if (err.status === 401) showLogin();
      else poll(work, delay);
    }
  }, delay);
}

// Para buscar sin distinguir tildes ni mayúsculas.
const plain = (text) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

// Una receta copiada en varios recetarios sale una sola vez.
function withoutCopies(recipes) {
  const seen = new Set();
  return recipes.filter((r) => !seen.has(r.same) && seen.add(r.same));
}

async function utensilsScreen(selected) {
  const recipes = await api('/recipes');
  const unique = withoutCopies(recipes);
  const count = (name) => unique.filter((r) => r.utensils?.includes(name)).length;
  const used = me.utensils.filter((name) => count(name) || name === selected);
  const shown = selected ? unique.filter((r) => r.utensils?.includes(selected)) : unique.filter((r) => r.utensils?.length);
  return [
    el('div', { className: 'top' }, iconLink('back', 'Volver a mis recetas', '#/')),
    el('h1', { textContent: 'Utensilios' }),
    used.length
      ? el('div', { className: 'chips' }, used.map((name) => {
          const chip = el('a', { className: 'chip', href: name === selected ? '#/utensilios' : utensilLink(name) }, name, el('span', { textContent: count(name) }));
          if (name === selected) chip.setAttribute('aria-current', 'true');
          return chip;
        }))
      : el('div', { className: 'empty' },
          el('strong', { textContent: 'Aún no hay utensilios' }),
          el('p', { className: 'muted', textContent: 'Aparecerán aquí al guardar recetas que usen horno, airfryer, sartén y otros.' })),
    el('ul', { className: 'grid' }, shown.map(recipeCard)),
  ];
}
const utensilLink = (name) => `#/utensilios/${encodeURIComponent(name)}`;

// Arriba de la pantalla de inicio: las propias y las de todos.
function homeTabs(page) {
  const tabs = el('nav', { className: 'views two home-tabs' }, [['Mis recetas', ''], ['Descubrir', 'descubrir']].map(([label, target]) => {
    const link = el('a', { className: 'button', href: `#/${target}`, textContent: label });
    if (target === page) link.setAttribute('aria-current', 'page');
    return link;
  }));
  tabs.setAttribute('aria-label', 'Recetas');
  return tabs;
}

// De dónde sale una receta de Descubrir. Lo que lee la IA no es de nadie: se dice de dónde lo ha leído.
const SITES = { 'instagram.com': 'Instagram', 'tiktok.com': 'TikTok', 'youtube.com': 'YouTube', 'youtu.be': 'YouTube', 'facebook.com': 'Facebook', 'fb.watch': 'Facebook' };
function creditOf({ author, modified, sourceUrl, origin }) {
  if (author) return `${modified ? 'Modificada' : 'Creada'} por ${author}`;
  if (!sourceUrl) return origin ? `Leída de ${origin === 'foto' ? 'una foto' : 'un texto'}` : null;
  const host = new URL(sourceUrl).hostname.replace(/^www\./, '');
  const site = Object.keys(SITES).find((name) => host === name || host.endsWith(`.${name}`));
  return `Leída de ${SITES[site] ?? host}`;
}

const discovering = { text: '' }; // Se recuerda lo buscado al volver de una receta.
async function discoverScreen() {
  const load = (before = '') => api(`/discover?q=${encodeURIComponent(discovering.text)}&before=${before}`);
  const list = el('ul', { className: 'grid' });
  const none = el('div', { className: 'empty', hidden: true });
  const search = el('input', { type: 'search', value: discovering.text, placeholder: 'Buscar por nombre o ingrediente' });
  search.setAttribute('aria-label', 'Buscar en Descubrir');
  const more = el('button', { className: 'quiet more', textContent: 'Ver más' });
  let last = '';
  const card = (r) => el('li', {}, el('a', { className: 'card', href: `#/descubrir/${r.id}` },
    cover(r.title, r.image),
    el('strong', { textContent: r.title }),
    el('span', { className: 'muted', textContent: [r.hidden && 'Oculta', creditOf(r), minutes(r.totalMinutes)].filter(Boolean).join(' · ') })));
  const add = (page) => {
    list.append(...page.recipes.map(card));
    last = page.recipes.at(-1)?.id ?? '';
    more.hidden = !page.more;
  };
  const fill = (page) => {
    list.replaceChildren();
    add(page);
    none.hidden = page.recipes.length > 0;
    none.replaceChildren(...(discovering.text
      ? [el('strong', { textContent: 'Nada coincide con la búsqueda' })]
      : [el('strong', { textContent: 'Aún no hay recetas publicadas' }), el('p', { className: 'muted', textContent: 'Aquí saldrán las que la app lea y las que la gente publique.' })]));
  };
  let latest = 0;
  more.addEventListener('click', attempt(async () => {
    const asked = latest;
    const page = await load(last);
    if (asked === latest) add(page);
  }));
  let timer;
  search.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(attempt(async () => {
      discovering.text = search.value;
      const asked = ++latest;
      const page = await load();
      if (asked === latest) fill(page);
    }), 200);
  });
  const first = await load();
  fill(first);
  return [
    homeTabs('descubrir'),
    first.waiting > 0 && el('div', { className: 'notice' },
      el('p', { textContent: `Hay ${plural(first.waiting, 'receta leída', 'recetas leídas')} de enlaces sin publicar, de antes de que se avisara. Si las publicas, no se dirá quién las guardó.` }),
      el('button', {
        className: 'quiet',
        textContent: 'Publicarlas',
        onclick: attempt(async () => {
          if (!(await ask('¿Publicar las recetas de enlaces?', `Todas las cuentas verán en Descubrir ${plural(first.waiting, 'receta', 'recetas')}, como se leyeron. Podrás ocultar las que quieras.`, 'Publicar'))) return;
          await send('POST', '/admin/discover');
          await render();
          say('Publicadas en Descubrir.');
        }),
      })),
    el('div', { className: 'search' }, icon('search'), search),
    none,
    list,
    more,
  ];
}

// Receta de Descubrir: se mira y se guarda, pero no se cambia.
async function discoveredScreen(id) {
  const path = `/discover/${id}`;
  const found = await api(path);
  const r = inMyLanguage({ ...found, id: `descubrir-${id}` });
  const translated = Boolean(found.translation);
  return recipeArticle({ ...r, notice: translated ? languageNotice(r) : r.language && r.language !== me.user.language && el('p', { className: 'muted', textContent: `Está en ${languageName(r.language)}. Podrás traducirla cuando la guardes.` }) , note: creditOf(r) },
    el('div', { className: 'top' },
      iconLink('back', 'Volver a Descubrir', '#/descubrir'),
      el('span', { className: 'spacer' }),
      r.mine
        ? el('a', { className: 'button quiet', href: `#/receta/${r.mine.id}`, textContent: `Ya la tienes en ${r.mine.cookbookName}` })
        : el('button', { className: 'primary', textContent: 'Guardar', onclick: () => openCopy(r, path) }),
    ),
    el('div', { className: 'manage' },
      r.sourceUrl && el('a', { className: 'button quiet', href: r.sourceUrl, target: '_blank', rel: 'noreferrer', textContent: 'Abrir el enlace' }),
      me.user.isAdmin && el('button', {
        className: r.hidden ? 'quiet' : 'danger',
        textContent: r.hidden ? 'Volver a mostrar' : 'Ocultar de Descubrir',
        onclick: attempt(async () => {
          await send(r.hidden ? 'DELETE' : 'POST', `${path}/hide`);
          await render();
          say(r.hidden ? 'Vuelve a verse en Descubrir.' : 'Ya solo la ven los administradores.');
        }),
      }),
    ),
  );
}

async function cookbookScreen(id) {
  const book = id ? me.cookbooks.find((b) => b.id === Number(id)) : me.cookbooks[0];
  if (!book) throw new Error('No encuentro ese recetario.');
  let [recipes, jobs] = await Promise.all([api(`/cookbooks/${book.id}/recipes`), api('/jobs')]);
  currentBook = book.id;
  const list = el('ul', { className: 'grid' });
  const none = el('div', { className: 'empty', hidden: true });
  const search = el('input', { type: 'search', placeholder: 'Buscar por nombre o ingrediente' });
  search.setAttribute('aria-label', 'Buscar recetas');

  const searchBox = el('div', { className: 'search' }, icon('search'), search);
  const utensils = el('nav', { className: 'chips strip' });
  utensils.setAttribute('aria-label', 'Buscar por utensilio');
  const fill = (items) => {
    const used = me.utensils.filter((name) => recipes.some((r) => r.utensils?.includes(name)));
    utensils.hidden = !used.length;
    utensils.replaceChildren(...used.map((name) => el('a', { className: 'chip', href: utensilLink(name), textContent: name })));
    // Al buscar solo salen recetas ya leídas.
    const pending = search.value ? [] : jobs.filter((j) => j.cookbookId === book.id);
    const busy = new Set(pending.map((j) => j.recipeId));
    const empty = !items.length && !pending.length;
    searchBox.hidden = !recipes.length;
    none.hidden = !empty;
    none.replaceChildren(
      ...(search.value
        ? [el('strong', { textContent: 'Nada coincide con la búsqueda' })]
        : [
            el('strong', { textContent: 'Aún no hay recetas' }),
            el('p', {
              className: 'muted',
              textContent: book.personal
                ? 'En cualquier app, pulsa Compartir y elige Recetario.'
                : 'Añade una aquí o cópiala desde otro recetario.',
            }),
            el('button', { className: 'primary', textContent: 'Añadir receta', onclick: openAdd }),
            book.personal && el('p', {}, el('a', { href: '#/descubrir', textContent: 'Descubrir recetas de otros' })),
          ].filter(Boolean)),
    );
    list.replaceChildren(...pending.map((j) => jobCard(j, refresh)), ...items.filter((r) => !busy.has(r.id)).map(recipeCard));
  };

  const signature = () => JSON.stringify(jobs);
  async function refresh() {
    const screen = turn;
    const before = signature();
    const fresh = await api('/jobs');
    // Si alguna ha salido de la cola, ya hay receta nueva que enseñar.
    const finished = jobs.some((j) => !fresh.some((f) => f.id === j.id));
    const latestRecipes = finished ? await api(`/cookbooks/${book.id}/recipes`) : recipes;
    if (screen !== turn) return;
    jobs = fresh;
    recipes = latestRecipes;
    if (signature() !== before && !search.value) fill(recipes);
    watch();
  }
  const watch = () => {
    if (jobs.some((j) => j.status !== 'failed')) poll(refresh);
  };

  let timer;
  let latest = 0;
  search.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(attempt(async () => {
      const turn = ++latest;
      const found = await api(`/cookbooks/${book.id}/recipes?q=${encodeURIComponent(search.value)}`);
      if (turn === latest) fill(found);
    }), 200);
  });
  fill(recipes);
  watch();

  return [
    id && el('div', { className: 'top' },
      iconLink('back', 'Volver a recetarios', '#/recetarios'),
      !book.personal && el('a', { className: 'button quiet', href: `#/recetario/${book.id}/personas` }, icon('people'), plural(book.memberCount, 'persona', 'personas')),
    ),
    id ? el('h1', { textContent: book.name }) : homeTabs(''),
    searchBox,
    utensils,
    none,
    list,
  ];
}

function openCopy(recipe, path = `/recipes/${recipe.id}`) {
  const others = me.cookbooks.filter((b) => b.id !== recipe.cookbookId);
  if (!others.length) return openNewCookbook();
  const problem = problemLine();
  const sheet = openSheet('Copiar a…', problem,
    el('div', { className: 'actions' },
      others.map((b) => el('button', {
        className: 'quiet',
        textContent: b.name,
        onclick: async () => {
          try {
            await send('POST', `${path}/copy`, { cookbookId: b.id });
            sheet.close();
            say(`Copiada en «${b.name}».`);
          } catch (err) {
            problem.show(err.message);
          }
        },
      })),
    ),
  );
}

// Entre los pasos, una línea «# Salsa» indica que empieza otra parte del plato.
const partName = (step) => /^#+\s*(.+)/.exec(step)?.[1];
function stepParts(items) {
  const parts = [];
  let count = 0;
  for (const item of items) {
    const name = partName(item);
    if (name || !parts.length) parts.push({ name, first: count + 1, steps: [] });
    if (name) continue;
    parts.at(-1).steps.push(item);
    count++;
  }
  return parts;
}

// Lo que va al final entre paréntesis, «(para la salsa)», agrupa los ingredientes bajo un título.
function ingredientGroups(items) {
  const groups = new Map([['', []]]); // Los que no dicen para qué son van primero, sin título.
  for (const item of items) {
    const [, name, use] = /^(.*\S)\s*\(para (?:para )?([^()]+)\)$/is.exec(item) ?? [null, item, ''];
    const title = use && `Para ${use}`;
    if (!groups.has(title)) groups.set(title, []);
    groups.get(title).push(name);
  }
  return [...groups].filter(([, list]) => list.length);
}

// Los ingredientes por partes o, con el interruptor, todos en una lista. La elección vale para todas las recetas.
function ingredientList(ingredients) {
  // Las filas son siempre las mismas: al cambiar de vista se conserva lo que ya estaba marcado.
  const groups = ingredientGroups(ingredients).map(([use, items]) => [
    use,
    items.map((i) => el('li', {}, el('label', {}, el('input', { type: 'checkbox' }), el('span', { textContent: i })))),
  ]);
  const part = (use, rows) => el('div', { className: 'part' }, use && el('h3', { textContent: use }), el('ul', { className: 'ingredients' }, rows));
  const box = el('div');
  const together = el('input', { type: 'checkbox', checked: localStorage.getItem('juntos') === 'si' });
  together.setAttribute('role', 'switch');
  const fill = () => box.replaceChildren(
    ...(together.checked ? [part('', groups.flatMap(([, rows]) => rows))] : groups.map(([use, rows]) => part(use, rows))),
  );
  together.addEventListener('change', () => {
    localStorage.setItem('juntos', together.checked ? 'si' : 'no');
    fill();
  });
  fill();
  return [
    el('div', { className: 'section-head' },
      el('h2', { textContent: 'Ingredientes' }),
      groups.length > 1 && el('label', { className: 'switch' }, 'Todos juntos', together),
    ),
    box,
  ];
}

// Por qué no se ha usado el audio de un vídeo, o no entero.
const AUDIO = {
  'sin voz': ' En el audio del vídeo no se ha oído a nadie hablar.',
  incompleto: ' El audio no se ha podido escuchar entero.',
  memoria: ' No se ha escuchado el audio: al servidor le falta memoria.',
  fallo: ' No se ha podido escuchar el audio del vídeo.',
};

const MACROS = [
  { key: 'calories', label: 'Calorías', field: 'Calorías (kcal)', unit: 'kcal' },
  { key: 'protein', label: 'Proteínas', field: 'Proteínas (g)', unit: 'g' },
  { key: 'carbs', label: 'Hidratos', field: 'Hidratos (g)', unit: 'g' },
  { key: 'fat', label: 'Grasas', field: 'Grasas (g)', unit: 'g' },
];

// La receta entera, para las propias y las compartidas por enlace. Solo cambian los botones de arriba y de abajo.
function recipeArticle(r, top, manage) {
  const facts = [
    ['Para', r.servings],
    ['Preparación', minutes(r.prepMinutes)],
    ['Cocción', minutes(r.cookMinutes)],
    ['Total', minutes(r.totalMinutes)],
  ].filter(([, value]) => value);
  const macros = MACROS.filter(({ key }) => r.nutrition?.[key] != null);
  // Sin cuenta no hay recetas en las que buscar el utensilio.
  const utensils = r.utensils?.length > 0 && el('p', { className: 'chips' }, r.utensils.map((name) =>
    (me ? el('a', { className: 'chip', href: utensilLink(name), textContent: name }) : el('b', { className: 'chip', textContent: name }))));

  return [
    el('article', { className: 'recipe' },
      top,
      r.image && cover(r.title, r.image),
      el('h1', { textContent: r.title }),
      r.addedBy && r.addedById !== me?.user.id && el('p', { className: 'muted', textContent: `Añadida por ${r.addedBy}` }),
      r.notice,
      r.note && el('p', { className: 'muted', textContent: r.note }),
      r.originalTitle && el('p', { className: 'muted', textContent: r.originalTitle === r.title ? 'Modificada' : `Modificada, de «${r.originalTitle}»` }),
      r.summary && el('p', { className: 'summary', textContent: r.summary }),
      facts.length > 0 && el('dl', { className: 'facts' },
        facts.map(([name, value]) => el('div', {}, el('dt', { textContent: name }), el('dd', { textContent: value }))),
      ),
      macros.length > 0 && el('section', { className: 'macros' },
        el('dl', {}, macros.map(({ key, label, unit }) => el('div', {}, el('dt', { textContent: label }), el('dd', { textContent: `${r.nutrition[key]} ${unit}` })))),
        el('p', { className: 'muted', textContent: r.nutrition.estimated ? 'Por ración. Es un cálculo aproximado de la IA.' : 'Por ración.' })),
      utensils,
      el('div', { className: 'columns' },
        el('section', {},
          r.ingredients.length ? ingredientList(r.ingredients) : el('h2', { textContent: 'Ingredientes' }),
          !r.ingredients.length && el('p', { className: 'muted', textContent: 'La receta no traía los ingredientes.' }),
        ),
        el('section', {},
          el('h2', { textContent: 'Pasos' }),
          r.steps.length
            ? stepParts(r.steps).map(({ name, first, steps }) => {
                const list = el('ol', { className: 'steps', start: first }, steps.map((s) => el('li', {}, el('span', { textContent: s }))));
                list.style.counterReset = `step ${first - 1}`;
                return el('div', { className: 'part' }, name && el('h3', { textContent: name }), list);
              })
            : el('p', { className: 'muted', textContent: 'La receta no traía los pasos.' }),
          r.notes && el('h2', { textContent: 'Notas' }),
          r.notes && el('p', { textContent: r.notes }),
        ),
      ),
      r.sources?.length > 0 && el('p', { className: 'muted', textContent: `Leída de: ${r.sources.join(', ')}.${AUDIO[r.audio] ?? ''}` }),
      manage,
    ),
    r.steps.some((s) => !partName(s)) && el('div', { className: 'cook-bar' },
      el('button', { className: 'primary', textContent: 'Empezar a cocinar', onclick: () => openCooking(r) }),
    ),
  ];
}

// Las que se han pedido ver en su idioma aunque estén traducidas, hasta cerrar la app.
const untranslated = new Set();
const languageName = (code) => me.languages[code] ?? new Intl.DisplayNames('es', { type: 'language' }).of(code);
// La receta tal como se enseña: traducida si se puede y no se ha pedido la original.
function inMyLanguage(r) {
  if (!r.translation || untranslated.has(r.id)) return r;
  const originalTitle = r.originalTitle === r.title ? r.translation.title : r.originalTitle;
  return { ...r, ...r.translation, originalTitle, language: me.user.language, translatedFrom: r.language };
}
function languageNotice(r) {
  const { language } = me.user;
  if (r.translatedFrom || r.translation) {
    const from = languageName(r.translatedFrom ?? r.language);
    return el('div', { className: 'language' },
      el('span', { className: 'muted', textContent: r.translatedFrom ? `Traducida del ${from}` : `En ${from}` }),
      el('button', {
        className: 'quiet',
        textContent: `Ver en ${r.translatedFrom ? from : languageName(language)}`,
        onclick: () => {
          if (r.translatedFrom) untranslated.add(r.id);
          else untranslated.delete(r.id);
          return render();
        },
      }));
  }
  if (!r.language || r.language === language) return null;
  return el('div', { className: 'language' },
    el('span', { className: 'muted', textContent: `Está en ${languageName(r.language)}` }),
    el('button', {
      className: 'quiet',
      textContent: `Traducir al ${languageName(language)}`,
      onclick: attempt(async () => {
        const { unlimited, left } = me.reads;
        if (!unlimited && left > 0 && !(await ask('¿Traducir la receta?', `Gastará una de tus lecturas. ${left === 1 ? 'Es la última que te queda.' : `Te quedan ${left}.`} Después podrás verla traducida siempre que quieras, sin gastar más.`, 'Traducir'))) return;
        say('Traduciendo la receta…', { busy: true });
        await send('POST', `/recipes/${r.id}/translate`);
        untranslated.delete(r.id);
        if (location.hash === `#/receta/${r.id}`) await render();
        say('Traducida. La próxima vez la verás así.');
      }),
    }));
}

async function recipeScreen(id) {
  const r = inMyLanguage(await api(`/recipes/${id}`));
  const calculate = attempt(async () => {
    say('Calculando las calorías…', { busy: true });
    await send('POST', `/recipes/${id}/nutrition`);
    if (location.hash === `#/receta/${id}`) await render();
    say('Calorías calculadas.');
  });
  return recipeArticle({ ...r, notice: languageNotice(r) },
    el('div', { className: 'top' },
      fromCalendar || !r.cookbookId
        ? iconLink('back', 'Volver al calendario', '#/calendario')
        : iconLink('back', `Volver a ${r.cookbookName}`, bookLink(r.cookbookId)),
      el('span', { className: 'spacer' }),
      r.cookbookId && iconButton('calendar', 'Añadir al calendario', attempt(() => openPlanRecipe(r))),
      r.canEdit && iconButton('share', 'Compartir', () => openShare(r)),
      el('button', { className: 'quiet', textContent: 'Copiar', title: 'Copiar a otro recetario', onclick: () => openCopy(r) }),
    ),
    el('div', { className: 'manage' },
      r.canEdit && el('a', { className: 'button quiet', href: `#/receta/${id}/editar`, textContent: 'Editar' }),
      r.originalTitle && el('a', { className: 'button quiet', href: `#/receta/${id}/original`, textContent: 'Ver la original' }),
      r.canEdit && r.originalTitle && el('button', {
        className: 'quiet',
        textContent: 'Volver a la original',
        onclick: attempt(async () => {
          if (!(await ask('¿Volver a la original?', 'Se borrará esta versión modificada y en su lugar quedará la original.', 'Volver a la original'))) return;
          await send('POST', `/recipes/${id}/restore`);
          await render();
          say('Esta es la original.');
        }),
      }),
      r.canEdit && r.ingredients.length > 0 && me.user.isAdmin && el('button', { className: 'quiet', textContent: r.nutrition ? 'Recalcular calorías' : 'Calcular calorías', onclick: calculate }),
      r.canEdit && r.ingredients.length > 0 && !me.user.isAdmin && !r.nutrition && el('button', {
        className: 'quiet',
        disabled: r.nutritionRequested,
        textContent: r.nutritionRequested ? 'Calorías pedidas' : 'Pedir las calorías',
        onclick: attempt(async () => {
          if (!(await ask('¿Pedir que se calculen las calorías?', 'Lo decide un administrador. Si las sabes, puedes ponerlas tú en Editar.', 'Enviar petición'))) return;
          await send('POST', `/recipes/${id}/nutrition-request`);
          await render();
          say('Petición enviada a los administradores.');
        }),
      }),
      r.sourceUrl && el('a', { className: 'button quiet', href: r.sourceUrl, target: '_blank', rel: 'noreferrer', textContent: 'Abrir el enlace' }),
      r.sourceUrl && r.canEdit && !me.user.isAdmin && el('button', {
        className: 'quiet',
        disabled: r.rereadRequested,
        textContent: r.rereadRequested ? 'Relectura pedida' : 'Pedir que se vuelva a leer',
        onclick: attempt(async () => {
          if (!(await ask('¿Pedir que se vuelva a leer?', `Lo decide un administrador. Si acepta, la receta se sustituirá por una lectura nueva${r.edited ? ' y perderás los cambios que has hecho a mano' : ''}.`, 'Enviar petición'))) return;
          await send('POST', `/recipes/${id}/reread-request`);
          await render();
          say('Petición enviada a los administradores.');
        }),
      }),
      r.sourceUrl && r.canEdit && me.user.isAdmin && el('button', {
        className: 'quiet',
        textContent: 'Volver a leer',
        onclick: attempt(async () => {
          if (!(await ask('¿Volver a leer la receta?', r.edited
            ? 'Se sustituirá por una lectura nueva y perderás los cambios que has hecho a mano.'
            : 'Se sustituirá por una lectura nueva, también en los demás recetarios donde nadie la haya cambiado.', 'Volver a leer'))) return;
          await send('POST', `/recipes/${id}/reread`);
          location.hash = bookLink(r.cookbookId);
        }),
      }),
      r.canPublish && el('button', {
        className: 'quiet',
        textContent: r.published ? 'Quitar de Descubrir' : 'Publicar en Descubrir',
        onclick: attempt(async () => {
          if (!r.published && !(await ask('¿Publicar en Descubrir?', `La verán las demás cuentas${r.origin && !r.edited ? '' : ` con tu nombre de usuario, «${me.user.username}»,`} y podrán guardarse una copia. También verán los cambios que hagas${r.origin && !r.edited ? ', y entonces tu nombre de usuario' : ''}.`, 'Publicar'))) return;
          await send(r.published ? 'DELETE' : 'POST', `/recipes/${id}/publish`);
          await render();
          say(r.published ? 'Ya no está en Descubrir. Las copias que se hayan guardado siguen ahí.' : 'Publicada en Descubrir.');
        }),
      }),
      r.canEdit && el('button', {
        className: 'danger',
        textContent: 'Borrar receta',
        onclick: attempt(async () => {
          if (!(await ask('¿Borrar esta receta?', `«${r.title}» desaparecerá de «${r.cookbookName}».`, 'Borrar'))) return;
          await send('DELETE', `/recipes/${id}`);
          location.hash = bookLink(r.cookbookId);
          say('Receta borrada.');
        }),
      }),
    ),
  );
}

// Receta abierta con un enlace. Se puede ver sin cuenta.
async function sharedScreen(token) {
  const path = `/shared/${token}`;
  const r = await api(path);
  return recipeArticle(r,
    el('div', { className: 'top' },
      me && iconLink('back', 'Ir a mis recetas', '#/'),
      el('span', { className: 'spacer' }),
      me
        ? el('button', { className: 'quiet', textContent: 'Guardar en mi recetario', onclick: () => openCopy(r, path) })
        : el('button', { className: 'quiet', textContent: 'Entrar para guardarla', onclick: () => showLogin(false) }),
    ),
    r.sourceUrl && el('div', { className: 'manage' },
      el('a', { className: 'button quiet', href: r.sourceUrl, target: '_blank', rel: 'noreferrer', textContent: 'Abrir el enlace' })),
  );
}

const EMPTY_RECIPE = { title: '', ingredients: [], steps: [], utensils: [], image: null };

// Sin id, escribe una receta nueva en el recetario indicado.
async function editScreen(id, bookId) {
  const r = id ? inMyLanguage(await api(`/recipes/${id}`)) : { ...EMPTY_RECIPE, title: draftTitle };
  draftTitle = '';
  const book = me.cookbooks.find((b) => b.id === Number(bookId)) ?? me.cookbooks[0];
  const back = id ? `#/receta/${id}` : bookLink(book.id);
  const area = (label, value, rows, hint) => {
    const input = el('textarea', { rows, value });
    return { input, row: el('label', {}, label, hint && el('span', { className: 'hint', textContent: hint }), input) };
  };
  const number = (label, value) => field(label, { type: 'number', inputMode: 'numeric', min: 1, step: 1, required: false, value: value ? Math.round(value) : '' });
  // Cada línea es un elemento, así que los saltos que hubiera dentro de uno pasan a ser espacios.
  const join = (items) => items.map((i) => i.replace(/\s*\n\s*/g, ' ')).join('\n');
  const split = (text) => text.split('\n').map((l) => l.trim()).filter(Boolean);
  const minutesOf = (f) => (f.input.value ? Number(f.input.value) : null);

  const title = field('Nombre', { maxLength: 200, value: r.title });
  const summary = area('Resumen', r.summary ?? '', 2);
  const servings = field('Para', { maxLength: 200, required: false, value: r.servings ?? '' });
  const prep = number('Preparación (min)', r.prepMinutes);
  const cook = number('Cocción (min)', r.cookMinutes);
  const total = number('Total (min)', r.totalMinutes);
  const ingredients = area('Ingredientes', join(r.ingredients), 8, 'Uno por línea. Puedes añadir (para la salsa)');
  const steps = area('Pasos', join(r.steps), 10, 'Uno por línea. Para separar partes, escribe por ejemplo: # Salsa');
  const utensils = me.utensils.map((name) => el('input', { type: 'checkbox', value: name, checked: r.utensils?.includes(name) ?? false }));
  const macros = MACROS.map(({ key, field: label }) => [key, field(label, { type: 'number', inputMode: 'numeric', min: 0, step: 1, required: false, value: r.nutrition?.[key] ?? '' })]);
  const notes = area('Notas', r.notes ?? '', 3);
  const publish = el('input', { type: 'checkbox' });
  publish.setAttribute('role', 'switch');

  let photo; // undefined deja la que hay, null la quita.
  const file = el('input', { type: 'file', accept: 'image/*', hidden: true });
  const preview = el('div', { className: 'photo' });
  const showPhoto = (image) => preview.replaceChildren(...[
    image && cover(title.input.value || '?', image),
    el('button', { type: 'button', className: 'quiet', onclick: () => file.click() }, icon('camera'), image ? 'Cambiar foto' : 'Poner una foto'),
    image && el('button', { type: 'button', className: 'quiet', textContent: 'Quitar foto', onclick: () => { photo = null; showPhoto(null); } }),
  ].filter(Boolean));
  file.addEventListener('change', attempt(async () => {
    if (!file.files.length) return;
    const { mediaType, data } = await shrink(file.files[0], 1200);
    photo = data;
    file.value = '';
    showPhoto(`data:${mediaType};base64,${data}`);
  }));
  showPhoto(r.image);

  return [
    el('div', { className: 'top' }, iconLink('back', 'Volver sin guardar', back)),
    el('div', { className: 'narrow' },
      el('h1', { textContent: id ? 'Editar receta' : 'Nueva receta' }),
      r.translatedFrom && el('p', { className: 'muted', textContent: `Estás cambiando la traducción: la receta se guardará en ${languageName(r.language)}. Para cambiar la que está en ${languageName(r.translatedFrom)}, ábrela antes en ese idioma.` }),
      r.alsoIn?.length > 0 && el('p', { className: 'muted', textContent: `Solo cambiará en «${r.cookbookName}». En ${r.alsoIn.map((name) => `«${name}»`).join(', ')} seguirá como está.` }),
      id && !r.edited && el('p', { className: 'muted', textContent: 'La original se guarda, por si quieres volver a ella.' }),
      el('form', {
        onsubmit: attempt(async () => {
          const recipe = {
            title: title.input.value,
            summary: summary.input.value,
            servings: servings.input.value,
            prepMinutes: minutesOf(prep),
            cookMinutes: minutesOf(cook),
            totalMinutes: minutesOf(total),
            ingredients: split(ingredients.input.value),
            steps: split(steps.input.value),
            utensils: utensils.filter((u) => u.checked).map((u) => u.value),
            notes: notes.input.value,
            nutrition: Object.fromEntries(macros.map(([key, f]) => [key, f.input.value === '' ? null : Number(f.input.value)])),
            photo,
            ...(r.translatedFrom && { language: r.language }),
          };
          const saved = id ? await send('PUT', `/recipes/${id}`, recipe) : await send('POST', `/cookbooks/${book.id}/recipes`, recipe);
          if (publish.checked) await send('POST', `/recipes/${saved.id}/publish`);
          location.replace(id ? back : `#/receta/${saved.id}`);
          say(id ? 'Cambios guardados.' : `Receta guardada en «${book.name}»${publish.checked ? ' y publicada en Descubrir' : ''}.`);
        }),
      },
      title.row, preview, file, ingredients.row, steps.row, summary.row, servings.row,
      el('div', { className: 'times' }, prep.row, cook.row, total.row),
      el('fieldset', {}, el('legend', { textContent: 'Calorías y macros por ración' }),
        el('div', { className: 'macro-fields' }, macros.map(([, f]) => f.row))),
      el('fieldset', {}, el('legend', { textContent: 'Utensilios' }),
        el('div', { className: 'chips' }, utensils.map((u) => el('label', { className: 'chip' }, u, u.value)))),
      notes.row,
      !id && el('label', { className: 'switch publish' }, el('span', {}, 'Publicar en Descubrir', el('small', { className: 'muted', textContent: `La verán las demás cuentas, con tu nombre de usuario (${me.user.username}).` })), publish),
      el('button', { textContent: id ? 'Guardar cambios' : 'Guardar receta' }),
      el('a', { className: 'button quiet', href: back, textContent: 'Cancelar' })),
    ),
  ];
}

// ---------- Calendario ----------
// Los días son textos «2026-12-24» en la hora local, para que nadie los vea cambiados por su zona horaria.

const dateOf = (day) => new Date(`${day}T12:00`);
function dayText(date) {
  const two = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}
const today = () => dayText(new Date());
function addDays(day, n) {
  const date = dateOf(day);
  date.setDate(date.getDate() + n);
  return dayText(date);
}
const mondayOf = (day) => addDays(day, -((dateOf(day).getDay() + 6) % 7));
const showDay = (day, options) => dateOf(day).toLocaleDateString('es', options);

// El día y la vista se conservan al abrir una receta y volver.
let shownDay = null;
let shownView = null;
const VIEWS = { dia: 'Día', semana: 'Semana', agenda: 'Agenda', mes: 'Mes' };
const AGENDA_DAYS = 14;
const viewKey = () => `calendario-vista-${me.user.id}`; // Cada cuenta elige la suya.

function shownRange() {
  if (shownView === 'agenda') return { from: shownDay, to: addDays(shownDay, AGENDA_DAYS - 1) };
  if (shownView === 'mes') {
    const from = `${shownDay.slice(0, 7)}-01`;
    const last = dateOf(from);
    last.setMonth(last.getMonth() + 1, 0);
    return { from, to: dayText(last) };
  }
  return { from: mondayOf(shownDay), to: addDays(mondayOf(shownDay), 6) };
}
// El mismo día en otro mes, o el último si ese mes es más corto.
function addMonths(day, n) {
  const first = dateOf(`${day.slice(0, 7)}-01`);
  first.setMonth(first.getMonth() + n);
  const last = new Date(first);
  last.setMonth(last.getMonth() + 1, 0);
  first.setDate(Math.min(dateOf(day).getDate(), last.getDate()));
  return dayText(first);
}
let fromCalendar = false;
const REACTIONS = { '😋': 'Qué rico', '❤️': 'Me encanta', '👍': 'Me gusta', '👎': 'No me gusta' };

const lastCalendar = () => Number(localStorage.getItem('calendario'));

async function calendarScreen(id) {
  const calendars = await api('/calendars');
  if (!calendars.length) {
    return [
      el('div', { className: 'top' }, el('h1', { textContent: 'Calendario' })),
      el('div', { className: 'empty' },
        el('strong', { textContent: 'Planifica qué vais a comer' }),
        el('p', { className: 'muted', textContent: 'Crea un calendario, añade recetas a cada día y compártelo con quien quieras.' }),
        el('button', { className: 'primary', textContent: 'Crear calendario', onclick: openNewCalendar })),
    ];
  }
  const { id: current } = calendars.find((c) => c.id === (Number(id) || lastCalendar())) ?? calendars[0];
  localStorage.setItem('calendario', current);
  shownDay ??= today();
  if (!shownView) {
    const saved = localStorage.getItem(viewKey());
    shownView = saved in VIEWS ? saved : 'dia';
  }
  const load = ({ from, to }) => api(`/calendars/${current}?from=${from}&to=${to}`);
  let range = shownRange();
  let calendar = await load(range);

  const views = el('div', { className: 'views' });
  views.setAttribute('role', 'group');
  views.setAttribute('aria-label', 'Forma de ver el calendario');
  const nav = el('div', { className: 'week-nav' });
  const board = el('div', { className: 'board' });

  const same = (a, b) => a.from === b.from && a.to === b.to;
  async function refresh() {
    const screen = turn;
    const asked = range;
    const fresh = await load(asked);
    if (screen !== turn || asked !== range) return;
    const changed = JSON.stringify(fresh) !== JSON.stringify(calendar);
    calendar = fresh;
    if (changed) fill();
    poll(refresh, 15_000); // Para ver lo que hacen los demás.
  }
  // Cambia de día o de vista. Solo pide datos si hacen falta otras fechas.
  let latest = 0;
  const show = (day, view = shownView) => attempt(async () => {
    const mine = ++latest;
    const before = [shownDay, shownView];
    [shownDay, shownView] = [day, view];
    const wanted = shownRange();
    if (!same(wanted, range)) {
      try {
        const loaded = await load(wanted);
        if (mine !== latest) return;
        calendar = loaded;
        range = wanted;
      } catch (err) {
        if (mine === latest) [shownDay, shownView] = before;
        throw err;
      }
    }
    fill();
  });
  const entriesOf = (day, meal) => calendar.entries.filter((e) => e.day === day && (!meal || e.mealId === meal.id));
  const longDay = (day) => showDay(day, { weekday: 'long', day: 'numeric' });
  const addButton = (day, meal) => iconButton('plus', `Añadir a ${meal.name}, ${longDay(day)}`, attempt(() => openPlan(calendar, day, meal, refresh)));

  function reactions(entry) {
    if (calendar.memberCount < 2) return null;
    const mine = entry.reactions.find((r) => r.userId === me.user.id)?.reaction;
    return el('div', { className: 'reactions' },
      Object.entries(REACTIONS).map(([emoji, label]) => {
        const count = entry.reactions.filter((r) => r.reaction === emoji).length;
        const button = el('button', {
          type: 'button',
          className: 'quiet',
          onclick: attempt(async () => {
            await send('PUT', `/calendars/${current}/entries/${entry.id}/reaction`, { reaction: mine === emoji ? null : emoji });
            await refresh();
          }),
        }, emoji, count > 0 && el('span', { textContent: count }));
        button.setAttribute('aria-pressed', mine === emoji);
        button.setAttribute('aria-label', `${label}${count ? `, ${count}` : ''}`);
        return button;
      }),
      entry.reactions.length > 0 && el('p', { className: 'muted', textContent: entry.reactions.map((r) => `${r.username} ${r.reaction}`).join(' · ') }),
    );
  }

  function dish(entry) {
    const text = el('span', { className: 'dish-text' },
      el('strong', { textContent: entry.title }),
      (entry.minutes || entry.calories != null) && el('span', {
        className: 'muted',
        textContent: [minutes(entry.minutes), entry.calories != null && `${entry.calories} kcal`].filter(Boolean).join(' · '),
      }));
    const content = [entry.recipeId && cover(entry.title, entry.image), text];
    return el('li', { className: entry.image ? 'dish pictured' : 'dish' },
      entry.recipeId ? el('a', { href: `#/receta/${entry.recipeId}` }, content) : el('div', {}, content),
      calendar.canManage && iconButton('close', `Quitar ${entry.title}`, attempt(async () => {
        if (!(await ask(`¿Quitar «${entry.title}»?`, entry.recipeId ? 'Se quita del calendario; la receta no se borra.' : 'Se quita del calendario.', 'Quitar'))) return;
        await send('DELETE', `/calendars/${current}/entries/${entry.id}`);
        await refresh();
      })),
      reactions(entry),
    );
  }

  // Todas las comidas de un día, con sus huecos.
  const mealsOf = (day) => [
    el('h2', { className: 'day-name', textContent: longDay(day) }),
    ...calendar.meals.map((meal) => {
      const list = entriesOf(day, meal);
      return el('section', { className: 'meal' },
        el('div', { className: 'meal-head' }, el('h3', { textContent: meal.name }), calendar.canManage && addButton(day, meal)),
        list.length ? el('ul', {}, list.map(dish)) : el('p', { className: 'muted', textContent: 'Nada puesto' }),
      );
    }),
  ];
  function dayButton(day, className, ...content) {
    const count = entriesOf(day).length;
    const button = el('button', { type: 'button', className: day === today() ? `${className} today` : className, onclick: show(day) }, content);
    button.setAttribute('aria-label', `${longDay(day)}, ${plural(count, 'plato', 'platos')}`);
    if (day === shownDay) button.setAttribute('aria-current', 'date');
    return button;
  }
  const marks = (day) => el('span', { className: 'marks' }, entriesOf(day).slice(0, 4).map(() => el('i')));

  function dayBoard() {
    return [
      el('div', { className: 'day-strip' }, Array.from({ length: 7 }, (_, i) => {
        const day = addDays(range.from, i);
        return dayButton(day, '', el('small', { textContent: 'LMXJVSD'[i] }), el('b', { textContent: dateOf(day).getDate() }), marks(day));
      })),
      ...mealsOf(shownDay),
    ];
  }

  function monthBoard() {
    const offset = (dateOf(range.from).getDay() + 6) % 7;
    return [
      el('div', { className: 'month' },
        [...'LMXJVSD'].map((d) => el('small', { textContent: d })),
        Array.from({ length: offset }, () => el('span')),
        Array.from({ length: dateOf(range.to).getDate() }, (_, i) => {
          const day = addDays(range.from, i);
          const pictured = entriesOf(day).find((e) => e.image);
          return dayButton(day, 'month-day', pictured && cover(pictured.title, pictured.image), el('b', { textContent: i + 1 }), !pictured && marks(day));
        })),
      ...mealsOf(shownDay),
    ];
  }

  function agendaBoard() {
    const days = Array.from({ length: AGENDA_DAYS }, (_, i) => addDays(range.from, i)).filter((day) => entriesOf(day).length);
    return [
      ...days.map((day) => {
        const near = day === today() ? 'Hoy' : day === addDays(today(), 1) ? 'Mañana' : null;
        const name = longDay(day);
        return el('section', { className: near === 'Hoy' ? 'agenda-day now' : 'agenda-day' },
          el('h2', { className: 'day-name' }, near ?? name, near && el('span', { className: 'muted', textContent: ` ${name}` })),
          calendar.meals.filter((meal) => entriesOf(day, meal).length).map((meal) => el('div', { className: 'meal' },
            el('h3', { textContent: meal.name }), el('ul', {}, entriesOf(day, meal).map(dish)))));
      }),
      !days.length && el('div', { className: 'empty' },
        el('strong', { textContent: 'Nada puesto en estos días' }),
        !calendar.canManage && el('p', { className: 'muted', textContent: 'Aparecerá aquí cuando un administrador del calendario lo añada.' })),
      calendar.canManage && el('button', { className: 'quiet', onclick: chooseSlot }, icon('plus'), 'Añadir comida'),
    ].filter(Boolean);
  }
  // La agenda no enseña los huecos, así que se preguntan el día y la comida.
  function chooseSlot() {
    const day = field('Día', { type: 'date', value: shownDay });
    const meal = select('Comida', calendar.meals);
    openForm('Añadir comida', null, [day, meal], 'Elegir qué se come', () =>
      openPlan(calendar, day.input.value, calendar.meals.find((m) => m.id === Number(meal.input.value)), refresh));
  }

  function weekBoard() {
    const table = el('div', { className: 'week' });
    table.style.setProperty('--meals', calendar.meals.length);
    table.append(el('span', { className: 'corner' }), ...calendar.meals.map((m) => el('span', { className: 'meal-name', textContent: m.name })));
    for (let i = 0; i < 7; i++) {
      const day = addDays(range.from, i);
      // Abrir un día desde aquí no cambia la vista que se tiene elegida.
      const label = el('button', { type: 'button', className: day === today() ? 'week-day today' : 'week-day', onclick: show(day, 'dia') },
        el('small', { textContent: 'LMXJVSD'[i] }), el('b', { textContent: dateOf(day).getDate() }));
      label.setAttribute('aria-label', longDay(day));
      table.append(label, ...calendar.meals.map((meal) => {
        const list = entriesOf(day, meal);
        if (!list.length) return calendar.canManage ? addButton(day, meal) : el('span', { className: 'cell' });
        return el('button', { type: 'button', className: 'cell', onclick: show(day, 'dia') },
          list.map((e) => el('span', { className: 'cell-dish' },
            e.image && cover(e.title, e.image),
            el('span', {}, e.title, e.reactions.length > 0 && el('small', { textContent: [...new Set(e.reactions.map((r) => r.reaction))].join('') })))));
      }));
    }
    return [table];
  }

  function title() {
    const { from, to } = range;
    if (shownView === 'mes') return showDay(from, { month: 'long', ...(from.slice(0, 4) !== today().slice(0, 4) && { year: 'numeric' }) });
    const sameMonth = from.slice(0, 7) === to.slice(0, 7);
    return `${showDay(from, { day: 'numeric', ...(!sameMonth && { month: 'short' }) })} – ${showDay(to, { day: 'numeric', month: sameMonth ? 'long' : 'short' })}`;
  }
  const BOARDS = { dia: dayBoard, semana: weekBoard, agenda: agendaBoard, mes: monthBoard };

  function fill() {
    views.replaceChildren(...Object.entries(VIEWS).map(([view, label]) => {
      const button = el('button', {
        type: 'button',
        textContent: label,
        onclick: (event) => {
          localStorage.setItem(viewKey(), view);
          show(shownDay, view)(event);
        },
      });
      button.setAttribute('aria-pressed', view === shownView);
      return button;
    }));
    const step = (n) => (shownView === 'mes' ? addMonths(shownDay, n) : addDays(shownDay, n * (shownView === 'agenda' ? AGENDA_DAYS : 7)));
    const away = shownView === 'semana' ? today() < range.from || today() > range.to : shownDay !== today();
    nav.replaceChildren(...[
      iconButton('back', 'Anterior', show(step(-1))),
      el('strong', { textContent: title() }),
      away && el('button', { className: 'quiet', textContent: 'Hoy', onclick: show(today()) }),
      iconButton('next', 'Siguiente', show(step(1))),
    ].filter(Boolean));
    const scrolled = board.querySelector('.week')?.scrollLeft ?? 0;
    board.replaceChildren(...BOARDS[shownView]());
    const week = board.querySelector('.week');
    if (week) week.scrollLeft = scrolled;
  }
  fill();
  poll(refresh, 15_000);

  return [
    el('div', { className: 'top wraps' },
      el('h1', { textContent: calendar.name }),
      el('div', {},
        el('a', { className: 'button quiet', href: `#/calendario/${current}/compra` }, icon('cart'), 'Compra'),
        iconLink('settings', 'Ajustes del calendario', `#/calendario/${current}/ajustes`)),
    ),
    calendars.length > 1 && el('nav', { className: 'chips strip' }, calendars.map((c) => {
      const chip = el('a', { className: 'chip', href: `#/calendario/${c.id}`, textContent: c.name });
      if (c.id === current) chip.setAttribute('aria-current', 'true');
      return chip;
    })),
    views,
    nav,
    board,
  ];
}

// ---------- Lista de la compra ----------

const PERIODS = [['7 días', 7], ['14 días', 14], ['30 días', 30]];

async function shoppingScreen(id) {
  // El periodo elegido se recuerda mientras no haya pasado, para volver a la misma lista desde la tienda.
  const saved = `compra-${me.user.id}-${id}`;
  let range = JSON.parse(localStorage.getItem(saved) ?? 'null');
  if (!range || range.to < today()) range = { from: today(), to: addDays(today(), 6) };
  const load = ({ from, to }) => api(`/calendars/${id}/shopping?from=${from}&to=${to}`);
  let list = await load(range);

  const from = field('Desde', { type: 'date', value: range.from });
  const to = field('Hasta', { type: 'date', value: range.to });
  const periods = el('div', { className: 'chips' });
  const problem = problemLine();
  const box = el('div', { className: 'shopping' });

  // Lo que se toca se ve al momento. Hasta que el servidor lo sabe, no se pide la lista otra vez.
  let sending = 0;
  let asked = 0;
  async function refresh() {
    const screen = turn;
    const mine = ++asked;
    const period = range;
    const fresh = await load(period);
    if (screen !== turn) return;
    if (mine === asked && period === range && !sending) {
      const changed = JSON.stringify(fresh) !== JSON.stringify(list);
      list = fresh;
      if (changed) fill();
    }
    poll(refresh, 10_000);
  }
  async function change(request) {
    sending++;
    try {
      await request();
    } finally {
      sending--;
      if (!sending) await refresh();
    }
  }
  let latest = 0;
  const choose = (wanted) => attempt(async () => {
    problem.hidden = true;
    if (!wanted.from || !wanted.to) return;
    const mine = ++latest;
    try {
      const loaded = await load(wanted);
      if (mine !== latest) return;
      list = loaded;
      range = wanted;
      [from.input.value, to.input.value] = [range.from, range.to];
      localStorage.setItem(saved, JSON.stringify(range));
      fill();
    } catch (err) {
      if (err.status !== 400) throw err;
      if (mine === latest) problem.show(err.message);
    }
  })();
  for (const { input } of [from, to]) input.addEventListener('change', () => choose({ from: from.input.value, to: to.input.value }));

  function row(item, { text, detail, amount, send: sendIt, remove }) {
    const check = el('input', { type: 'checkbox', checked: item.bought });
    check.addEventListener('change', attempt(async () => {
      item.bought = check.checked;
      fill();
      await change(() => sendIt(item.bought));
    }));
    return el('li', {},
      el('label', {}, check, el('span', {}, text, detail && el('small', { className: 'muted', textContent: detail })), amount && el('b', { textContent: amount })),
      remove && iconButton('close', `Quitar ${text}`, attempt(remove)));
  }
  const rows = () => [
    ...list.items.map((item) => [item, row(item, {
      text: item.name,
      amount: item.amount,
      detail: item.dishes.join(', '),
      send: (bought) => send('PUT', `/calendars/${id}/shopping`, { lines: item.lines, bought }),
    })]),
    ...list.extras.map((item) => [item, row(item, {
      text: item.text,
      send: (bought) => send('PUT', `/calendars/${id}/extras/${item.id}`, { bought }),
      remove: () => {
        list.extras = list.extras.filter((e) => e !== item);
        fill();
        return change(() => send('DELETE', `/calendars/${id}/extras/${item.id}`));
      },
    })]),
  ];
  function fill() {
    periods.replaceChildren(...PERIODS.map(([label, days]) => {
      const chip = el('button', { type: 'button', className: 'chip', textContent: label, onclick: () => choose({ from: today(), to: addDays(today(), days - 1) }) });
      chip.setAttribute('aria-pressed', range.from === today() && range.to === addDays(today(), days - 1));
      return chip;
    }));
    const all = rows();
    const pending = all.filter(([item]) => !item.bought).map(([, node]) => node);
    const bought = all.filter(([item]) => item.bought).map(([, node]) => node);
    box.replaceChildren(...[
      !list.dishCount && el('div', { className: 'empty' },
        el('strong', { textContent: 'No hay recetas en esos días' }),
        el('p', { className: 'muted', textContent: 'Añádelas en el calendario y aquí saldrán sus ingredientes.' })),
      pending.length > 0 && el('ul', { className: 'ingredients' }, pending),
      !pending.length && bought.length > 0 && el('p', { className: 'muted', textContent: 'Ya está todo comprado.' }),
      bought.length > 0 && el('h2', { textContent: 'Comprado' }),
      bought.length > 0 && el('ul', { className: 'ingredients' }, bought),
      list.without.length > 0 && el('p', { className: 'muted', textContent: `Sin ingredientes en el calendario: ${list.without.join(', ')}. Añade a mano lo que haga falta.` }),
    ].filter(Boolean));
  }
  fill();
  poll(refresh, 10_000); // Para ver lo que marcan los demás.

  const extra = el('input', { type: 'text', maxLength: 200, placeholder: 'Añadir otra cosa', enterKeyHint: 'done' });
  extra.setAttribute('aria-label', 'Añadir otra cosa a la lista');
  const adding = el('form', {
    className: 'add-extra',
    onsubmit: attempt(async (event) => {
      event.preventDefault();
      const text = extra.value.trim();
      if (!text) return;
      extra.value = '';
      try {
        await change(() => send('POST', `/calendars/${id}/extras`, { text }));
      } catch (err) {
        extra.value ||= text;
        throw err;
      }
    }),
  }, extra, iconButton('plus', 'Añadir a la lista'));
  adding.lastChild.type = 'submit';

  const share = attempt(async () => {
    const lines = [...list.items.filter((i) => !i.bought).map((i) => (i.amount ? `${i.name}: ${i.amount}` : i.name)), ...list.extras.filter((e) => !e.bought).map((e) => e.text)];
    if (!lines.length) return say('No queda nada por comprar.');
    const text = `Lista de la compra\n${lines.map((l) => `- ${l}`).join('\n')}`;
    if (navigator.share) return navigator.share({ text }).catch(() => {}); // Cerrar el menú de compartir no es un fallo.
    await copyText(text, document.body);
    say('Lista copiada.');
  });

  return [
    el('div', { className: 'top' }, iconLink('back', 'Volver al calendario', `#/calendario/${id}`), iconButton('share', 'Enviar la lista', share)),
    el('div', { className: 'narrow' },
      el('h1', { textContent: 'Lista de la compra' }),
      el('p', { className: 'muted', textContent: list.name }),
      periods,
      el('div', { className: 'times' }, from.row, to.row),
      problem,
      adding,
      box),
  ];
}

function openNewCalendar() {
  const name = field('Nombre', { maxLength: 60, placeholder: 'Por ejemplo, Casa' });
  openForm('Nuevo calendario', 'Empieza con comida y cena. Después puedes cambiarlas y añadir gente en Ajustes.', [name], 'Crear calendario', async () => {
    const { id } = await send('POST', '/calendars', { name: name.input.value });
    go(`#/calendario/${id}`);
  });
}

// Un solo campo: busca entre las recetas o, si no es ninguna, se añade lo escrito.
async function openPlan(calendar, day, meal, done) {
  const recipes = withoutCopies(await api('/recipes'));
  const input = el('input', { type: 'search', maxLength: 200, placeholder: 'Busca una receta o escribe otra cosa' });
  input.setAttribute('aria-label', 'Receta o texto');
  const list = el('ul', { className: 'pick' });
  const problem = problemLine();
  const add = (what) => async () => {
    try {
      await send('POST', `/calendars/${calendar.id}/entries`, { day, mealId: meal.id, ...what });
      sheet.close();
      await done();
    } catch (err) {
      if (err.status === 401) return showLogin();
      problem.show(err.message);
    }
  };
  function fill() {
    const text = input.value.trim();
    const words = plain(text).split(/\s+/);
    const found = recipes.filter((r) => words.every((w) => plain(r.title).includes(w))).slice(0, 50);
    list.replaceChildren(...[
      text && el('li', {}, el('button', { type: 'button', onclick: add({ title: text }) }, icon('plus'), el('span', { textContent: `Añadir «${text}»` }))),
      ...found.map((r) => el('li', {}, el('button', { type: 'button', onclick: add({ recipeId: r.id }) }, cover(r.title, r.image), el('span', { textContent: r.title })))),
    ].filter(Boolean));
  }
  input.addEventListener('input', fill);
  fill();
  const sheet = openSheet(`${meal.name}, ${showDay(day, { weekday: 'long', day: 'numeric' })}`,
    calendar.memberCount > 1 && el('p', { className: 'muted', textContent: 'La gente del calendario podrá ver la receta que añadas.' }),
    input, problem, list);
}

const options = (list) => list.map((o) => el('option', { value: o.id, textContent: o.name }));
function select(label, list) {
  const input = el('select', {}, options(list));
  return { input, row: el('label', {}, label, input) };
}

async function openPlanRecipe(recipe) {
  const all = await api('/calendars');
  if (!all.length) return openNewCalendar();
  const calendars = all.filter((c) => c.canManage);
  if (!calendars.length) return say('Solo los administradores del calendario pueden añadir recetas.');
  const where = select('Calendario', calendars);
  if (calendars.some((c) => c.id === lastCalendar())) where.input.value = lastCalendar();
  const chosen = () => calendars.find((c) => c.id === Number(where.input.value));
  const day = field('Día', { type: 'date', value: today() });
  const meal = select('Comida', chosen().meals);
  where.input.addEventListener('change', () => meal.input.replaceChildren(...options(chosen().meals)));
  const shared = calendars.some((c) => c.memberCount > 1);
  openForm('Añadir al calendario', shared && 'Si el calendario es compartido, su gente podrá ver esta receta.',
    [calendars.length > 1 && where, day, meal].filter(Boolean), 'Añadir', async () => {
      const { id, name } = chosen();
      await send('POST', `/calendars/${id}/entries`, { day: day.input.value, mealId: Number(meal.input.value), recipeId: recipe.id });
      say(`Añadida a «${name}», ${showDay(day.input.value, { weekday: 'long', day: 'numeric', month: 'long' })}.`);
    });
}

async function calendarSettingsScreen(id) {
  const calendar = await api(`/calendars/${id}`);
  const back = `#/calendario/${id}`;
  const manages = calendar.canManage;
  const name = field('Nombre', { maxLength: 60, value: calendar.name });
  const rows = el('ol', { className: 'meals' });
  const addRow = (meal = { name: '' }) => {
    const input = el('input', { required: true, maxLength: 30, value: meal.name, placeholder: 'Por ejemplo, Merienda' });
    input.setAttribute('aria-label', 'Nombre de la comida');
    const row = el('li', {}, input,
      iconButton('up', 'Subir', () => row.previousElementSibling?.before(row)),
      iconButton('down', 'Bajar', () => row.nextElementSibling?.after(row)),
      iconButton('close', 'Quitar', () => {
        if (rows.children.length > 1) row.remove();
        else say('Tiene que quedar al menos una comida.');
      }),
    );
    row.meal = meal;
    rows.append(row);
    return input;
  };
  calendar.meals.forEach(addRow);

  const save = attempt(async () => {
    const meals = [...rows.children].map((row) => ({ ...(row.meal.id && { id: row.meal.id }), name: row.querySelector('input').value }));
    const removed = calendar.meals.filter((m) => !meals.some((kept) => kept.id === m.id)).map((m) => m.name);
    if (removed.length && !(await ask(`¿Quitar ${removed.join(' y ')}?`, 'Se borrará también lo que haya planificado ahí, en todas las semanas.', 'Quitar'))) return;
    await send('PUT', `/calendars/${id}`, { name: name.input.value, meals });
    location.hash = back;
    say('Cambios guardados.');
  });

  return [
    el('div', { className: 'top' }, iconLink('back', `Volver a ${calendar.name}`, back)),
    el('div', { className: 'narrow' },
      el('h1', { textContent: manages ? 'Ajustes' : calendar.name }),
      manages && el('form', { onsubmit: save },
        name.row,
        el('fieldset', {}, el('legend', { textContent: 'Comidas del día' }), rows,
          el('button', {
            type: 'button',
            className: 'quiet',
            onclick: () => (rows.children.length < 10 ? addRow().focus() : say('Puede haber 10 comidas como mucho.')),
          }, icon('plus'), 'Añadir comida')),
        el('button', { textContent: 'Guardar cambios' }),
      ),
      el('h2', { textContent: 'Personas' }),
      el('p', { className: 'muted', textContent: 'Los administradores deciden qué se come y quién entra. El resto ve las recetas puestas y puede reaccionar.' }),
      peopleSection(`/calendars/${id}`, calendar, 'el calendario', '#/calendario'),
      el('p', {}, el('button', { className: 'quiet', onclick: openNewCalendar }, icon('plus'), 'Crear otro calendario')),
    ),
  ];
}

// ---------- Modo cocina ----------

function openCooking(recipe) {
  const cookParts = stepParts(recipe.steps);
  const steps = cookParts.flatMap((part) => part.steps);
  const partOf = (index) => cookParts.findLast((part) => part.steps.length && part.first <= index + 1);
  const canSpeak = 'speechSynthesis' in window;
  let current = 0;
  let voice = canSpeak && localStorage.getItem('voz') !== 'no';
  let utterance = null; // Con la referencia guardada, Chrome no corta la lectura a medias.
  let wakeLock = null;

  const progress = el('div', { className: 'progress' }, steps.map(() => el('i')));
  progress.setAttribute('aria-hidden', 'true');
  const slides = steps.map((step, i) => el('section', { className: 'slide' },
    el('span', { textContent: [partOf(i).name, `Paso ${i + 1} de ${steps.length}`].filter(Boolean).join(' · ') }),
    el('p', { className: step.length > 220 ? 'long' : '', textContent: step })));
  const track = el('div', { className: 'track' }, slides);
  const stage = el('div', { className: 'stage' }, track);
  stage.setAttribute('aria-live', 'polite');
  const showPage = pager(stage, track, steps.length, (index) => go(index));
  const prev = el('button', { className: 'back', textContent: 'Anterior', onclick: () => go(current - 1) });
  const next = el('button', { className: 'primary', onclick: () => (current === steps.length - 1 ? dialog.close() : go(current + 1)) });
  const sound = canSpeak && iconButton('sound', 'Leer en voz alta', () => {
    voice = !voice;
    localStorage.setItem('voz', voice ? 'si' : 'no');
    sound.setAttribute('aria-pressed', voice);
    speak();
  });
  if (sound) sound.setAttribute('aria-pressed', voice);

  const dialog = el('dialog', { className: 'cook' },
    el('div', { className: 'top' }, iconButton('close', 'Salir del modo cocina', () => dialog.close()), sound),
    progress,
    stage,
    el('div', { className: 'controls' }, prev, next),
  );
  dialog.setAttribute('aria-label', `Cocinar ${recipe.title}`);

  function speak() {
    if (!canSpeak) return;
    speechSynthesis.cancel();
    if (!voice) return;
    // El nombre de la parte se dice solo al empezarla.
    const { name, first } = partOf(current);
    const startsPart = name && first === current + 1;
    utterance = new SpeechSynthesisUtterance(startsPart ? `${name}. ${steps[current]}` : steps[current]);
    utterance.lang = recipe.language || 'es';
    speechSynthesis.speak(utterance);
  }

  function go(index) {
    if (index < 0 || index >= steps.length) return;
    current = index;
    [...progress.children].forEach((bit, i) => bit.classList.toggle('done', i <= current));
    slides.forEach((slide, i) => { slide.inert = i !== current; });
    slides[current].scrollTop = 0;
    showPage(current);
    prev.disabled = current === 0;
    next.textContent = current === steps.length - 1 ? 'Terminar' : 'Siguiente';
    speak();
  }

  dialog.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight') go(current + 1);
    if (e.key === 'ArrowLeft') go(current - 1);
  });

  // Mantiene la pantalla encendida; el sistema suelta el permiso al cambiar de app, así que se pide al volver.
  async function keepAwake() {
    if (document.visibilityState !== 'visible') return;
    try {
      const lock = await navigator.wakeLock?.request('screen');
      if (dialog.open) wakeLock = lock;
      else lock?.release();
    } catch {
      // Sin este permiso todo funciona igual; solo se apagará la pantalla.
    }
  }
  document.addEventListener('visibilitychange', keepAwake);
  dialog.addEventListener('close', () => {
    document.removeEventListener('visibilitychange', keepAwake);
    if (canSpeak) speechSynthesis.cancel();
    wakeLock?.release();
  });

  present(dialog);
  next.focus();
  go(0);
  keepAwake();
}

// ---------- Arranque ----------

feelPresses();

const closeDialogs = () => document.querySelectorAll('dialog[open]').forEach((d) => d.close());

function showBar(page) {
  const tab = (name, label, href, active) => {
    const link = el('a', { href }, icon(name), label);
    if (active) link.setAttribute('aria-current', 'page');
    return link;
  };
  const account = tab('user', 'Cuenta', '#/cuenta', ['cuenta', 'usuarios', 'todas', 'app'].includes(page));
  if (me.updateAvailable || me.requests || me.pendingTranslations) {
    account.classList.add('news-dot');
    account.setAttribute('aria-label', `Cuenta: ${me.requests ? 'hay peticiones' : me.pendingTranslations ? 'hay recetas sin traducir' : 'hay una versión nueva'}`);
  }
  const add = iconButton('plus', 'Añadir receta', openAdd);
  add.className = 'primary';
  bar.replaceChildren(
    tab('home', 'Recetas', '#/', !page || ['utensilios', 'descubrir'].includes(page)),
    tab('calendar', 'Calendario', '#/calendario', page === 'calendario'),
    add,
    tab('books', 'Recetarios', '#/recetarios', page.startsWith('recetario')),
    account,
  );
  bar.hidden = page === 'receta' || page === 'compartida';
}

// Las pantallas a las que se llega desde la barra o las pestañas; en las demás se entra y se vuelve.
const isRoot = (page, id, sub) => !['receta', 'compartida', 'nueva', 'recetario'].includes(page) && !(['descubrir', 'todas', 'utensilios'].includes(page) && id) && !sub;
let shown = { hash: '', at: 0, root: true };
const scrolls = new Map(); // Por dónde se iba en cada pantalla del historial.
history.scrollRestoration = 'manual';

let turn = 0;
async function render() {
  const mine = ++turn;
  shownHash = location.hash;
  closeDialogs();
  const [, page = '', id, sub] = location.hash.split('/');
  let nodes;
  try {
    try {
      me = await api('/me');
    } catch (err) {
      if (err.status !== 401 || !isSharedLink()) throw err;
      me = null;
    }
    currentBook = me?.cookbooks[0].id;
    // Quien ya ha entrado no necesita la invitación.
    if (page === 'invitacion') {
      history.replaceState(history.state, '', '/');
      say('Ya tienes una cuenta. Para usar la invitación, cierra antes la sesión.');
      return render();
    }
    if (page !== 'receta') fromCalendar = page === 'calendario';
    if (page === 'receta' && sub === 'editar') nodes = await editScreen(id);
    else if (page === 'receta' && sub === 'original') nodes = await originalScreen(id, `#/receta/${id}`, '/recipes');
    else if (page === 'compartida') nodes = await sharedScreen(id);
    else if (page === 'nueva') nodes = await editScreen(null, id);
    else if (page === 'receta') nodes = await recipeScreen(id);
    else if (page === 'cuenta') nodes = accountScreen();
    else if (page === 'app') nodes = await appScreen();
    else if (page === 'usuarios') nodes = await usersScreen();
    else if (page === 'descubrir') nodes = id ? await discoveredScreen(id) : await discoverScreen();
    else if (page === 'todas') nodes = id ? await (sub === 'original' ? originalScreen(id, `#/todas/${id}`, '/admin/recipes') : everyRecipeScreen(id, sub === 'guardada')) : await everyScreen();
    else if (page === 'utensilios') nodes = await utensilsScreen(id && decodeURIComponent(id));
    else if (page === 'calendario' && sub === 'ajustes') nodes = await calendarSettingsScreen(id);
    else if (page === 'calendario' && sub === 'compra') nodes = await shoppingScreen(id);
    else if (page === 'calendario') nodes = await calendarScreen(id);
    else if (page === 'recetarios') nodes = cookbooksScreen();
    else if (page === 'recetario' && sub === 'personas') nodes = await peopleScreen(id);
    else nodes = await cookbookScreen(page === 'recetario' ? id : null);
  } catch (err) {
    if (mine !== turn) return false;
    if (err.status === 401) {
      showLogin();
      return false;
    }
    nodes = [
      el('div', { className: 'empty' },
        el('strong', { textContent: err.message }),
        el('p', {}, el('button', { textContent: 'Reintentar', onclick: render })),
        el('a', { href: '#/', textContent: 'Ir a mis recetas' }),
      ),
    ];
  }
  // Si mientras tanto se ha ido a otra pantalla, esta ya no interesa.
  if (mine !== turn) return false;
  const root = isRoot(page, id, sub);
  const same = shown.hash === (location.hash || '#/') && shown.at === position;
  const direction = same || !shown.hash ? null : root && shown.root ? 0 : position < shown.at ? -1 : 1;
  // Al volver, o al repintar la misma pantalla, se sigue por donde se iba.
  scrolls.set(shown.at, scrollY);
  const top = same || direction === -1 || (direction === 0 && position < shown.at) ? scrolls.get(position) ?? 0 : 0;
  shown = { hash: location.hash || '#/', at: position, root };
  changeScreen(view, () => {
    view.replaceChildren(...nodes.filter(Boolean));
    if (me) showBar(['todas', 'descubrir'].includes(page) && id ? 'receta' : page);
    else bar.hidden = true;
    scrollTo(0, top);
    slideTabs(view);
  }, direction);
  return true;
}

// ---------- Botón Atrás ----------
// Debajo de la primera pantalla se deja una entrada de más en el historial (la 0), para que Atrás no cierre la app sin avisar.
// Cada entrada lleva su posición: así se distingue volver atrás de abrir una pantalla nueva.

// Los enlaces de recetas son /r/…, para que otras apps puedan enseñar su nombre y su foto.
const sharedPath = /^\/r\/([0-9a-f]+)$/.exec(location.pathname);
if (sharedPath) history.replaceState(history.state, '', `/#/compartida/${sharedPath[1]}`);

let position = history.state?.i ?? 0;
let shownHash = location.hash;
let restoring = false;
const isHome = (hash) => hash === '' || hash === '#/';
history.replaceState({ i: position }, '');

// Se añade al tocar algo: Chrome se salta las entradas creadas sin que nadie haya tocado la página.
addEventListener('click', () => {
  if (history.state?.i !== 0) return;
  position = 1;
  history.pushState({ i: 1 }, '');
}, true);

addEventListener('popstate', () => {
  const at = history.state?.i;
  if (at === undefined) return history.replaceState({ i: ++position }, ''); // Pantalla nueva.
  if (restoring) {
    restoring = false;
    return;
  }
  const back = at < position;
  const dialog = back && [...document.querySelectorAll('dialog[open]')].at(-1);
  if (dialog) {
    // Con un panel abierto, Atrás solo cierra el panel.
    dialog.close();
    restoring = true;
    history.go(position - at);
    return;
  }
  position = at;
  if (!back || at !== 0 || location.hash !== shownHash) return;
  if (isHome(shownHash)) return say('Pulsa Atrás otra vez para salir.');
  // Se abrió directamente en otra pantalla: antes de salir se pasa por las recetas.
  history.replaceState(history.state, '', '/');
  render();
});
addEventListener('hashchange', () => {
  if (restoring || location.hash === shownHash) return;
  render();
});

if (new URLSearchParams(location.search).get('error') === 'compartir') {
  history.replaceState(history.state, '', '/');
  say('No se ha podido recibir lo compartido. Compártelo otra vez.');
}
navigator.serviceWorker?.register('/sw.js').catch((err) => console.error(err));
if (await render()) await processShared();
