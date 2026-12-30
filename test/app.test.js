import assert from 'node:assert/strict';
import { readIngredient, shoppingList } from '../src/shopping.js';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, mock, test } from 'node:test';
import { createAuth, hashPassword } from '../src/auth.js';
import { createAi } from '../src/ai.js';
import { openDb } from '../src/db.js';
import { UserError } from '../src/errors.js';
import { assertAllowedUrl, fetchPage, isPublicAddress } from '../src/fetch-page.js';
import { aroundRecipe, createImporter, findUrl } from '../src/import.js';
import { createUpdates } from '../src/updates.js';
import { detectUtensils } from '../src/utensils.js';
import { parseDuration, parsePage } from '../src/parse-page.js';
import { createQueue } from '../src/queue.js';
import { createApp } from '../src/server.js';

const ld = (data) => `<html lang="es"><head><script type="application/ld+json">${JSON.stringify(data)}</script></head><body><p>Hola</p></body></html>`;
const TORTILLA = {
  '@graph': [
    { '@type': 'WebPage' },
    {
      '@type': ['Recipe'],
      name: 'Tortilla &amp;amp; cebolla',
      recipeYield: ['4', '4 raciones'],
      totalTime: 'PT1H10M',
      nutrition: { calories: '310,4 kcal', proteinContent: '12 g', fatContent: 'poca' },
      image: { url: '/tortilla.jpg' },
      recipeIngredient: ['6 huevos', '500 g de  patatas'],
      recipeInstructions: [
        { '@type': 'HowToSection', itemListElement: [{ '@type': 'HowToStep', text: '<p>Pela las patatas.</p>' }] },
        { '@type': 'HowToStep', text: 'Cuaja la tortilla.' },
      ],
    },
  ],
};
const AI_RECIPE = {
  title: 'Gazpacho', utensils: ['Batidora'], summary: null, servings: null, prepMinutes: 10, cookMinutes: null, totalMinutes: 10,
  ingredients: ['1 kg de tomates'], steps: ['Tritura.'], notes: null, language: 'es',
  nutrition: { calories: 120, protein: 3, carbs: 14, fat: 6, estimated: true },
};

test('lee recetas con datos estructurados', () => {
  const { recipe } = parsePage(ld(TORTILLA), 'https://web.example/r');
  assert.equal(recipe.title, 'Tortilla & cebolla');
  assert.equal(recipe.servings, '4 raciones');
  assert.equal(recipe.totalMinutes, 70);
  assert.deepEqual(recipe.nutrition, { calories: 310, protein: 12, carbs: null, fat: null, estimated: false });
  assert.equal(recipe.image, 'https://web.example/tortilla.jpg');
  assert.deepEqual(recipe.ingredients, ['6 huevos', '500 g de patatas']);
  assert.deepEqual(recipe.steps, ['Pela las patatas.', 'Cuaja la tortilla.']);
});

test('conserva las secciones con nombre de la web', () => {
  const section = (name, text) => ({ '@type': 'HowToSection', name, itemListElement: [{ '@type': 'HowToStep', text }] });
  const { recipe } = parsePage(ld({ '@type': 'Recipe', name: 'Pollo', recipeIngredient: ['1 pollo'], recipeInstructions: [section('Pollo', 'Fríe.'), section('Salsa', 'Bate.')] }), 'https://a.example');
  assert.deepEqual(recipe.steps, ['# Pollo', 'Fríe.', '# Salsa', 'Bate.']);
});

test('una página sin datos completos deja el texto para la IA', () => {
  const { recipe, text } = parsePage('<title>Sopa</title><script>x()</script><body><p>Hierve agua</p><script type="application/ld+json">{mal</script></body>', 'https://a.example');
  assert.equal(recipe, null);
  assert.match(text, /Sopa\n\nHierve agua/);
  assert.doesNotMatch(text, /x\(\)|mal/);
});

test('una página enorme o muy anidada no bloquea el servidor', () => {
  const start = Date.now();
  assert.throws(() => parsePage('<div>'.repeat(500_000), 'https://a.example'), UserError);
  parsePage('<p>a</p>'.repeat(300_000), 'https://a.example');
  parsePage(`<body>${' \n'.repeat(1_000_000)}x`, 'https://a.example');
  assert.ok(Date.now() - start < 5000);
});

test('duraciones', () => {
  assert.equal(parseDuration('P0DT0H45M'), 45);
  assert.equal(parseDuration('PT0M'), null);
  assert.equal(parseDuration('45 minutos'), null);
});

test('encuentra y limpia el enlace dentro del texto', () => {
  assert.equal(findUrl('Mira (https://a.example/r?id=2&utm_source=x&igsh=1#c).'), 'https://a.example/r?id=2');
  assert.equal(findUrl('sin enlace'), null);
});

test('bloquea direcciones internas', async () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '192.168.1.1', '::1', 'fd00::1', '::ffff:127.0.0.1', '2002:7f00:1::']) {
    assert.equal(isPublicAddress(ip), false, ip);
  }
  assert.equal(isPublicAddress('93.184.216.34'), true);
  for (const u of ['http://127.0.0.1/', 'http://[::1]/', 'http://2130706433/', 'file:///etc/passwd']) {
    assert.throws(() => assertAllowedUrl(new URL(u)), UserError, u);
  }
  let hits = 0;
  const internal = createServer((_, res) => { hits++; res.end('secreto'); }).listen(0);
  await assert.rejects(fetchPage(`http://localhost:${internal.address().port}/`), UserError);
  internal.close();
  assert.equal(hits, 0);
});

test('importación: web, IA, duplicados y alternativas', async () => {
  const db = openDb(':memory:');
  const userId = db.createUser('ana', 'x');
  const cookbookId = db.personalCookbook(userId).id;
  const calls = [];
  const extract = async (input) => { calls.push(input); return { ...AI_RECIPE }; };
  const fetchPage = async (url) => {
    if (url.includes('bloqueada')) throw new UserError(422, 'no');
    return url.includes('ld') ? ld(TORTILLA) : '<body>Texto de receta</body>';
  };
  const video = { title: 'Gazpacho fácil', description: '1 kg de tomates', comments: ['Olvidé decir: sin pan'], subtitles: '', transcript: 'le pongo comino', audio: 'ok', frames: [{ mediaType: 'image/jpeg', data: 'AAAA' }], image: null };
  const readVideo = async (url) => (url.includes('privado') ? null : video);
  const { importRecipe } = createImporter({ db, extract, fetchPage, readVideo });
  const run = (shared) => importRecipe(shared, { userId, cookbookId });

  const first = await run({ text: 'Mira https://ld.example/r?utm_source=wa' });
  assert.match(calls[0].text, /<datos_de_la_receta>[^]*6 huevos/);
  assert.equal(first.image, 'https://ld.example/tortilla.jpg');
  assert.deepEqual([first.steps, first.ingredients], [['Pela las patatas.', 'Cuaja la tortilla.'], ['6 huevos', '500 g de patatas']], 'si la IA recorta lo que traía la web, se queda lo de la web');
  const rewritten = { ingredients: ['500 g de patatas (para la tortilla)', '6 huevos', 'Sal'], steps: ['# Tortilla', 'Pela bien las patatas.', 'Cuaja la tortilla.'] };
  const careful = createImporter({ db, extract: async () => ({ ...AI_RECIPE, ...rewritten }), fetchPage });
  const kept = await careful.readLink('https://ld.example/completa');
  assert.deepEqual([kept.steps, kept.ingredients], [rewritten.steps, rewritten.ingredients], 'si no recorta, vale lo de la IA');
  const before = calls.length;
  const again = await run({ url: 'https://ld.example/r' });
  assert.equal(again.id, first.id);
  assert.equal(calls.length, before, 'no se vuelve a leer');

  assert.equal(await importRecipe({ url: 'https://ld.example/descartada' }, { userId, cookbookId }, () => {}, () => false), null, 'descartada mientras se leía');
  assert.equal(db.findByUrl(cookbookId, 'https://ld.example/descartada'), undefined);

  await run({ url: 'https://blog.example/' });
  assert.match(calls.at(-1).text, /Texto de receta/);
  await run({ images: [{ mediaType: 'image/jpeg', data: 'AAAA' }] });
  assert.equal(calls.at(-1).images.length, 1);

  await assert.rejects(run({ url: 'https://bloqueada.example/a' }), UserError);
  const caption = 'Gazpacho: un kilo de tomates, pepino, ajo, aceite y sal. Se tritura todo y se enfría bien dos horas.';
  await run({ text: `${caption} https://bloqueada.example/b` });
  assert.ok(calls.at(-1).text.includes(caption));
  await assert.rejects(run({ text: ' ' }), { status: 400 });

  const fromVideo = await run({ url: 'https://youtu.be/abc?si=xyz' });
  assert.equal(fromVideo.sourceUrl, 'https://youtu.be/abc');
  for (const part of ['1 kg de tomates', 'sin pan', 'le pongo comino']) assert.ok(calls.at(-1).text.includes(part));
  assert.equal(calls.at(-1).images.length, 1);
  assert.deepEqual(fromVideo.sources, ['descripción', 'audio', 'imágenes', 'comentarios del autor']);
  await run({ url: 'https://www.instagram.com/reel/privado' });
  assert.match(calls.at(-1).text, /<pagina>\nTexto de receta/, 'si el vídeo no se puede leer, se usa la página');

  // Sin IA, una web con datos de receta se guarda tal cual.
  const noAi = createImporter({ db, extract: async () => { throw new UserError(503, 'sin IA'); }, fetchPage });
  assert.equal((await noAi.readLink('https://ld.example/otra')).title, 'Tortilla & cebolla');
  await assert.rejects(noAi.readLink('https://blog.example/otra'), { status: 503 });
  db.updateRecipe(first.id, await noAi.readLink('https://ld.example/r'));

  assert.equal(db.recipes(cookbookId, 'TORTILLA patátas').length, 1);
  assert.equal(db.recipes(cookbookId, '%').length, 0);
});

test('de una web con la receta solo se manda lo que la rodea', () => {
  const recipe = { ingredients: ['500 g de harina', '200 g de tomate triturado'], steps: ['Amasa la harina con el agua durante diez minutos.'] };
  const far = (what) => Array.from({ length: 600 }, (_, i) => `${what} número ${i}, que habla de otra cosa`);
  const page = [...far('Relleno'), 'Consejo: usa harina de fuerza', 'Para la masa', '500 g de harina', 'Para la salsa', '200 g de tomate  triturado',
    'Amasa la harina con el agua durante diez minutos.', 'Truco: congela la masa que sobre', ...far('Comentario')].join('\n');
  const near = aroundRecipe(page, recipe);
  for (const text of ['Consejo: usa', 'Para la salsa', 'Amasa la harina', 'Truco: congela', 'Relleno número 599,', 'Comentario número 0,']) assert.ok(near.includes(text), text);
  assert.ok(!near.includes('Relleno número 0,') && !near.includes('Comentario número 599,'));
  assert.ok(near.length < 14_000 && page.length > 40_000);
  assert.equal(aroundRecipe('Nada que ver\ncon la receta', recipe), 'Nada que ver\ncon la receta', 'si no se encuentra, va entera');
});

