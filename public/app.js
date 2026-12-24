const view = document.querySelector('#view');
const status = document.querySelector('#status');
const account = document.querySelector('#account');
const SHARED = 'compartido';

// ---------- Utilidades ----------

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.flat().filter((c) => c != null && c !== false));
  return node;
}

function say(message, isError = false) {
  status.textContent = message ?? '';
  status.hidden = !message;
  status.classList.toggle('error', isError);
}

async function api(path, options = {}) {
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
    if (err.status === 401 && !account.hidden) showLogin();
    else say(err.message, true);
  }
};

const picture = (src, className) => {
  const img = el('img', { src, alt: '', className, loading: 'lazy' });
  img.addEventListener('error', () => img.remove());
  return img;
};

function minutes(n) {
  if (!n) return null;
  const h = Math.floor(n / 60);
  const m = Math.round(n % 60);
  return [h && `${h} h`, m && `${m} min`].filter(Boolean).join(' ');
}

// ---------- Importar ----------

let importing = false;

async function importRecipe(payload) {
  if (importing) return false;
  importing = true;
  say('Leyendo la receta…');
  try {
    const { recipe, existing } = await send('POST', '/import', payload);
    say(existing ? `Esta receta ya estaba en «${recipe.cookbookName}».` : `Receta guardada en «${recipe.cookbookName}».`);
    location.hash = `#/receta/${recipe.id}`;
    return true;
  } finally {
    importing = false;
  }
}

// Las fotos del móvil son enormes: reducirlas ahorra datos y coste.
async function shrink(blob) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(blob);
  } catch {
    throw new Error('No se puede abrir esa imagen. Prueba con una captura de pantalla.');
  }
  const scale = Math.min(1, 1568 / Math.max(bitmap.width, bitmap.height));
  const canvas = el('canvas', { width: Math.round(bitmap.width * scale), height: Math.round(bitmap.height * scale) });
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return { mediaType: 'image/jpeg', data: canvas.toDataURL('image/jpeg', 0.85).split(',')[1] };
}

const readShared = async () =>
  (await caches.has(SHARED)) ? (await caches.open(SHARED)).match('/compartido/datos') : undefined;

async function processShared() {
  if (!('caches' in window) || importing) return;
  const saved = await readShared();
  if (!saved) return;
  try {
    const { images: count, ...payload } = await saved.json();
    const cache = await caches.open(SHARED);
    const images = [];
    for (let i = 0; i < count; i++) images.push(await shrink(await (await cache.match(`/compartido/${i}`)).blob()));
    if (await importRecipe({ ...payload, images })) await caches.delete(SHARED);
  } catch (err) {
    if (err.status === 401) return showLogin();
    say(err.message, true);
    status.append(
      el('div', { className: 'row' },
        el('button', { textContent: 'Reintentar', onclick: processShared }),
        el('button', {
          textContent: 'Descartar',
          className: 'plain',
          onclick: async () => {
            await caches.delete(SHARED);
            say();
          },
        }),
      ),
    );
  }
}

// ---------- Pantallas ----------

function field(label, props) {
  const input = el('input', { required: true, ...props });
  return { input, row: el('label', {}, label, input) };
}

function showLogin(creating = false) {
  say();
  account.hidden = true;
  const username = field('Nombre de usuario', { autocomplete: 'username', autocapitalize: 'none', maxLength: 30 });
  const password = field(creating ? 'Contraseña (mínimo 8 caracteres)' : 'Contraseña', {
    type: 'password',
    autocomplete: creating ? 'new-password' : 'current-password',
    minLength: creating ? 8 : 0,
  });
  const code = field('Código de invitación', { autocomplete: 'off' });
  const form = el('form', {},
    el('h1', { textContent: creating ? 'Crear cuenta' : 'Entrar' }),
    username.row,
    password.row,
    creating && code.row,
    el('button', { textContent: creating ? 'Crear cuenta' : 'Entrar' }),
    el('button', {
      type: 'button',
      className: 'plain',
      textContent: creating ? 'Ya tengo cuenta' : 'Crear una cuenta',
      onclick: () => showLogin(!creating),
    }),
  );
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const body = { username: username.input.value, password: password.input.value };
    try {
      await send('POST', creating ? '/signup' : '/login', creating ? { ...body, code: code.input.value } : body);
      say();
      if (await render()) await processShared();
    } catch (err) {
      say(err.message, true);
    }
  });
  view.replaceChildren(form);
  username.input.focus();
}