test('un enlace que otra persona ya ha leído mientras esperaba no se vuelve a leer', async () => {
  const own = openDb(':memory:');
  const target = (name) => { const userId = own.createUser(name, 'x'); return { userId, cookbookId: own.personalCookbook(userId).id }; };
  const [ana, luis] = [target('ana'), target('luis')];
  let calls = 0;
  const importer = createImporter({ db: own, extract: async () => { calls++; return { ...AI_RECIPE }; }, fetchPage: async () => '<p>Receta</p>' });
  const both = createQueue({ db: own, importer });
  const url = 'https://blog.example/misma';
  for (const who of [ana, luis]) both.add({ ...who, link: url, payload: { url }, title: 'x' });
  await both.idle();
  assert.equal(calls, 1);
  assert.deepEqual([ana, luis].map((w) => [own.recipes(w.cookbookId).length, own.reads(w.userId).used]), [[1, 1], [1, 0]]);
  own.close();
});

test('petición a Claude: formato, resultado y errores', async () => {
  let sent;
  let reply;
  const fake = createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    sent = JSON.parse(body);
    res.writeHead(reply.status ?? 200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(reply.body));
  }).listen(0);
  const saved = process.env.ANTHROPIC_BASE_URL;
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${fake.address().port}`;
  const message = (out, stop_reason = 'end_turn') => ({
    body: {
      id: 'm', type: 'message', role: 'assistant', model: 'x', stop_reason, usage: { input_tokens: 1, output_tokens: 1 },
      content: [{ type: 'thinking', thinking: '', signature: 's' }, { type: 'text', text: JSON.stringify(out) }],
    },
  });
  try {
    const { extract, estimateNutrition, translate } = createAi({ apiKey: 'prueba' });
    const { steps, ingredients, ...rest } = AI_RECIPE;
    const answer = { ...rest, photo: null, ingredients: ingredients.map((text) => ({ text, use: null })), parts: [{ name: 'Gazpacho', steps }] };
    reply = message({ found: true, ...answer });
    assert.deepEqual(await extract({ text: 'hola', images: [{ mediaType: 'image/jpeg', data: 'AAAA' }] }), { ...AI_RECIPE, photo: null }, 'una sola parte no lleva título');
    assert.equal(sent.model, 'claude-haiku-5-5');
    assert.equal(sent.output_config.format.type, 'json_schema');
    assert.deepEqual(sent.messages[0].content.map((c) => c.type), ['text', 'image', 'text']);
    // Cada lectura lleva solo las reglas que le sirven.
    const rules = () => ({ foto: /# Foto/.test(sent.system) && 'photo' in sent.output_config.format.schema.properties, video: /- subtitulos/.test(sent.system), web: /- pagina/.test(sent.system) });
    assert.deepEqual(rules(), { foto: true, video: false, web: true });
    await extract({ text: 'hola', video: true });
    assert.deepEqual(rules(), { foto: false, video: true, web: false });
    assert.equal(sent.output_config.format.schema.properties.photo, undefined);
    assert.doesNotMatch(sent.system, /undefined|\$\{/);
    reply = message({
      found: true, ...answer,
      ingredients: [{ text: '500 g de pollo', use: 'el pollo' }, { text: '1 yogur', use: 'la salsa' }, { text: 'Perejil', use: 'Para servir' }],
      parts: [{ name: 'Pollo', steps: ['Fríe el pollo.'] }, { name: '# Salsa:', steps: ['Bate el yogur.', ' '] }, { name: 'Vacía', steps: [] }],
    });
    const split = await extract({ text: 'hola' });
    assert.deepEqual(split.ingredients, ['500 g de pollo (para el pollo)', '1 yogur (para la salsa)', 'Perejil (para servir)']);
    assert.deepEqual(split.steps, ['# Pollo', 'Fríe el pollo.', '# Salsa', 'Bate el yogur.']);
    reply = message({ found: true, ...answer, nutrition: { calories: 99999, protein: -1, carbs: null, fat: null, estimated: true } });
    assert.equal((await extract({ text: 'hola' })).nutrition, null, 'lo imposible se descarta');
    reply = message({ calories: 250.4, protein: 9.6, carbs: 30, fat: null, estimated: false });
    assert.deepEqual(await estimateNutrition(AI_RECIPE), { calories: 250, protein: 10, carbs: 30, fat: null, estimated: true });
    assert.match(sent.messages[0].content[0].text, /1 kg de tomates/);
    const english = { title: 'Fried chicken', ingredients: ['1 lb chicken (para the chicken)', 'Salt'], steps: ['# Chicken', 'Fry it.'], notes: null };
    const spanish = { title: 'Pollo frito', summary: null, servings: null, ingredients: [{ text: '450 g de pollo (1 libra)', use: 'el pollo' }, { text: 'Sal', use: null }], steps: ['# Pollo', 'Fríelo.'], notes: null };
    reply = message(spanish);
    assert.deepEqual(await translate(english, 'es'), { ...spanish, ingredients: ['450 g de pollo (1 libra) (para el pollo)', 'Sal'] });
    assert.match(JSON.stringify(sent.system), /al español/);
    assert.match(sent.messages[0].content[0].text, /"use":"the chicken"/);
    for (const steps of [['Fríelo.'], ['Pollo', 'Fríelo.'], ['# Pollo', ' ']]) {
      reply = message({ ...spanish, steps });
      await assert.rejects(translate(english, 'es'), { status: 502 }, 'no se guarda una traducción a medias');
    }
    reply = message({ found: false, ...answer });
    await assert.rejects(extract({ text: 'hola' }), { status: 422 });
    reply = message({ found: true, ...answer }, 'refusal');
    await assert.rejects(extract({ text: 'hola' }), { status: 502 });
    reply = { status: 401, body: { type: 'error', error: { type: 'authentication_error', message: 'x' } } };
    await assert.rejects(extract({ text: 'hola' }), /clave de la IA/);
  } finally {
    fake.close();
    if (saved === undefined) delete process.env.ANTHROPIC_BASE_URL;
    else process.env.ANTHROPIC_BASE_URL = saved;
  }
});

let server;
let db;
let base;
let queue;
let gate = Promise.resolve();
const translations = [];
before(() => {
  db = openDb(':memory:');
  const page = async () => '<p>Receta</p>';
  const importer = createImporter({ db, extract: async ({ text }) => {
      await gate;
      if (text?.includes('mala')) throw new UserError(422, 'No encuentro ninguna receta.');
      return { ...AI_RECIPE };
    },
    fetchPage: page,
  });
  queue = createQueue({ db, importer });
  server = createApp({ db, queue, estimateNutrition: async () => ({ calories: 500, protein: 20, carbs: 50, fat: 25, estimated: true }), translate: async (r, language) => {
    translations.push(language);
    return { title: `${r.title} (${language})`, summary: null, servings: null, ingredients: ['tomate traducido'], steps: r.steps.map((s) => `${s} (${language})`), notes: null };
  } }).listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

async function call(cookie, method, path, body) {
  const res = await fetch(`${base}/api${path}`, {
    method,
    headers: { cookie, ...(body && { 'content-type': 'application/json' }) },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0] };
}
// Un administrador directo en la base, como el que crea el instalador.
async function newAdmin(username) {
  db.createUser(username, await hashPassword('contraseña'), true);
  return (await call('', 'POST', '/login', { username, password: 'contraseña' })).cookie;
}
let inviter;
async function invite() {
  inviter ??= newAdmin('anfitrion');
  return (await call(await inviter, 'POST', '/invitations')).body.code;
}
async function newAccount(username) {
  const { status, cookie } = await call('', 'POST', '/signup', { username, password: 'contraseña', code: await invite() });
  assert.equal(status, 200);
  return (...args) => call(cookie, ...args);
}

test('cuentas: alta, entrada y cierre de sesión', async () => {
  const code = await invite();
  const signup = (extra) => call('', 'POST', '/signup', { username: 'Eva', password: 'contraseña', code, ...extra });
  assert.equal((await signup({ code: 'otro' })).status, 403);
  assert.equal((await signup({ password: 'corta' })).status, 400);
  assert.equal((await signup({ username: 'a b' })).status, 400);
  // Los intentos fallidos no gastan la invitación; crear la cuenta, sí. Vale también en mayúsculas y sin guiones.
  assert.equal((await signup({ code: ` ${code.toUpperCase().replaceAll('-', '')} ` })).status, 200);
  assert.equal((await signup({ username: 'otra' })).status, 403);
  assert.equal((await signup({ username: '@EVA', code: await invite() })).status, 409);

  assert.equal((await call('', 'GET', '/me')).status, 401);
  assert.equal((await call('sesion=falsa', 'GET', '/me')).status, 401);
  const { cookie } = await call('', 'POST', '/login', { username: 'eva', password: 'contraseña' });
  const me = (await call(cookie, 'GET', '/me')).body;
  assert.equal(me.user.username, 'eva');
  assert.equal(me.user.password, undefined);
  assert.deepEqual(me.cookbooks.map((c) => [c.name, c.personal]), [['Mis recetas', true]]);
  await call(cookie, 'POST', '/logout');
  assert.equal((await call(cookie, 'GET', '/me')).status, 401);

  for (let i = 0; i < 10; i++) assert.equal((await call('', 'POST', '/login', { username: 'eva', password: 'mal' })).status, 401);
  assert.equal((await call('', 'POST', '/login', { username: 'eva', password: 'contraseña' })).status, 429);
});

// Pone algo en la cola, espera a que se lea y devuelve la receta.
async function add(user, payload) {
  const { status, body: { job } } = await user('POST', '/import', payload);
  assert.equal(status, 200);
  await queue.idle();
  const [{ id }] = (await user('GET', `/cookbooks/${job.cookbookId}/recipes`)).body;
  return (await user('GET', `/recipes/${id}`)).body;
}

test('administradores y contraseñas', async () => {
  const boss = await newAdmin('jefa');
  const { cookie: plain } = await call('', 'POST', '/signup', { username: 'normal', password: 'contraseña', code: await invite() });
  const plainUser = (await call(plain, 'GET', '/me')).body.user;
  assert.equal((await call(boss, 'GET', '/me')).body.user.isAdmin, true);
  assert.equal(plainUser.isAdmin, false);

  for (const [method, path] of [['GET', '/invitations'], ['POST', '/invitations'], ['DELETE', '/invitations/1'], ['POST', `/users/${plainUser.id}/admin`]]) {
    assert.equal((await call(plain, method, path)).status, 403, `${method} ${path}`);
  }
  const { code } = (await call(boss, 'POST', '/invitations')).body;
  const pending = (await call(boss, 'GET', '/invitations')).body;
  assert.equal(pending[0].createdBy, 'jefa');
  assert.ok(!JSON.stringify(pending).includes(code));
  await call(boss, 'DELETE', `/invitations/${pending[0].id}`);
  assert.equal((await call('', 'POST', '/signup', { username: 'tarde', password: 'contraseña', code })).status, 403, 'anulada');

  const nuevo = { username: 'Nuevo', password: 'provisional' };
  assert.equal((await call('', 'POST', '/users', nuevo)).status, 401);
  assert.equal((await call(plain, 'POST', '/users', nuevo)).status, 403);
  assert.equal((await call(plain, 'GET', '/users')).status, 403);
  assert.equal((await call(boss, 'POST', '/users', { ...nuevo, password: 'corta' })).status, 400);
  const created = await call(boss, 'POST', '/users', { ...nuevo, isAdmin: true });
  assert.deepEqual([created.status, created.cookie], [200, undefined], 'quien lo crea conserva su sesión');
  assert.equal((await call(boss, 'POST', '/users', nuevo)).status, 409);
  const listed = (await call(boss, 'GET', '/users')).body.find((u) => u.username === 'nuevo');
  assert.deepEqual(Object.keys(listed), ['id', 'username', 'isAdmin', 'reads']);
  assert.equal(listed.isAdmin, false);

  assert.equal((await call(boss, 'POST', `/users/${plainUser.id}/admin`)).status, 200);
  assert.equal((await call(plain, 'GET', '/users')).status, 200);

  const rename = (username) => call(plain, 'POST', '/me/username', { username });
  assert.equal((await rename('jefa')).status, 409);
  assert.equal((await rename('a b')).status, 400);
  assert.equal((await rename('Normal')).status, 200, 'dejarlo igual no falla');
  assert.equal((await rename('Renombrada')).status, 200);
  assert.equal((await call(plain, 'GET', '/me')).body.user.username, 'renombrada');
  assert.equal((await call('', 'POST', '/login', { username: 'renombrada', password: 'contraseña' })).status, 200);

  const login = (password) => call('', 'POST', '/login', { username: 'nuevo', password });
  const [one, other] = [(await login('provisional')).cookie, (await login('provisional')).cookie];
  assert.equal((await call(one, 'POST', '/me/password', { current: 'mal', next: 'definitiva' })).status, 403);
  assert.equal((await call(one, 'POST', '/me/password', { current: 'provisional', next: 'definitiva' })).status, 200);
  assert.equal((await call(one, 'GET', '/me')).status, 200);
  assert.equal((await call(other, 'GET', '/me')).status, 401);
  assert.equal((await login('provisional')).status, 401);
  assert.equal((await login('definitiva')).status, 200);
});

test('invitaciones: caducan, sirven una vez y solo se guarda su hash', async () => {
  const own = openDb(':memory:');
  const auth = createAuth({ db: own });
  const admin = { id: own.createUser('jefa', 'x', true) };
  const stored = [];
  const add = own.addInvitation;
  own.addInvitation = (hash, id, expiresAt) => { stored.push(hash); add(hash, id, expiresAt); };
  const { code } = auth.invite(admin);
  assert.match(code, /^[2-9a-z]{4}(-[2-9a-z]{4}){3}$/);
  assert.match(stored[0], /^[0-9a-f]{64}$/);
  // Dos personas a la vez con el mismo código: solo entra una.
  const results = await Promise.allSettled(['uno', 'dos'].map((username) => auth.signup({ username, password: 'contraseña', code })));
  assert.deepEqual(results.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
  add(stored[0], admin.id, Date.now() - 1);
  await assert.rejects(auth.signup({ username: 'tres', password: 'contraseña', code }), { status: 403 });
});

test('recetarios compartidos y permisos', async () => {
  const [ana, luis, intruso] = await Promise.all(['ana', 'luis', 'intruso'].map(newAccount));
  const luisId = (await luis('GET', '/me')).body.user.id;
  const { id: personal } = (await ana('GET', '/me')).body.cookbooks[0];
  const { id: family } = (await ana('POST', '/cookbooks', { name: 'Familia' })).body;
  const mine = await add(ana, { text: 'Gazpacho' });
  assert.equal(mine.cookbookId, personal, 'lo compartido desde otras apps va al recetario privado');

  // Sin pertenecer, nada es visible ni modificable.
  for (const [method, path, body] of [
    ['GET', `/cookbooks/${family}`], ['GET', `/cookbooks/${personal}/recipes`], ['DELETE', `/cookbooks/${family}`],
    ['POST', `/cookbooks/${family}/members`, { username: 'intruso' }], ['GET', `/recipes/${mine.id}`],
    ['DELETE', `/recipes/${mine.id}`], ['POST', `/recipes/${mine.id}/copy`, { cookbookId: family }],
    ['POST', '/import', { text: 'x', cookbookId: family }],
  ]) assert.equal((await intruso(method, path, body)).status, 404, `${method} ${path}`);

  assert.equal((await ana('POST', `/cookbooks/${personal}/members`, { username: 'luis' })).status, 400);
  assert.equal((await ana('POST', `/cookbooks/${family}/members`, { username: 'nadie' })).status, 404);
  assert.equal((await ana('POST', `/cookbooks/${family}/members`, { username: '@Luis' })).status, 200);

  const copy = (await ana('POST', `/recipes/${mine.id}/copy`, { cookbookId: family })).body;
  const seen = (await luis('GET', `/cookbooks/${family}/recipes?q=tomate`)).body;
  assert.deepEqual(seen.map((r) => [r.id, r.addedBy]), [[copy.id, 'ana']]);
  assert.equal((await luis('GET', `/recipes/${mine.id}`)).status, 404, 'la original sigue siendo privada');
  assert.equal((await luis('GET', `/recipes/${copy.id}`)).body.canEdit, false);

  // Un miembro añade recetas, pero no borra las ajenas ni gestiona el recetario.
  const byLuis = await add(luis, { text: 'x', cookbookId: family });
  assert.equal((await luis('DELETE', `/recipes/${copy.id}`)).status, 403);
  assert.equal((await luis('POST', `/cookbooks/${family}/members`, { username: 'intruso' })).status, 403);
  assert.equal((await luis('DELETE', `/cookbooks/${family}`)).status, 403);
  const edit = { title: ' Gazpacho ', summary: '', servings: '4', prepMinutes: 5, cookMinutes: null, totalMinutes: null, ingredients: ['comino', ' '], steps: ['Tritura.'], utensils: ['Horno'], notes: null };
  assert.equal((await luis('PUT', `/recipes/${copy.id}`, edit)).status, 403);
  assert.equal((await intruso('PUT', `/recipes/${copy.id}`, edit)).status, 404);
  assert.equal((await ana('PUT', `/recipes/${copy.id}`, { ...edit, title: ' ' })).status, 400);
  assert.equal((await ana('PUT', `/recipes/${copy.id}`, { ...edit, utensils: ['Cohete'] })).status, 400);
  assert.equal((await ana('PUT', `/recipes/${copy.id}`, edit)).status, 200);
  const listed = (await luis('GET', `/cookbooks/${family}/recipes?q=comino`)).body;
  assert.deepEqual([listed.length, listed[0].ingredients, listed[0].steps], [1, 1, undefined], 'las listas no llevan la receta entera');
  const edited = (await luis('GET', `/recipes/${copy.id}`)).body;
  assert.deepEqual([edited.title, edited.ingredients, edited.summary, edited.language], ['Gazpacho', ['comino'], null, 'es']);
  const linked = await add(ana, { url: 'https://blog.example/x', cookbookId: family });
  assert.equal((await luis('POST', `/recipes/${linked.id}/reread`)).status, 403);
  assert.equal((await ana('POST', `/recipes/${copy.id}/reread`)).status, 400, 'no viene de un enlace');
  assert.equal((await ana('POST', `/recipes/${linked.id}/reread`)).status, 403, 'solo los administradores');
  await queue.idle();
  assert.deepEqual((await luis('GET', '/recipes')).body.map((r) => r.id).sort(), [copy.id, byLuis.id, linked.id].sort(), 'solo las suyas');
  assert.equal((await ana('DELETE', `/recipes/${byLuis.id}`)).status, 200);

  assert.equal((await luis('DELETE', `/cookbooks/${family}/members/${luisId}`)).status, 200);
  assert.equal((await luis('GET', `/recipes/${copy.id}`)).status, 404);
  assert.equal((await ana('DELETE', `/cookbooks/${family}`)).status, 200);
  assert.equal((await ana('GET', `/recipes/${copy.id}`)).status, 404);
  assert.equal((await ana('GET', `/recipes/${mine.id}`)).status, 200);
  assert.equal((await ana('POST', '/import', { images: [{ mediaType: 'text/html', data: 'AAAA' }] })).status, 400);
  assert.equal((await fetch(`${base}/%2e%2e/src/index.js`)).status, 404);
});

test('cola de lectura', async () => {
  const [eva, otro] = await Promise.all(['cola1', 'cola2'].map(newAccount));
  let open;
  gate = new Promise((resolve) => { open = resolve; });
  const send = async (payload) => (await eva('POST', '/import', payload)).body.job;
  const first = await send({ url: 'https://blog.example/1' });
  const second = await send({ text: 'mala' });
  const third = await send({ images: [{ mediaType: 'image/jpeg', data: 'AAAA' }] });
  const cancelled = await send({ text: 'otra' });
  assert.equal((await send({ url: 'https://blog.example/1' })).id, first.id, 'el mismo enlace no se repite');
  assert.equal((await eva('POST', '/import', { text: ' ' })).status, 400);

  const jobs = (await eva('GET', '/jobs')).body;
  assert.deepEqual(jobs.map((j) => j.status), ['queued', 'queued', 'queued', 'reading']);
  assert.equal(jobs[1].image, `/api/jobs/${third.id}/image`);
  assert.deepEqual((await otro('GET', '/jobs')).body, []);
  for (const [method, path] of [['DELETE', ''], ['POST', '/retry'], ['GET', '/image']]) {
    assert.equal((await otro(method, `/jobs/${third.id}${path}`)).status, 404);
  }
  await eva('DELETE', `/jobs/${cancelled.id}`);
  open();
  await queue.idle();

  const left = (await eva('GET', '/jobs')).body;
  assert.deepEqual(left.map((j) => [j.id, j.status, j.error]), [[second.id, 'failed', 'No encuentro ninguna receta.']]);
  assert.equal((await eva('GET', '/recipes')).body.length, 2);
  await eva('POST', `/jobs/${second.id}/retry`);
  await queue.idle();
  assert.equal((await eva('GET', '/jobs')).body[0].status, 'failed');
  await eva('DELETE', `/jobs/${second.id}`);
  assert.deepEqual((await eva('GET', '/jobs')).body, []);
});

test('la cola sobrevive a un reinicio', async () => {
  const db = openDb(':memory:');
  const userId = db.createUser('ana', 'x');
  const job = { userId, cookbookId: db.personalCookbook(userId).id, title: 'x', payload: { text: 'hola' } };
  const [interrupted, crashes] = [db.addJob(job), db.addJob(job)];
  db.updateJob(interrupted, { status: 'reading', attempts: 1 });
  db.updateJob(crashes, { status: 'reading', attempts: 2 });
  const later = createQueue({ db, importer: createImporter({ db, extract: async () => ({ ...AI_RECIPE }) }) });
  later.start();
  await later.idle();
  assert.equal(db.allRecipes(userId).length, 1);
  assert.deepEqual(db.jobs(userId).map((j) => [j.id, j.status]), [[crashes, 'failed']]);
});

test('utensilios según los pasos', () => {
  const of = (...steps) => detectUtensils({ title: '', steps });
  assert.deepEqual(of('Precalienta el horno.', 'Dora en una sartén.'), ['Horno', 'Sartén']);
  assert.deepEqual(of('Cocina en la freidora de aire.'), ['Airfryer']);
  assert.deepEqual(of('Fríe en la freidora.'), ['Freidora']);
  assert.deepEqual(of('Usa la olla exprés.'), ['Olla exprés']);
  assert.deepEqual(of('Mezcla y sirve con pan.'), []);
});

test('actualizar desde la app', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'actualizador-'));
  try {
    mkdirSync(join(dir, 'estado'));
    mkdirSync(join(dir, 'pedido'));
    const updates = createUpdates(dir);
    assert.equal(updates.status(), null, 'sin activar');
    assert.throws(() => updates.request('install'), { status: 404 });
    const write = (fase) => writeFileSync(join(dir, 'estado', 'actual'), `fase=${fase}\nversion=abc\nfecha=1\ncomprobado=2\nerror=\nrama=main\notra=claude/estilo 3\nnovedad=Botón a=b\nnovedad=Otra\n`);
    write('lista');
    const status = updates.status();
    assert.deepEqual([status.version, status.date, status.news, status.busy, status.error], ['abc', 1000, ['Botón a=b', 'Otra'], false, null]);
    assert.deepEqual([status.branch, status.branches], ['main', [{ name: 'claude/estilo', date: 3000 }]]);
    assert.throws(() => updates.request('install', 'otra'), { status: 400 });
    updates.request('install', 'claude/estilo');
    assert.equal(readFileSync(join(dir, 'pedido', 'instalar'), 'utf8'), 'claude/estilo');
    rmSync(join(dir, 'pedido', 'instalar'));
    updates.request('install');
    assert.equal(readFileSync(join(dir, 'pedido', 'instalar'), 'utf8'), '');
    assert.ok(existsSync(join(dir, 'pedido', 'instalar')));
    assert.deepEqual([updates.status().busy, updates.status().stuck], [true, false]);
    utimesSync(join(dir, 'pedido', 'instalar'), 1, 1);
    assert.equal(updates.status().stuck, true);
    write('instalando');
    assert.equal(updates.status().stuck, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  const boss = await newAdmin('jefazo');
  const plain = await newAccount('corriente');
  assert.deepEqual((await call(boss, 'GET', '/update')).body, { update: null });
  assert.equal((await plain('GET', '/update')).status, 403);
  assert.equal((await plain('POST', '/update', { action: 'install' })).status, 403);
});

test('calendarios: comidas, permisos y acceso a las recetas', async () => {
  const [ana, luis, otro] = await Promise.all(['cal-ana', 'cal-luis', 'cal-otro'].map(newAccount));
  const idOf = async (user) => (await user('GET', '/me')).body.user.id;
  const luisId = await idOf(luis);
  assert.equal((await ana('POST', '/calendars', { name: ' ' })).status, 400);
  const casa = (await ana('POST', '/calendars', { name: 'Casa' })).body;
  assert.deepEqual(casa.meals.map((m) => m.name), ['Comida', 'Cena']);
  const path = `/calendars/${casa.id}`;
  const [comida, cena] = casa.meals;
  const day = '2026-12-24';
  const week = `${path}?from=2026-12-21&to=2026-12-27`;

  const recipe = await add(ana, { text: 'Gazpacho' });
  const entry = { day, mealId: comida.id, recipeId: recipe.id };
  for (const [method, url, body] of [['GET', path], ['PUT', path, { name: 'x', meals: [{ name: 'y' }] }], ['DELETE', path], ['POST', `${path}/entries`, entry], ['POST', `${path}/members`, { username: 'cal-otro' }]]) {
    assert.equal((await otro(method, url, body)).status, 404, `${method} ${url}`);
  }
  assert.equal((await luis('GET', `/recipes/${recipe.id}`)).status, 404);
  await ana('POST', `${path}/members`, { username: '@Cal-Luis' });
  assert.equal((await luis('GET', `/recipes/${recipe.id}`)).status, 404, 'aún no está en el calendario');
  assert.equal((await ana('POST', `${path}/entries`, entry)).status, 200);
  // Sin ser administrador solo se mira y se reacciona.
  const leftovers = { ...entry, recipeId: undefined, mealId: cena.id, title: 'Sobras' };
  assert.equal((await luis('POST', `${path}/entries`, leftovers)).status, 403);
  const planned = (await ana('GET', week)).body.entries[0];
  assert.equal((await luis('DELETE', `${path}/entries/${planned.id}`)).status, 403);
  assert.equal((await luis('POST', `${path}/members`, { username: 'cal-otro' })).status, 403);
  assert.equal((await luis('PUT', `${path}/members/${luisId}`, { isAdmin: true })).status, 403);
  const reactionPath = `${path}/entries/${planned.id}/reaction`;
  assert.equal((await otro('PUT', reactionPath, { reaction: '👍' })).status, 404);
  assert.equal((await luis('PUT', reactionPath, { reaction: 'hola' })).status, 400);
  await luis('PUT', reactionPath, { reaction: '👍' });
  await luis('PUT', reactionPath, { reaction: '😋' });
  await ana('PUT', reactionPath, { reaction: '👎' });
  await ana('PUT', reactionPath, { reaction: null });
  assert.deepEqual((await ana('GET', week)).body.entries[0].reactions, [{ userId: luisId, username: 'cal-luis', reaction: '😋' }]);
  assert.equal((await ana('PUT', `${path}/members/${luisId}`, { isAdmin: true })).status, 200);
  assert.equal((await ana('PUT', `${path}/members/${await idOf(ana)}`, { isAdmin: false })).status, 400);
  assert.equal((await luis('POST', `${path}/entries`, leftovers)).status, 200);

  // Verla en el calendario permite leerla y copiarla, pero no cambiarla ni pasarla a otro calendario.
  const seen = (await luis('GET', `/recipes/${recipe.id}`)).body;
  assert.deepEqual([seen.title, seen.canEdit, seen.cookbookName], ['Gazpacho', false, null]);
  assert.equal((await luis('DELETE', `/recipes/${recipe.id}`)).status, 403);
  assert.equal((await otro('GET', `/recipes/${recipe.id}`)).status, 404);
  const mio = (await luis('POST', '/calendars', { name: 'Mío' })).body;
  assert.equal((await luis('POST', `/calendars/${mio.id}/entries`, { ...entry, mealId: mio.meals[0].id })).status, 403);
  assert.equal((await luis('POST', `/recipes/${recipe.id}/copy`, { cookbookId: (await luis('GET', '/me')).body.cookbooks[0].id })).status, 200);

  for (const bad of [{ day: '2026-02-30' }, { mealId: mio.meals[0].id }, { recipeId: undefined }, { recipeId: undefined, title: ' ' }]) {
    assert.equal((await ana('POST', `${path}/entries`, { ...entry, ...bad })).status, 400, JSON.stringify(bad));
  }

  // Cambiar nombre y orden conserva lo planificado; quitar una comida, lo borra.
  assert.equal((await luis('DELETE', path)).status, 403, 'borrarlo es solo de quien lo creó');
  assert.equal((await ana('PUT', path, { name: 'Casa', meals: [{ id: mio.meals[0].id, name: 'x' }] })).status, 400);
  await ana('PUT', path, { name: 'Hogar', meals: [{ name: 'Desayuno' }, { id: cena.id, name: 'Cenita' }, { id: comida.id, name: 'Comida' }] });
  let now = (await ana('GET', week)).body;
  assert.deepEqual([now.name, now.meals.map((m) => m.name)], ['Hogar', ['Desayuno', 'Cenita', 'Comida']]);
  assert.deepEqual(now.entries.map((e) => [e.title, e.mealId, e.addedBy]), [['Gazpacho', comida.id, 'cal-ana'], ['Sobras', cena.id, 'cal-luis']]);
  await ana('PUT', path, { name: 'Hogar', meals: [{ id: comida.id, name: 'Comida' }] });
  now = (await ana('GET', week)).body;
  assert.deepEqual(now.entries.map((e) => e.title), ['Gazpacho']);
  assert.equal((await luis('DELETE', `/calendars/${mio.id}/entries/${now.entries[0].id}`)).status, 404, 'es de otro calendario');

  // Si se borra la receta queda su nombre; quien sale deja de verlo todo.
  const luisCopy = (await luis('GET', '/recipes')).body[0];
  await luis('POST', `${path}/entries`, { ...entry, recipeId: luisCopy.id });
  assert.equal((await ana('GET', `/recipes/${luisCopy.id}`)).status, 200);
  await ana('DELETE', `/recipes/${recipe.id}`);
  assert.equal((await luis('DELETE', `${path}/members/${await idOf(ana)}`)).status, 400, 'nadie echa a quien lo creó');
  assert.equal((await luis('DELETE', `${path}/members/${luisId}`)).status, 200);
  assert.equal((await luis('GET', path)).status, 404);
  assert.equal((await ana('GET', `/recipes/${luisCopy.id}`)).status, 404, 'su receta deja de verse');
  now = (await ana('GET', week)).body;
  assert.deepEqual(now.entries.map((e) => [e.title, e.recipeId]), [['Gazpacho', null], ['Gazpacho', null]]);
  assert.equal((await ana('DELETE', path)).status, 200);
  assert.deepEqual((await ana('GET', '/calendars')).body, []);
});

test('receta escrita a mano, con foto', async () => {
  const [ana, otro] = await Promise.all(['mano-ana', 'mano-otro'].map(newAccount));
  const book = (await ana('GET', '/me')).body.cookbooks[0].id;
  const recipe = { title: 'Tortilla', summary: '', servings: '', prepMinutes: null, cookMinutes: null, totalMinutes: 30, ingredients: ['4 huevos'], steps: ['Bate.'], utensils: ['Sartén'], notes: '' };
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5]).toString('base64');
  assert.equal((await otro('POST', `/cookbooks/${book}/recipes`, recipe)).status, 404);
  assert.equal((await ana('POST', `/cookbooks/${book}/recipes`, { ...recipe, title: ' ' })).status, 400);
  assert.equal((await ana('POST', `/cookbooks/${book}/recipes`, { ...recipe, photo: Buffer.from('<html>').toString('base64') })).status, 400);
  const { id } = (await ana('POST', `/cookbooks/${book}/recipes`, { ...recipe, photo: jpeg })).body;
  const saved = async () => (await ana('GET', `/recipes/${id}`)).body;
  const { image, title, canEdit } = await saved();
  assert.deepEqual([title, canEdit], ['Tortilla', true]);
  assert.match(image, /^\/api\/photos\/[0-9a-f]{64}$/);
  assert.deepEqual(Buffer.from(db.photo(image.split('/').at(-1))), Buffer.from(jpeg, 'base64'));
  assert.equal((await fetch(new URL(image, base))).status, 401, 'hay que haber entrado');
  await ana('PUT', `/recipes/${id}`, recipe);
  assert.equal((await saved()).image, image, 'sin foto nueva se conserva');
  await ana('PUT', `/recipes/${id}`, { ...recipe, photo: null });
  assert.equal((await saved()).image, null);
});

test('límite de lecturas: por defecto, por cuenta y extra', async () => {
  const boss = await newAdmin('lim-jefa');
  const admin = (...args) => call(boss, ...args);
  const [ana, luis] = await Promise.all(['lim-ana', 'lim-luis'].map(newAccount));
  const reads = async (user) => (await user('GET', '/me')).body.reads;
  const anaId = (await ana('GET', '/me')).body.user.id;
  const read = async (user, text) => { const { status } = await user('POST', '/import', { text }); await queue.idle(); return status; };
  assert.deepEqual([(await reads(ana)).left, (await reads(admin)).unlimited], [30, true]);
  for (const [method, path, body] of [['GET', '/reads'], ['PUT', '/reads', { limit: 99 }], ['PUT', `/users/${anaId}/reads`, { limit: null, extra: 9 }]]) {
    assert.equal((await ana(method, path, body)).status, 403, `${method} ${path}`);
  }
  for (const limit of [-1, 1.5, '3']) assert.equal((await admin('PUT', '/reads', { limit })).status, 400);

  await admin('PUT', '/reads', { limit: 1 });
  try {
    assert.equal(await read(ana, 'mala'), 200);
    assert.equal((await reads(ana)).left, 1, 'lo que falla no cuenta');
    assert.equal(await read(ana, 'uno'), 200);
    assert.equal(await read(ana, 'dos'), 429);
    const failed = (await ana('GET', '/jobs')).body[0];
    assert.equal((await ana('POST', `/jobs/${failed.id}/retry`)).status, 429);

    // Las extra se gastan después de las del mes; borrar la receta no devuelve la lectura.
    await admin('PUT', `/users/${anaId}/reads`, { limit: null, extra: 1 });
    await ana('DELETE', `/recipes/${(await ana('GET', '/recipes')).body[0].id}`);
    assert.equal(await read(ana, 'tres'), 200);
    assert.deepEqual((({ left, extra, used }) => [left, extra, used])(await reads(ana)), [0, 0, 2]);
    await admin('PUT', `/users/${anaId}/reads`, { limit: 5, extra: 0 });
    assert.equal((await reads(ana)).left, 3);
    assert.equal((await reads(luis)).left, 1, 'a los demás no les cambia');

    // Lo que está en cola también ocupa.
    let open;
    gate = new Promise((resolve) => { open = resolve; });
    assert.equal((await luis('POST', '/import', { text: 'uno' })).status, 200);
    assert.equal((await luis('POST', '/import', { text: 'dos' })).status, 429);
    open();
    await queue.idle();
    assert.equal((await reads(luis)).left, 0);
    const month = 32 * 24 * 3600 * 1000;
    mock.timers.enable({ apis: ['Date'], now: Date.now() + month });
    try {
      assert.equal(db.reads(anaId).left, 5, 'el mes siguiente se empieza de cero');
    } finally {
      mock.timers.reset();
    }
    for (const text of ['a', 'b']) assert.equal(await read(admin, text), 200);
  } finally {
    await admin('PUT', '/reads', { limit: 30 });
  }
});

test('calorías y macros: calcular, corregir y conservar', async () => {
  const [ana, otro] = await Promise.all(['mac-ana', 'mac-otro'].map(newAccount));
  const recipe = await add(ana, { text: 'Gazpacho' });
  assert.deepEqual(recipe.nutrition, AI_RECIPE.nutrition);
  const path = `/recipes/${recipe.id}`;
  const now = async () => (await ana('GET', path)).body.nutrition;
  const edit = ({ title, summary, servings, prepMinutes, cookMinutes, totalMinutes, ingredients, steps, utensils, notes }) =>
    ({ title, summary: summary ?? '', servings: servings ?? '', prepMinutes, cookMinutes, totalMinutes, ingredients, steps, utensils, notes: notes ?? '' });
  const base = edit(recipe);
  const same = { calories: 120, protein: 3, carbs: 14, fat: 6 };
  await ana('PUT', path, base);
  assert.deepEqual(await now(), AI_RECIPE.nutrition, 'si no se envían, se conservan');
  await ana('PUT', path, { ...base, nutrition: same });
  assert.equal((await now()).estimated, true);
  await ana('PUT', path, { ...base, nutrition: { ...same, fat: 9 } });
  assert.deepEqual(await now(), { ...same, fat: 9, estimated: false });
  assert.equal((await ana('PUT', path, { ...base, nutrition: { ...same, fat: -1 } })).status, 400);
  await ana('PUT', path, { ...base, nutrition: { calories: null, protein: null, carbs: null, fat: null } });
  assert.equal(await now(), null);

  // Calcularlas lo decide un administrador; los demás lo piden.
  const boss = await newAdmin('mac-jefa');
  const admin = (...args) => call(boss, ...args);
  const requests = async () => (await admin('GET', '/requests')).body.nutrition.filter((q) => q.username === 'mac-ana');
  assert.equal((await ana('POST', `${path}/nutrition`)).status, 403);
  assert.equal((await otro('POST', `${path}/nutrition-request`)).status, 404);
  const { left } = (await ana('GET', '/me')).body.reads;
  for (let i = 0; i < 2; i++) assert.equal((await ana('POST', `${path}/nutrition-request`)).status, 200);
  assert.equal((await ana('GET', path)).body.nutritionRequested, true);
  let [request, ...others] = await requests();
  assert.deepEqual([request.recipeId, request.title, others.length], [recipe.id, recipe.title, 0]);
  assert.ok((await admin('GET', '/me')).body.requests >= 1);
  for (const method of ['POST', 'DELETE']) assert.equal((await ana(method, `/nutrition-requests/${request.id}`)).status, 403);
  // Rechazada, se puede volver a pedir.
  assert.equal((await admin('DELETE', `/nutrition-requests/${request.id}`)).status, 200);
  assert.deepEqual([await now(), (await ana('GET', path)).body.nutritionRequested], [null, false]);
  await ana('POST', `${path}/nutrition-request`);
  // Si las pone a mano mientras espera, la petición desaparece y no se le pisan.
  await ana('PUT', path, { ...base, nutrition: same });
  assert.deepEqual(await requests(), []);
  assert.equal((await ana('POST', `${path}/nutrition-request`)).status, 400);
  await ana('PUT', path, { ...base, nutrition: { calories: null, protein: null, carbs: null, fat: null } });
  [request] = await requests();
  assert.equal((await admin('POST', `/nutrition-requests/${request.id}`)).status, 200);
  assert.equal((await now()).calories, 500);
  assert.deepEqual(await requests(), []);
  assert.equal((await admin('POST', `/nutrition-requests/${request.id}`)).status, 404);
  assert.equal((await ana('GET', '/me')).body.reads.left, left, 'no le gasta lecturas');
});

test('compartir una receta con un enlace', async () => {
  const [ana, luis] = await Promise.all(['com-ana', 'com-luis'].map(newAccount));
  const anon = (...args) => call('', ...args);
  const bookOf = async (user) => (await user('GET', '/me')).body.cookbooks[0].id;
  const book = await bookOf(ana);
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 9, 8, 7]).toString('base64');
  const recipe = { title: 'Pan "de" <b>casa</b> $&', summary: '', servings: '', prepMinutes: null, cookMinutes: null, totalMinutes: 30, ingredients: ['Harina'], steps: ['Amasa.'], utensils: ['Horno'], notes: '', photo: jpeg };
  const { id } = (await ana('POST', `/cookbooks/${book}/recipes`, recipe)).body;

  assert.equal((await luis('POST', `/recipes/${id}/share`)).status, 404);
  const { token } = (await ana('POST', `/recipes/${id}/share`)).body;
  assert.match(token, /^[0-9a-f]{32}$/);
  assert.equal((await ana('POST', `/recipes/${id}/share`)).body.token, token, 'siempre el mismo enlace');
  assert.equal((await ana('GET', `/recipes/${id}`)).body.shareToken, token);

  // Sin cuenta se ve la receta y su foto, pero nada de su dueña, y no se puede hacer nada más.
  const seen = (await anon('GET', `/shared/${token}`)).body;
  assert.equal(seen.title, recipe.title);
  for (const key of ['id', 'addedBy', 'addedById', 'cookbookId', 'cookbookName', 'cookbookOwnerId', 'shareToken']) assert.equal(key in seen, false, key);
  assert.equal(seen.image, `/api/shared/${token}/photo`);
  const photo = await fetch(base + seen.image);
  assert.deepEqual([photo.status, Buffer.from(await photo.arrayBuffer()).toString('base64')], [200, jpeg]);
  assert.equal((await anon('GET', `/recipes/${id}`)).status, 401);
  assert.equal((await anon('POST', `/shared/${token}/copy`, { cookbookId: book })).status, 401);
  assert.equal((await anon('PUT', `/shared/${token}`, recipe)).status, 401);
  assert.equal((await anon('GET', `/shared/${'0'.repeat(32)}`)).status, 404);

  // La página lleva el nombre escapado para las vistas previas.
  const page = await fetch(`${base}/r/${token}`, { headers: { 'x-forwarded-proto': 'https' } });
  const html = await page.text();
  assert.equal(page.status, 200);
  assert.ok(html.includes('content="Pan &#34;de&#34; &#60;b&#62;casa&#60;/b&#62; $&#38;"'));
  assert.ok(html.includes(`content="https://${new URL(base).host}/api/shared/${token}/photo"`));
  assert.equal(html.includes('<b>casa'), false);

  // Con cuenta, cada uno guarda su copia donde quiera y solo cambia la suya.
  const luisBook = await bookOf(luis);
  assert.equal((await luis('POST', `/shared/${token}/copy`, { cookbookId: book })).status, 404, 'solo a recetarios propios');
  const copy = (await luis('POST', `/shared/${token}/copy`, { cookbookId: luisBook })).body;
  assert.equal((await luis('PUT', `/recipes/${copy.id}`, { ...recipe, title: 'La mía' })).status, 200);
  assert.equal((await luis('PUT', `/recipes/${id}`, recipe)).status, 404);
  assert.equal((await anon('GET', `/shared/${token}`)).body.title, recipe.title);
  assert.equal((await luis('GET', `/recipes/${copy.id}`)).body.shareToken, null, 'la copia no queda compartida');

  assert.equal((await luis('DELETE', `/recipes/${id}/share`)).status, 404);
  assert.equal((await ana('DELETE', `/recipes/${id}/share`)).status, 200);
  assert.equal((await anon('GET', `/shared/${token}`)).status, 404);
  assert.equal((await fetch(`${base}/r/${token}`)).status, 404);
  assert.notEqual((await ana('POST', `/recipes/${id}/share`)).body.token, token, 'el enlace viejo no revive');
  assert.equal((await luis('GET', `/recipes/${copy.id}`)).status, 200);
});

test('un enlace de la propia app se copia sin leerlo con la IA', async () => {
  const [ana, luis] = await Promise.all(['pro-ana', 'pro-luis'].map(newAccount));
  const recipe = await add(ana, { text: 'Gazpacho' });
  const { token } = (await ana('POST', `/recipes/${recipe.id}/share`)).body;
  const { left } = (await luis('GET', '/me')).body.reads;
  const send = (user, text) => user('POST', '/import', { text });

  const first = (await send(luis, `Gazpacho:\nhttps://recetas.example/r/${token}`)).body;
  assert.equal(first.added, true);
  assert.deepEqual([first.recipe.steps, first.recipe.ingredients], [recipe.steps, recipe.ingredients]);
  assert.notEqual(first.recipe.id, recipe.id);
  // Otra vez, también con la dirección copiada del navegador, no la duplica.
  const again = (await send(luis, `https://recetas.example/#/compartida/${token}`)).body;
  assert.deepEqual([again.recipe.id, again.added], [first.recipe.id, undefined]);
  assert.equal((await send(ana, `${base}/r/${token}`)).body.recipe.id, recipe.id, 'a quien la compartió le abre la suya');
  assert.equal((await luis('GET', '/me')).body.reads.left, left, 'no gasta lecturas');

  await ana('DELETE', `/recipes/${recipe.id}/share`);
  assert.equal((await send(luis, `${base}/r/${token}`)).status, 404, 'si ya no se comparte, tampoco se lee a medias');
});

test('cada enlace se lee una vez y solo los administradores lo vuelven a leer', async () => {
  const boss = await newAdmin('rel-jefa');
  const admin = (...args) => call(boss, ...args);
  const [ana, luis] = await Promise.all(['rel-ana', 'rel-luis'].map(newAccount));
  const url = 'https://blog.example/una-vez';
  const left = async (user) => (await user('GET', '/me')).body.reads.left;
  const mine = await add(ana, { url });
  const edit = { title: 'Mi versión', summary: '', servings: '', prepMinutes: null, cookMinutes: null, totalMinutes: null, ingredients: ['Sal'], steps: ['Sala.'], utensils: [], notes: '' };
  await ana('PUT', `/recipes/${mine.id}`, edit);

  // Otra persona recibe la lectura original sin gastar lecturas, y la edición de Ana sigue igual.
  const before = await left(luis);
  const second = (await luis('POST', '/import', { url })).body;
  assert.deepEqual([second.added, second.recipe.title, second.recipe.steps], [true, mine.title, mine.steps]);
  assert.equal(await left(luis), before);
  assert.equal((await ana('POST', '/import', { url })).body.recipe.title, 'Mi versión', 'quien ya la tiene abre la suya');

  // Aunque se borren todas las copias, el original sigue.
  await ana('DELETE', `/recipes/${mine.id}`);
  await luis('DELETE', `/recipes/${second.recipe.id}`);
  const back = (await ana('POST', '/import', { url })).body.recipe;
  assert.equal(back.title, mine.title);

  // Relectura: Ana la pide y un administrador la acepta, sin gastar lecturas de Ana.
  assert.equal((await ana('POST', `/recipes/${back.id}/reread`)).status, 403);
  assert.equal((await luis('POST', `/recipes/${back.id}/reread-request`)).status, 404);
  await ana('PUT', `/recipes/${back.id}`, edit);
  await ana('POST', `/recipes/${back.id}/reread-request`);
  await ana('POST', `/recipes/${back.id}/reread-request`);
  assert.equal((await ana('GET', `/recipes/${back.id}`)).body.rereadRequested, true);
  assert.equal((await ana('GET', '/requests')).status, 403);
  const [request, ...others] = (await admin('GET', '/requests')).body.reread;
  assert.deepEqual([request.title, request.username, request.sourceUrl, others.length], ['Mi versión', 'rel-ana', url, 0]);
  assert.equal((await admin('GET', '/me')).body.requests, 1);
  assert.equal((await ana('GET', '/me')).body.requests, 0);
  assert.equal((await ana('POST', `/requests/${request.id}`)).status, 403);
  const reads = await left(ana);
  assert.equal((await admin('POST', `/requests/${request.id}`)).status, 200);
  await queue.idle();
  const fresh = (await ana('GET', `/recipes/${back.id}`)).body;
  assert.deepEqual([fresh.title, fresh.rereadRequested], [mine.title, false]);
  assert.equal(await left(ana), reads);
  assert.equal((await admin('POST', `/requests/${request.id}`)).status, 404);

  // Rechazar la quita sin tocar la receta.
  await ana('POST', `/recipes/${back.id}/reread-request`);
  const [again] = (await admin('GET', '/requests')).body.reread;
  assert.equal((await admin('DELETE', `/requests/${again.id}`)).status, 200);
  assert.equal((await ana('GET', `/recipes/${back.id}`)).body.rereadRequested, false);
});