function showAccount({ user }) {
  view.replaceChildren(
    el('h1', { textContent: user.username }),
    el('p', { textContent: 'Para que te añadan a un recetario, di este nombre de usuario.' }),
    el('button', {
      className: 'plain',
      textContent: 'Cerrar sesión',
      onclick: attempt(async () => {
        await send('POST', '/logout');
        await caches.delete(SHARED);
        history.replaceState(null, '', '/');
        showLogin();
      }),
    }),
  );
}

function showNewCookbook() {
  const name = field('Nombre', { maxLength: 60, placeholder: 'Por ejemplo, Familia' });
  view.replaceChildren(
    el('form', {
      onsubmit: attempt(async () => {
        const book = await send('POST', '/cookbooks', { name: name.input.value });
        location.hash = `#/recetario/${book.id}/personas`;
      }),
    },
    el('h1', { textContent: 'Nuevo recetario' }),
    el('p', { className: 'muted', textContent: 'Después podrás añadir a otras cuentas. Todas verán sus recetas y podrán añadir más.' }),
    name.row,
    el('button', { textContent: 'Crear recetario' })),
  );
  name.input.focus();
}

async function showPeople(id, { user }) {
  const book = await api(`/cookbooks/${id}`);
  const isOwner = book.ownerId === user.id;
  const reload = () => render();
  const username = field('Nombre de usuario', { autocapitalize: 'none', autocomplete: 'off' });

  view.replaceChildren(
    ...[
      el('p', {}, el('a', { href: `#/recetario/${id}`, textContent: `Volver a ${book.name}` })),
      el('h1', { textContent: `Personas en ${book.name}` }),
      isOwner && !book.personal && el('form', {
        onsubmit: attempt(async () => {
          await send('POST', `/cookbooks/${id}/members`, { username: username.input.value });
          await reload();
          say('Cuenta añadida.');
        }),
      }, username.row, el('button', { textContent: 'Añadir' })),
      el('ul', { className: 'people' },
        book.members.map((m) => el('li', {},
          m.username + (m.id === book.ownerId ? ' (creó el recetario)' : ''),
          isOwner && m.id !== user.id && el('button', {
            className: 'plain',
            textContent: 'Quitar',
            onclick: attempt(async () => {
              if (!confirm(`¿Quitar a ${m.username} de «${book.name}»?`)) return;
              await send('DELETE', `/cookbooks/${id}/members/${m.id}`);
              await reload();
            }),
          }),
        )),
      ),
      !book.personal && el('button', {
        className: 'plain danger',
        textContent: isOwner ? 'Borrar recetario' : 'Salir del recetario',
        onclick: attempt(async () => {
          const question = isOwner
            ? `¿Borrar «${book.name}» y todas sus recetas para todo el mundo?`
            : `¿Salir de «${book.name}»? Tus recetas seguirán en él.`;
          if (!confirm(question)) return;
          await send('DELETE', isOwner ? `/cookbooks/${id}` : `/cookbooks/${id}/members/${user.id}`);
          location.hash = '#/';
        }),
      }),
    ].filter(Boolean),
  );
}