test('los administradores ven todas las recetas y los originales', async () => {
  const boss = await newAdmin('ver-jefa');
  const admin = (...args) => call(boss, ...args);
  const ana = await newAccount('ver-ana');
  const url = 'https://blog.example/de-ana';
  const { id } = await add(ana, { url });
  for (const path of ['/admin/recipes', `/admin/recipes/${id}`, '/admin/originals/1']) assert.equal((await ana('GET', path)).status, 403, path);
  assert.equal((await ana('POST', `/admin/recipes/${id}/reread`)).status, 403);

  const list = async () => (await admin('GET', '/admin/recipes')).body;
  const listed = (await list()).originals.find((r) => r.id === id);
  assert.deepEqual([listed.places, listed.sourceUrl], [[{ addedBy: 'ver-ana', cookbookName: 'Mis recetas', owner: 'ver-ana' }], url]);
  assert.equal((await admin('GET', `/recipes/${id}`)).status, 404, 'no pasa a ser suya');
  assert.equal((await admin('DELETE', `/recipes/${id}`)).status, 404);
  assert.deepEqual((await admin('GET', `/admin/recipes/${id}`)).body.steps, AI_RECIPE.steps);

  const recipe = { title: 'Cambiada', summary: '', servings: '', prepMinutes: null, cookMinutes: null, totalMinutes: null, ingredients: ['Sal'], steps: ['Sala.'], utensils: [], notes: '' };
  await ana('PUT', `/recipes/${id}`, recipe);
  await ana('POST', `/recipes/${id}/reread-request`);
  const { left } = (await ana('GET', '/me')).body.reads;
  assert.equal((await admin('POST', `/admin/recipes/${id}/reread`)).status, 200);
  await queue.idle();
  const after = (await ana('GET', `/recipes/${id}`)).body;
  assert.deepEqual([after.title, after.rereadRequested], [AI_RECIPE.title, false]);
  assert.equal((await ana('GET', '/me')).body.reads.left, left);

  await ana('DELETE', `/recipes/${id}`);
  const original = (await list()).originals.find((o) => o.sourceUrl === url);
  assert.deepEqual([original.places, original.view], [[], 'guardada']);
  assert.equal((await admin('GET', `/admin/originals/${original.id}`)).body.title, AI_RECIPE.title);
  assert.equal((await admin('GET', '/admin/recipes/999999')).status, 404);
});

test('la misma receta en varios recetarios, hasta que alguien la edita', async () => {
  const boss = await newAdmin('mis-jefa');
  const admin = (...args) => call(boss, ...args);
  const [ana, luis] = await Promise.all(['mis-ana', 'mis-luis'].map(newAccount));
  const url = 'https://blog.example/misma';
  const { id } = await add(ana, { url });
  const casa = (await ana('POST', '/cookbooks', { name: 'Casa' })).body.id;
  const copy = (await ana('POST', `/recipes/${id}/copy`, { cookbookId: casa })).body;
  const other = (await luis('POST', '/import', { url })).body.recipe;
  const get = async (user, recipe) => (await user('GET', `/recipes/${recipe}`)).body;
  const listed = async () => (await admin('GET', '/admin/recipes')).body.originals.filter((r) => r.sourceUrl === url);

  let [one, ...rest] = await listed();
  assert.deepEqual([rest.length, one.places.length], [0, 3], 'sale una sola vez');
  assert.deepEqual((await get(ana, id)).alsoIn, ['Casa'], 'sin decir los recetarios de otros');
  assert.equal((await admin('GET', `/admin/recipes/${id}`)).body.places.length, 3);

  // Calcular las calorías en una vale para todas.
  db.setNutrition(id, null);
  await ana('POST', `/recipes/${id}/nutrition-request`);
  const [{ id: request }] = (await admin('GET', '/requests')).body.nutrition.filter((q) => q.recipeId === id);
  await admin('POST', `/nutrition-requests/${request}`);
  assert.equal((await get(luis, other.id)).nutrition.calories, 500);

  // Al editar una, se separa y las demás siguen igual.
  const edit = { title: 'A mi manera', summary: '', servings: '', prepMinutes: null, cookMinutes: null, totalMinutes: null, ingredients: ['Sal'], steps: ['Sala.'], utensils: [], notes: '' };
  await ana('PUT', `/recipes/${copy.id}`, edit);
  assert.equal((await get(ana, id)).title, AI_RECIPE.title);
  assert.deepEqual((await get(ana, copy.id)).alsoIn, []);
  [one, ...rest] = await listed();
  assert.deepEqual([rest.length, one.title, one.places.length, one.versions.map((v) => v.title)], [0, AI_RECIPE.title, 2, ['A mi manera']], 'la editada cuelga de la original');
  const modified = (await admin('GET', '/admin/recipes')).body.modified.filter((r) => r.sourceUrl === url);
  assert.deepEqual(modified.map((r) => [r.id, r.originalTitle, r.places.length]), [[copy.id, AI_RECIPE.title, 1]]);
  assert.equal((await admin('GET', `/admin/recipes/${copy.id}/original`)).body.title, AI_RECIPE.title);
  assert.equal((await ana('GET', `/admin/recipes/${copy.id}/original`)).status, 403);
  assert.deepEqual((await admin('GET', `/admin/recipes/${id}`)).body.versions.map((v) => v.id), [copy.id]);

  // Releer cambia las que nadie ha tocado, y respeta la editada.
  db.setNutrition(id, null);
  await admin('POST', `/admin/recipes/${id}/reread`);
  await queue.idle();
  assert.equal((await get(luis, other.id)).same, (await get(ana, id)).same);
  assert.notEqual((await get(luis, other.id)).nutrition, null);
  assert.equal((await get(ana, copy.id)).title, 'A mi manera');
  // Releer la editada la vuelve a unir a las demás.
  await admin('POST', `/admin/recipes/${copy.id}/reread`);
  await queue.idle();
  [one, ...rest] = await listed();
  assert.deepEqual([rest.length, one.places.length], [0, 3]);

  // Borrar una no borra las otras.
  await ana('DELETE', `/recipes/${id}`);
  assert.equal((await get(luis, other.id)).title, AI_RECIPE.title);
});