async function showCookbook(id, { cookbooks }) {
  const book = id ? cookbooks.find((b) => b.id === Number(id)) : cookbooks[0];
  if (!book) throw new Error('No encuentro ese recetario.');
  const recipes = await api(`/cookbooks/${book.id}/recipes`);
  const books = el('nav', { className: 'books' },
    cookbooks.map((b) => {
      const link = el('a', { href: `#/recetario/${b.id}`, textContent: b.name });
      if (b === book) link.setAttribute('aria-current', 'page');
      return link;
    }),
    el('a', { href: '#/nuevo', textContent: 'Nuevo recetario' }),
  );
  books.setAttribute('aria-label', 'Recetarios');
  const list = el('ul', { className: 'recipes' });
  const search = el('input', { type: 'search', placeholder: 'Buscar por nombre o ingrediente' });
  search.setAttribute('aria-label', 'Buscar recetas');

  const fill = (items) => {
    if (!items.length) {
      const text = search.value
        ? 'Ninguna receta coincide con la búsqueda.'
        : book.personal
          ? 'Aún no hay recetas. En cualquier app, pulsa Compartir y elige Recetario.'
          : 'Aún no hay recetas. Añade una aquí o cópiala desde otro recetario.';
      return list.replaceChildren(el('li', { className: 'muted', textContent: text }));
    }
    list.replaceChildren(
      ...items.map((r) =>
        el('li', {},
          el('a', { href: `#/receta/${r.id}` },
            r.image && picture(r.image),
            el('span', {},
              el('strong', { textContent: r.title }),
              el('span', {
                className: 'muted',
                textContent: [minutes(r.totalMinutes), r.ingredients.length === 1 ? '1 ingrediente' : `${r.ingredients.length} ingredientes`].filter(Boolean).join(', '),
              }),
            ),
          ),
        ),
      ),
    );
  };

  let timer;
  let latest = 0;
  search.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const turn = ++latest;
      try {
        const found = await api(`/cookbooks/${book.id}/recipes?q=${encodeURIComponent(search.value)}`);
        if (turn === latest) fill(found);
      } catch (err) {
        say(err.message, true);
      }
    }, 200);
  });

  const text = el('textarea', { rows: 3, required: true, placeholder: 'Enlace o texto de la receta' });
  text.setAttribute('aria-label', 'Enlace o texto de la receta');
  const add = el('button', { textContent: 'Leer receta' });
  const form = el('form', { hidden: true }, text, add);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    add.disabled = true;
    try {
      await importRecipe({ text: text.value, cookbookId: book.id });
    } catch (err) {
      say(err.message, true);
    } finally {
      add.disabled = false;
    }
  });

  const photo = el('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true });
  photo.addEventListener('change', async () => {
    try {
      await importRecipe({ images: await Promise.all([...photo.files].slice(0, 5).map(shrink)), cookbookId: book.id });
    } catch (err) {
      say(err.message, true);
    } finally {
      photo.value = '';
    }
  });

  const paste = el('button', {
    className: 'plain',
    textContent: 'Pegar enlace o texto',
    onclick: () => {
      form.hidden = !form.hidden;
      if (!form.hidden) text.focus();
    },
  });
  const pick = el('button', { className: 'plain', textContent: 'Añadir fotos', onclick: () => photo.click() });
  fill(recipes);
  const people = book.personal
    ? 'Privado: solo lo ves tú.'
    : el('a', { href: `#/recetario/${book.id}/personas`, textContent: `Compartido con ${book.memberCount - 1} ${book.memberCount === 2 ? 'persona' : 'personas'}` });
  view.replaceChildren(books, el('p', { className: 'muted' }, people), search, form, el('p', { className: 'row' }, paste, pick, photo), list);
  books.querySelector('[aria-current]').scrollIntoView({ block: 'nearest', inline: 'center' });
}

async function showRecipe(id, { user, cookbooks }) {
  const r = await api(`/recipes/${id}`);
  const facts = [
    r.servings,
    minutes(r.prepMinutes) && `Preparación: ${minutes(r.prepMinutes)}`,
    minutes(r.cookMinutes) && `Cocción: ${minutes(r.cookMinutes)}`,
    minutes(r.totalMinutes) && `Total: ${minutes(r.totalMinutes)}`,
  ].filter(Boolean);
  const steps = r.steps.map((s) => el('li', { textContent: s }));
  const remove = r.canDelete && el('button', {
    className: 'plain danger',
    textContent: 'Borrar receta',
    onclick: attempt(async () => {
      if (!confirm(`¿Borrar «${r.title}» de «${r.cookbookName}»?`)) return;
      await send('DELETE', `/recipes/${id}`);
      say('Receta borrada.');
      location.hash = `#/recetario/${r.cookbookId}`;
    }),
  });

  const others = cookbooks.filter((b) => b.id !== r.cookbookId);
  const target = el('select', {}, others.map((b) => el('option', { value: b.id, textContent: b.name })));
  target.setAttribute('aria-label', 'Recetario de destino');
  const copy = others.length
    ? el('form', {
        onsubmit: attempt(async () => {
          const saved = await send('POST', `/recipes/${id}/copy`, { cookbookId: Number(target.value) });
          say(`Copiada en «${saved.cookbookName}».`);
        }),
      }, el('div', { className: 'row' }, target, el('button', { textContent: 'Copiar' })))
    : el('p', {}, el('a', { href: '#/nuevo', textContent: 'Crea un recetario' }), ' para compartirla con otras cuentas.');

  view.replaceChildren(
    ...[
      el('p', {}, el('a', { href: `#/recetario/${r.cookbookId}`, textContent: `Volver a ${r.cookbookName}` })),
      r.image && picture(r.image, 'hero'),
      el('h1', { textContent: r.title }),
      facts.length > 0 && el('p', { className: 'muted', textContent: facts.join(' · ') }),
      r.addedBy && r.addedById !== user.id && el('p', { className: 'muted', textContent: `Añadida por ${r.addedBy}` }),
      r.sourceUrl && el('p', {}, el('a', { href: r.sourceUrl, target: '_blank', rel: 'noreferrer', textContent: 'Ver receta original' })),
      el('h2', { textContent: 'Ingredientes' }),
      el('ul', { className: 'ingredients' },
        r.ingredients.map((i) => el('li', {}, el('label', {}, el('input', { type: 'checkbox' }), el('span', { textContent: i })))),
      ),
      el('h2', { textContent: 'Pasos' }),
      steps.length ? el('ol', { className: 'steps' }, steps) : el('p', { className: 'muted', textContent: 'La receta no traía los pasos.' }),
      r.notes && el('h2', { textContent: 'Notas' }),
      r.notes && el('p', { textContent: r.notes }),
      el('h2', { textContent: 'Copiar a otro recetario' }),
      copy,
      remove,
      steps.length > 0 && 'speechSynthesis' in window && player(r, steps),
    ].filter(Boolean),
  );
}