test('volver de una versión editada a la original', async () => {
  const [ana, luis] = await Promise.all(['vol-ana', 'vol-luis'].map(newAccount));
  const book = (await ana('GET', '/me')).body.cookbooks[0].id;
  const edit = (title) => ({ title, summary: '', servings: '', prepMinutes: null, cookMinutes: null, totalMinutes: null, ingredients: ['Sal'], steps: ['Sala.'], utensils: [], notes: '' });
  const get = async (id) => (await ana('GET', `/recipes/${id}`)).body;
  // Escrita a mano: se guarda como estaba antes del primer cambio, aunque se edite varias veces.
  const { id } = (await ana('POST', `/cookbooks/${book}/recipes`, edit('Primera'))).body;
  assert.equal((await get(id)).originalTitle, null);
  assert.equal((await ana('POST', `/recipes/${id}/restore`)).status, 400, 'sin editar no hay a qué volver');
  await ana('PUT', `/recipes/${id}`, edit('Segunda'));
  await ana('PUT', `/recipes/${id}`, edit('Tercera'));
  assert.equal((await get(id)).originalTitle, 'Primera');
  assert.equal((await ana('GET', `/recipes/${id}/original`)).body.title, 'Primera');
  assert.equal((await luis('GET', `/recipes/${id}/original`)).status, 404);
  const kept = db.everyRecipe().originals.find((r) => r.title === 'Primera');
  assert.deepEqual([kept.id, kept.view, kept.versions.length], [id, 'original', 1], 'la original sigue en la lista');
  // Quien la recibe por un enlace no ve lo que decía antes de editarla.
  const { token } = (await ana('POST', `/recipes/${id}/share`)).body;
  const luisBook = (await luis('GET', '/me')).body.cookbooks[0].id;
  const received = (await luis('POST', `/shared/${token}/copy`, { cookbookId: luisBook })).body;
  assert.equal((await luis('GET', `/recipes/${received.id}`)).body.originalTitle, null);
  assert.equal((await luis('GET', `/recipes/${received.id}/original`)).status, 404);
  assert.equal((await luis('POST', `/recipes/${id}/restore`)).status, 404);
  assert.equal((await ana('POST', `/recipes/${id}/restore`)).status, 200);
  const back = await get(id);
  assert.deepEqual([back.title, back.originalTitle, back.edited], ['Primera', null, undefined]);

  // De un enlace: vuelve a ser la misma que la de los demás, con lo último que se haya leído.
  const url = 'https://blog.example/volver';
  const mine = await add(ana, { url });
  const theirs = (await luis('POST', '/import', { url })).body.recipe;
  await ana('PUT', `/recipes/${mine.id}`, edit('Mía'));
  db.rereadRecipe(theirs.id, { ...AI_RECIPE, title: 'Releída' });
  assert.equal((await get(mine.id)).title, 'Mía');
  await ana('POST', `/recipes/${mine.id}/restore`);
  const restored = await get(mine.id);
  assert.deepEqual([restored.title, restored.same], ['Releída', db.anyRecipe(theirs.id).same]);
});

test('la miniatura es la imagen donde se ve la comida', async () => {
  const own = openDb(':memory:');
  const userId = own.createUser('ana', 'x');
  const target = { userId, cookbookId: own.personalCookbook(userId).id };
  const image = (n) => ({ mediaType: 'image/jpeg', data: Buffer.from([0xff, 0xd8, 0xff, n]).toString('base64') });
  let photo;
  let seen;
  const video = { title: 'Pollo', description: 'pollo', comments: [], subtitles: '', transcript: '', frames: [image(1), image(2)], image: 'https://i.example/caduca.jpg' };
  const make = (fetchImage) => createImporter({
    db: own, fetchPage: async () => { throw new UserError(422, 'no'); }, readVideo: async () => video, fetchImage,
    extract: async ({ images }) => { seen = images.length; return { ...AI_RECIPE, photo }; },
  });
  const stored = (r) => Buffer.from(own.photo(r.image.slice(12, 76))).toString('base64');
  const { importRecipe, readLink } = make(async () => image(9));

  photo = { image: 3, x: 48.6, y: 130 };
  const chosen = await readLink('https://youtu.be/uno');
  assert.equal(seen, 3, 'la portada y los fotogramas');
  assert.match(chosen.image, /^\/api\/photos\/[0-9a-f]{64}#foco=49,100$/);
  assert.equal(stored(chosen), image(2).data);
  assert.equal('photo' in chosen, false);
  for (photo of [null, { image: 7, x: 1, y: 1 }]) assert.equal(stored(await readLink('https://youtu.be/dos')), image(9).data, 'si no se ve comida, la portada');
  assert.equal((await make(async () => null).readLink('https://youtu.be/tres')).image, video.image);

  photo = { image: 1, x: 50, y: 50 };
  assert.equal(stored(await importRecipe({ images: [image(5)] }, target)), image(5).data, 'también con fotos compartidas');
  photo = null;
  assert.equal((await importRecipe({ images: [image(6)] }, target)).image, null);
});

test('las fotos elegidas no se borran al arrancar mientras se usen', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fotos-'));
  try {
    const file = join(dir, 'x.sqlite');
    let own = openDb(file);
    const userId = own.createUser('ana', 'x');
    const [used, original, unused] = ['a', 'b', 'c'].map((t) => own.addPhoto(Buffer.from(t)));
    own.addRecipe({ ...AI_RECIPE, image: `${used}#foco=10,20` }, { userId, cookbookId: own.personalCookbook(userId).id });
    own.saveOriginal('https://a.example/', { ...AI_RECIPE, image: `${original}#foco=1,2` });
    own.close();
    own = openDb(file);
    assert.deepEqual([used, original, unused].map((p) => Boolean(own.photo(p.slice(12)))), [true, true, false]);
    own.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('traducir una receta al idioma de cada usuario', async () => {
  const [ana, luis] = await Promise.all(['idi-ana', 'idi-luis'].map(newAccount));
  const me = async (user) => (await user('GET', '/me')).body;
  const get = async (user, id) => (await user('GET', `/recipes/${id}`)).body;
  assert.equal((await me(ana)).user.language, 'es');
  const book = (await me(ana)).cookbooks[0].id;
  const text = (title) => ({ title, summary: '', servings: '', prepMinutes: null, cookMinutes: null, totalMinutes: null, ingredients: ['Tomato'], steps: ['Blend.'], utensils: [], notes: '' });
  const { id } = (await ana('POST', `/cookbooks/${book}/recipes`, { ...text('Soup'), language: 'en' })).body;
  let mine = await get(ana, id);
  assert.deepEqual([mine.language, mine.translation], ['en', null]);

  const { left } = (await me(ana)).reads;
  assert.equal((await luis('POST', `/recipes/${id}/translate`)).status, 404);
  assert.equal((await ana('POST', `/recipes/${id}/translate`)).status, 200);
  mine = await get(ana, id);
  assert.deepEqual([mine.title, mine.translation.title, mine.translation.steps], ['Soup', 'Soup (es)', ['Blend. (es)']], 'la original no cambia');
  assert.equal((await me(ana)).reads.left, left - 1);
  const list = async (query) => (await ana('GET', `/cookbooks/${book}/recipes?q=${query}`)).body.map((r) => r.title);
  assert.deepEqual([await list('tomato'), await list('traducido')], [['Soup (es)'], ['Soup (es)']], 'se encuentra en los dos idiomas');

  // Quien tiene la misma receta aprovecha la traducción sin volver a hacerla.
  const { token } = (await ana('POST', `/recipes/${id}/share`)).body;
  const copy = (await luis('POST', `/shared/${token}/copy`, { cookbookId: (await me(luis)).cookbooks[0].id })).body;
  assert.equal((await get(luis, copy.id)).translation.title, 'Soup (es)');
  const done = translations.length;
  await luis('POST', `/recipes/${copy.id}/translate`);
  assert.equal(translations.length, done);

  // Cada uno con su idioma.
  assert.equal((await luis('POST', '/me/language', { language: 'klingon' })).status, 400);
  await luis('POST', '/me/language', { language: 'en' });
  assert.equal((await get(luis, copy.id)).translation, null);
  assert.equal((await luis('POST', `/recipes/${copy.id}/translate`)).status, 400, 'ya está en inglés');
  await luis('POST', '/me/language', { language: 'fr' });
  await luis('POST', `/recipes/${copy.id}/translate`);
  assert.equal((await get(luis, copy.id)).translation.title, 'Soup (fr)');
  assert.equal((await get(ana, id)).translation.title, 'Soup (es)');

  // Al cambiar la receta, la traducción vieja ya no vale; al editar la traducción, queda en ese idioma.
  await ana('PUT', `/recipes/${id}`, text('Cold soup'));
  mine = await get(ana, id);
  assert.deepEqual([mine.language, mine.translation], ['en', null]);
  await ana('PUT', `/recipes/${id}`, { ...text('Sopa fría'), language: 'es' });
  mine = await get(ana, id);
  assert.deepEqual([mine.language, mine.translation, mine.originalTitle], ['es', null, 'Soup']);
  await ana('POST', `/recipes/${id}/restore`);
  assert.equal((await get(ana, id)).translation.title, 'Soup (es)', 'al volver a la original vuelve su traducción');
});

test('los administradores deciden qué recetas se traducen al español', async () => {
  const boss = await newAdmin('tra-jefa');
  const admin = (...args) => call(boss, ...args);
  const ana = await newAccount('tra-ana');
  const book = (await ana('GET', '/me')).body.cookbooks[0].id;
  const make = async (title, language) => (await ana('POST', `/cookbooks/${book}/recipes`, { title, language, summary: '', servings: '', prepMinutes: null, cookMinutes: null, totalMinutes: null, ingredients: ['x'], steps: ['y'], utensils: [], notes: '' })).body.id;
  const english = await make('Tra bread', 'en');
  const french = await make('Tra pain', 'fr');
  await make('Tra pan', 'es');
  const casa = (await ana('POST', '/cookbooks', { name: 'Tra' })).body.id;
  await ana('POST', `/recipes/${english}/copy`, { cookbookId: casa });
  const pending = async () => (await admin('GET', '/admin/translations')).body.filter((r) => r.title.startsWith('Tra ')).map((r) => [r.title, r.language]);
  assert.deepEqual((await pending()).sort(), [['Tra bread', 'en'], ['Tra pain', 'fr']], 'las copias salen una vez');
  assert.equal((await ana('GET', '/me')).body.pendingTranslations, 0);
  assert.ok((await admin('GET', '/me')).body.pendingTranslations >= 2);
  assert.equal((await ana('GET', '/admin/translations')).status, 403);
  for (const method of ['POST', 'DELETE']) assert.equal((await ana(method, `/admin/recipes/${english}/translate`)).status, 403);

  const { left } = (await ana('GET', '/me')).body.reads;
  assert.equal((await admin('POST', `/admin/recipes/${english}/translate`)).status, 200);
  assert.equal((await ana('GET', `/recipes/${english}`)).body.translation.title, 'Tra bread (es)');
  assert.equal((await ana('GET', '/me')).body.reads.left, left);
  assert.deepEqual(await pending(), [['Tra pain', 'fr']]);
  assert.equal((await admin('DELETE', `/admin/recipes/${french}/translate`)).status, 200);
  assert.deepEqual(await pending(), []);
  assert.equal((await ana('POST', `/recipes/${french}/translate`)).status, 200, 'quien la tiene aún puede traducirla');
});

test('descubrir: lo leído se publica avisando, y lo propio si se quiere', async () => {
  const boss = await newAdmin('des-jefa');
  const admin = (...args) => call(boss, ...args);
  const [ana, luis] = await Promise.all(['des-ana', 'des-luis'].map(newAccount));
  const bookOf = async (user) => (await user('GET', '/me')).body.cookbooks[0].id;
  const see = async (user, query = '') => (await user('GET', `/discover${query}`)).body;
  const byUrl = async (user, url) => { for (const { id } of (await see(user)).recipes) { const r = (await user('GET', `/discover/${id}`)).body; if (r.sourceUrl === url) return r; } return null; };
  assert.equal((await call('', 'GET', '/discover')).status, 401);

  // Sin haber avisado no se publica nada.
  const [quiet, url] = ['https://blog.example/des-callada', 'https://blog.example/des-publica'];
  await add(ana, { url: quiet });
  assert.equal(await byUrl(luis, quiet), null);
  const mine = await add(ana, { url, publish: true });
  const seen = await byUrl(luis, url);
  assert.equal(seen.title, AI_RECIPE.title);
  assert.deepEqual([seen.author, seen.mine, 'recipeId' in seen, 'same' in seen], [null, null, false, false], 'no se dice quién la leyó');
  // Las modificaciones de Ana no salen, y borrarla no la quita.
  const edit = (title) => ({ title, summary: '', servings: '', prepMinutes: null, cookMinutes: null, totalMinutes: null, ingredients: ['Azafrán'], steps: ['Sala.'], utensils: [], notes: '' });
  await ana('PUT', `/recipes/${mine.id}`, edit('Secreta'));
  await ana('DELETE', `/recipes/${mine.id}`);
  assert.equal((await luis('GET', `/discover/${seen.id}`)).body.title, AI_RECIPE.title);
  // Guardarla no gasta lecturas, y no se repite.
  const book = await bookOf(luis);
  const { left } = (await luis('GET', '/me')).body.reads;
  const copy = (await luis('POST', `/discover/${seen.id}/copy`, { cookbookId: book })).body;
  assert.equal((await luis('POST', `/discover/${seen.id}/copy`, { cookbookId: book })).status, 409);
  assert.equal((await luis('POST', `/discover/${seen.id}/copy`, { cookbookId: await bookOf(ana) })).status, 404);
  assert.equal((await luis('GET', '/me')).body.reads.left, left);
  assert.equal((await luis('GET', `/discover/${seen.id}`)).body.mine.id, copy.id);

  // La escrita a mano es privada hasta que se publica.
  const own = (await ana('POST', `/cookbooks/${await bookOf(ana)}/recipes`, edit('Arroz des-ana'))).body;
  assert.deepEqual((await see(luis, '?q=des-ana')).recipes, []);
  assert.deepEqual((({ canPublish, published }) => [canPublish, published])((await ana('GET', `/recipes/${own.id}`)).body), [true, false]);
  assert.equal((await luis('POST', `/recipes/${own.id}/publish`)).status, 404);
  assert.equal((await luis('POST', `/recipes/${copy.id}/publish`)).status, 403, 'lo leído de un enlace ya sale por el enlace');
  assert.equal((await ana('POST', `/recipes/${own.id}/publish`)).status, 200);
  const [card] = (await see(luis, '?q=azafran%20des-ana')).recipes;
  assert.deepEqual([card.title, card.author, card.modified], ['Arroz des-ana', 'des-ana', false]);
  const saved = (await luis('POST', `/discover/${card.id}/copy`, { cookbookId: book })).body;
  assert.equal((await luis('POST', `/discover/${card.id}/copy`, { cookbookId: book })).status, 409);
  assert.equal((await luis('POST', `/recipes/${saved.id}/publish`)).status, 403, 'la copia de lo de otro no se publica como propia');
  assert.equal((await luis('PUT', `/recipes/${saved.id}`, edit('De Luis'))).status, 200);
  assert.equal((await luis('POST', `/recipes/${saved.id}/publish`)).status, 200);
  const credit = async (query) => (({ author, modified, origin, createdBy }) => [author, modified, origin, createdBy])((await see(ana, `?q=${query}`)).recipes[0]);
  assert.deepEqual(await credit('de%20luis'), ['des-luis', true, undefined, undefined]);
  await ana('PUT', `/recipes/${own.id}`, edit('Arroz des-ana'));
  assert.deepEqual(await credit('arroz%20des-ana'), ['des-ana', false, undefined, undefined], 'corregir la propia no la hace modificada');
  // Lo que la IA lee de un texto no es de nadie, hasta que alguien lo cambia.
  const typed = await add(ana, { text: 'receta pegada', publish: true });
  const readId = (await see(luis)).recipes[0].id;
  assert.deepEqual((({ author, origin }) => [author, origin])((await luis('GET', `/discover/${readId}`)).body), [null, 'texto']);
  await ana('PUT', `/recipes/${typed.id}`, edit('Pegada y cambiada'));
  assert.deepEqual(await credit('pegada'), ['des-ana', true, 'texto', undefined]);
  assert.equal((await ana('GET', `/recipes/${own.id}`)).body.title, 'Arroz des-ana');
  await ana('DELETE', `/recipes/${own.id}/publish`);
  assert.deepEqual((await see(luis, '?q=azafran%20des-ana')).recipes, []);
  assert.equal((await luis('GET', `/discover/${card.id}`)).status, 404);

  // Un administrador puede ocultarla, y no se vuelve a publicar.
  await ana('POST', `/recipes/${own.id}/publish`);
  const [again] = (await see(admin, '?q=azafran%20des-ana')).recipes;
  assert.equal((await ana('POST', `/discover/${again.id}/hide`)).status, 403);
  await admin('POST', `/discover/${again.id}/hide`);
  assert.equal((await luis('GET', `/discover/${again.id}`)).status, 404);
  assert.equal((await see(admin, '?q=azafran%20des-ana')).recipes[0].hidden, true);
  await ana('DELETE', `/recipes/${own.id}/publish`);
  assert.equal((await ana('POST', `/recipes/${own.id}/publish`)).status, 403);
  await admin('DELETE', `/discover/${again.id}/hide`);
  assert.equal((await luis('GET', `/discover/${again.id}`)).status, 200);

  // Las leídas antes esperan a que un administrador las publique.
  assert.ok((await see(admin)).waiting > 0);
  assert.equal((await see(ana)).waiting, 0);
  assert.equal((await ana('POST', '/admin/discover')).status, 403);
  await admin('POST', '/admin/discover');
  assert.equal((await see(admin)).waiting, 0);
  assert.equal((await byUrl(luis, quiet)).title, AI_RECIPE.title);
});

test('los ingredientes se juntan y se suman para la compra', () => {
  const read = (line) => { const { amount, unit, key } = readIngredient(line); return [amount, unit, key]; };
  for (const [a, b] of [['2 tomates', 'Un tomate maduro'], ['1/2 cebolla, picada', 'media cebolla grande'], ['Sal al gusto', 'una pizca de sal (para la salsa)'], ['1 nuez', '3 nueces'], ['Hojas de laurel', '2 hojas de laurel'], ['2 cdas. de aceite de oliva', '1 cucharada sopera de aceite de oliva virgen extra']]) {
    assert.equal(read(a)[2], read(b)[2], `${a} = ${b}`);
  }
  assert.notEqual(read('tomate triturado')[2], read('tomate')[2]);
  assert.notEqual(read('Sal, pimienta y aceite')[2], read('sal')[2], 'no se pierde lo que va detrás de una coma');
  assert.deepEqual([read('1 y 1/2 kg de harina'), read('1.000 g de harina'), read('1½ tazas de harina'), read('2-3 huevos'), read('2 limones'), read('Unos 200 g de queso')].map(([n, unit]) => [n, unit]),
    [[1500, 'g'], [1000, 'g'], [1.5, 'taza'], [3, ''], [2, ''], [200, 'g']]);
  const dish = (id, title, ingredients, done = []) => ({ id, title, ingredients, bought: ingredients.map((i) => done.includes(i)) });
  const list = shoppingList([
    dish(1, 'Tortilla', ['600 g de patatas', '6 huevos', 'Para servir:', 'Agua', '2 latas de 400 g de tomate', 'Sal'], ['Sal']),
    dish(2, 'Guiso', ['0,6 kg de patata', '2 patatas', '1 huevo', '1 lata de 200 g de tomate', 'Aceite', '2 cucharadas de aceite', '1 pizca de sal']),
  ]);
  assert.deepEqual(list.map((i) => [i.name, i.amount, i.bought]), [
    ['Aceite', '2 cucharadas + un poco más', false], ['Huevo', '7', false], ['Patata', '1,2 kg + 2 uds.', false],
    ['Sal', '', true], ['Sal', '', false], ['Tomate', '2 latas de 400 g + 1 lata de 200 g', false],
  ]);
  assert.deepEqual([list[2].dishes, list[2].lines], [['Tortilla', 'Guiso'], [[1, 0], [2, 0], [2, 1]]]);
});

test('lista de la compra del calendario', async () => {
  const [ana, luis, otro] = await Promise.all(['compra-ana', 'compra-luis', 'compra-otro'].map(newAccount));
  const casa = (await ana('POST', '/calendars', { name: 'Casa' })).body;
  const path = `/calendars/${casa.id}`;
  await ana('POST', `${path}/members`, { username: 'compra-luis' });
  const book = (await ana('GET', '/me')).body.cookbooks[0].id;
  const recipe = (title, ingredients) => ({ title, summary: '', servings: '', prepMinutes: null, cookMinutes: null, totalMinutes: null, ingredients, steps: ['Hazlo.'], utensils: [], notes: '' });
  const create = async (...args) => (await ana('POST', `/cookbooks/${book}/recipes`, recipe(...args))).body.id;
  const [tortilla, guiso] = [await create('Tortilla', ['6 huevos', '500 g de patatas']), await create('Guiso', ['1 kg de patatas'])];
  const plan = (day, what) => ana('POST', `${path}/entries`, { day, mealId: casa.meals[0].id, ...what });
  await plan('2026-12-21', { recipeId: tortilla });
  await plan('2026-12-22', { recipeId: tortilla });
  await plan('2026-12-22', { title: 'Sobras' });
  const url = (from, to) => `${path}/shopping?from=${from}&to=${to}`;
  const week = url('2026-12-21', '2026-12-27');
  const see = async (user, where = week) => (await user('GET', where)).body;
  const short = ({ items }) => items.map((i) => [i.name, i.amount, i.bought]);

  assert.equal((await otro('GET', week)).status, 404);
  for (const bad of [`${path}/shopping`, url('2026-12-22', '2026-12-21'), url('2026-01-01', '2026-12-31')]) assert.equal((await ana('GET', bad)).status, 400, bad);
  const first = await see(luis);
  assert.deepEqual([short(first), first.without, first.dishCount], [[['Huevos', '12', false], ['Patatas', '1 kg', false]], ['Sobras'], 2]);
  assert.deepEqual(short(await see(ana, url('2026-12-21', '2026-12-21'))), [['Huevos', '6', false], ['Patatas', '500 g', false]]);

  // Lo que marca uno lo ven los demás. Una receta nueva solo añade lo suyo.
  const potatoes = first.items[1].lines;
  assert.equal((await otro('PUT', `${path}/shopping`, { lines: potatoes, bought: true })).status, 404);
  assert.equal((await luis('PUT', `${path}/shopping`, { lines: potatoes, bought: true })).status, 200);
  await plan('2026-12-23', { recipeId: guiso });
  assert.deepEqual(short(await see(ana)), [['Huevos', '12', false], ['Patatas', '1 kg', true], ['Patatas', '1 kg', false]]);
  await ana('PUT', `${path}/shopping`, { lines: potatoes, bought: false });
  assert.deepEqual(short(await see(luis)), [['Huevos', '12', false], ['Patatas', '2 kg', false]]);
  // Los platos de otro calendario no se pueden marcar desde este.
  const mio = (await otro('POST', '/calendars', { name: 'Mío' })).body;
  assert.equal((await otro('PUT', `/calendars/${mio.id}/shopping`, { lines: potatoes, bought: true })).status, 404);

  // Lo añadido a mano sale en cualquier fecha.
  assert.equal((await luis('POST', `${path}/extras`, { text: ' ' })).status, 400);
  const { id } = (await luis('POST', `${path}/extras`, { text: 'Servilletas' })).body;
  await ana('PUT', `${path}/extras/${id}`, { bought: true });
  assert.deepEqual((await see(luis, url('2027-01-01', '2027-01-02'))).extras, [{ id, text: 'Servilletas', bought: true }]);
  assert.equal((await otro('DELETE', `/calendars/${mio.id}/extras/${id}`)).status, 404);
  assert.equal((await luis('DELETE', `${path}/extras/${id}`)).status, 200);
  assert.deepEqual((await see(ana)).extras, []);
  assert.equal((await ana('DELETE', path)).status, 200);
});

test('descubrir va por páginas', () => {
  const own = openDb(':memory:');
  for (let i = 1; i <= 5; i++) own.saveOriginal(`https://a.example/${i}`, { ...AI_RECIPE, title: `R${i}` });
  own.publishOriginals();
  const page = (before) => own.discover({ before, limit: 2 });
  const titles = (list) => list.map((r) => r.title);
  const first = page(null);
  const second = page(first.at(-1).id);
  assert.deepEqual([titles(first), titles(second), titles(page(second.at(-1).id))], [['R5', 'R4'], ['R3', 'R2'], ['R1']]);
});