// ---------- Lectura en voz alta ----------

let stopReading = () => {};

function player(recipe, steps) {
  let current = 0;
  let playing = false;
  let utterance = null; // Con la referencia guardada, Chrome no pierde el evento "end".
  let wakeLock = null;

  const play = el('button', { textContent: 'Leer pasos', onclick: () => (playing ? stop() : start(current)) });
  const prev = el('button', { className: 'plain', textContent: 'Anterior', onclick: () => start(Math.max(0, current - 1)) });
  const next = el('button', { className: 'plain', textContent: 'Siguiente', onclick: () => start(Math.min(steps.length - 1, current + 1)) });

  function mark() {
    steps.forEach((s, i) => s.classList.toggle('now', i === current));
    prev.disabled = current === 0;
    next.disabled = current === steps.length - 1;
    play.textContent = playing ? 'Parar' : 'Leer pasos';
  }

  function start(index) {
    current = index;
    playing = true;
    keepAwake();
    mark();
    steps[current].scrollIntoView({ behavior: 'smooth', block: 'center' });
    speechSynthesis.cancel();
    const mine = (utterance = new SpeechSynthesisUtterance(recipe.steps[current]));
    mine.lang = recipe.language || 'es';
    // Lee un paso y espera: en la cocina marcas tú el ritmo con "Siguiente".
    mine.onend = mine.onerror = () => {
      if (utterance !== mine) return;
      playing = false;
      mark();
    };
    speechSynthesis.speak(mine);
  }

  function stop() {
    utterance = null;
    playing = false;
    speechSynthesis.cancel();
    mark();
  }

  async function keepAwake() {
    if (wakeLock && !wakeLock.released) return;
    try {
      const lock = await navigator.wakeLock?.request('screen');
      if (bar.isConnected) wakeLock = lock;
      else lock?.release();
    } catch {
      // Sin este permiso la lectura funciona igual; solo se apagará la pantalla.
    }
  }

  stopReading = () => {
    stop();
    wakeLock?.release();
    stopReading = () => {};
  };
  const bar = el('div', { className: 'player' }, prev, play, next);
  prev.disabled = true;
  next.disabled = steps.length < 2;
  return bar;
}

// ---------- Arranque ----------

async function render() {
  stopReading();
  try {
    const me = await api('/me');
    account.textContent = me.user.username;
    account.hidden = false;
    const [, page, id, sub] = location.hash.split('/');
    if (page === 'receta') await showRecipe(id, me);
    else if (page === 'cuenta') showAccount(me);
    else if (page === 'nuevo') showNewCookbook();
    else if (page === 'recetario' && sub === 'personas') await showPeople(id, me);
    else await showCookbook(page === 'recetario' ? id : null, me);
    scrollTo(0, 0);
    return true;
  } catch (err) {
    if (err.status === 401) showLogin();
    else {
      view.replaceChildren(el('button', { textContent: 'Reintentar', onclick: () => { say(); render(); } }));
      say(err.message, true);
    }
    return false;
  }
}

addEventListener('hashchange', render);
if (new URLSearchParams(location.search).get('error') === 'compartir') {
  history.replaceState(null, '', '/');
  say('No se ha podido recibir lo compartido. Compártelo otra vez.', true);
}
navigator.serviceWorker?.register('/sw.js').catch((err) => console.error(err));
if (await render()) await processShared();
