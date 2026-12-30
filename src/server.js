import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { readdirSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { createAuth, normalizeUsername } from './auth.js';
import { REACTIONS } from './calendars.js';
import { shoppingList } from './shopping.js';
import { UserError } from './errors.js';
import { imageType } from './fetch-page.js';
import { sharedLink } from './import.js';
import { LANGUAGES, baseLanguage } from './languages.js';
import { EditedNutrition, editNutrition } from './nutrition.js';
import { createUpdates } from './updates.js';
import { UTENSILS } from './utensils.js';

const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const FILES = new Set(readdirSync(PUBLIC));
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
};
const MAX_BODY = 20 * 1024 * 1024;

const Credentials = z.object({ username: z.string().max(100), password: z.string().max(200) });
const Signup = Credentials.extend({ code: z.string().max(200) });
const NewUsername = z.object({ username: z.string().max(100) });
const NewPassword = z.object({ current: z.string().max(200), next: z.string().max(200) });
const UpdateAction = z.object({ action: z.enum(['check', 'install']), branch: z.string().max(200).optional() });
const NewCookbook = z.object({ name: z.string().trim().min(1).max(60) });
const NewMember = z.object({ username: z.string().max(100) });
const Minutes = z.number().int().min(1).max(100_000).nullable();
const Text = (max) => z.string().trim().max(max);
const Optional = (max) => Text(max).nullable().transform((text) => text || null);
const Lines = (max) => z.array(Text(2000)).max(max).transform((lines) => lines.filter(Boolean));
const EditedRecipe = z.object({
  title: Text(200).min(1),
  summary: Optional(2000),
  servings: Optional(200),
  prepMinutes: Minutes,
  cookMinutes: Minutes,
  totalMinutes: Minutes,
  ingredients: Lines(200),
  steps: Lines(200),
  utensils: z.array(z.enum(UTENSILS)).max(UTENSILS.length),
  notes: Optional(10_000),
  nutrition: EditedNutrition.nullish(),
  // Al editar una traducción, la receta pasa a estar en ese idioma.
  language: z.enum(Object.keys(LANGUAGES)).optional(),
  // Sin foto se queda la que hubiera; null la quita.
  photo: z.base64().max(4_000_000).regex(/^\/9j\//).nullish(),
});
const Language = z.object({ language: z.enum(Object.keys(LANGUAGES)) });
const Day = z.iso.date();
const EditedCalendar = z.object({
  name: Text(60).min(1),
  meals: z.array(z.object({ id: z.number().int().optional(), name: Text(30).min(1) })).min(1).max(10),
});
const NewEntry = z.object({ day: Day, mealId: z.number().int(), recipeId: z.number().int().optional(), title: Text(200).optional() });
const Role = z.object({ isAdmin: z.boolean() });
const Reaction = z.object({ reaction: z.enum(REACTIONS).nullable() });
const Bought = z.object({ bought: z.boolean() });
const BoughtLines = Bought.extend({ lines: z.array(z.tuple([z.int(), z.int().min(0)])).min(1).max(2000) });
const NewExtra = z.object({ text: Text(200).min(1) });
const MAX_SHOPPING_DAYS = 92;
const NOT_LISTED = 'Ya no está en la lista.';
const BAD_RECIPE = 'Revisa la receta: hace falta un nombre, y hay algún dato no válido o demasiado largo.';
const Limit = z.number().int().min(0).max(100_000);
const DefaultReads = z.object({ limit: Limit });
const UserReads = z.object({ limit: Limit.nullable(), extra: Limit });
const BAD_LIMIT = 'Escribe un número entero, de 0 en adelante.';
const Copy = z.object({ cookbookId: z.int() });
const ImportBody = z.object({
  cookbookId: z.int().optional(),
  title: z.string().optional(),
  text: z.string().optional(),
  url: z.string().optional(),
  publish: z.boolean().optional(), // Solo si se le ha avisado de que saldrá en Descubrir.
  images: z
    .array(z.object({ mediaType: z.enum(['image/jpeg', 'image/png', 'image/webp']), data: z.base64() }))
    .max(5)
    .optional(),
});

export function createApp({ db, queue, estimateNutrition, translate, updates = createUpdates() }) {
  const auth = createAuth({ db });

  const cookieToken = (req) => /(?:^|;\s*)sesion=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
  function setCookie(req, res, token, maxAge) {
    const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
    res.setHeader('set-cookie', `sesion=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`);
  }

  function requireCookbook(id, user) {
    const cookbook = db.cookbook(Number(id), user.id);
    if (!cookbook) throw new UserError(404, 'No encuentro ese recetario.');
    return cookbook;
  }
  function requireSharedOwner(id, user) {
    const cookbook = requireCookbook(id, user);
    if (cookbook.ownerId !== user.id) throw new UserError(403, 'Solo puede hacerlo quien creó el recetario.');
    if (cookbook.personal) throw new UserError(400, 'Tu recetario personal es privado. Crea otro para compartir.');
    return cookbook;
  }
  function requireRecipe(id, user) {
    const recipe = db.recipe(Number(id), user.id);
    if (!recipe) throw new UserError(404, 'No encuentro esa receta.');
    return recipe;
  }

  function requireJob(id, user) {
    const job = db.job(Number(id));
    if (job?.userId !== user.id) throw new UserError(404, 'Ya no está en la cola.');
    return job;
  }
  const publicJob = ({ id, cookbookId, recipeId, title, image, status, error }) => ({ id, cookbookId, recipeId, title, image, status, error });

  // En un recetario compartido, cada receta la cambia quien la añadió o quien creó el recetario.
  const inCookbooks = (recipe, user) => Boolean(db.cookbook(recipe.cookbookId, user.id));
  const canEdit = (recipe, user) => inCookbooks(recipe, user) && [recipe.addedById, recipe.cookbookOwnerId].includes(user.id);
  function requireEditable(id, user) {
    const recipe = requireRecipe(id, user);
    if (!canEdit(recipe, user)) throw new UserError(403, 'Solo puede cambiarla quien la añadió o quien creó el recetario.');
    return recipe;
  }

  function requireCalendar(id, user) {
    const calendar = db.calendar(Number(id), user.id);
    if (!calendar) throw new UserError(404, 'No encuentro ese calendario.');
    return calendar;
  }
  function requireCalendarOwner(id, user) {
    const calendar = requireCalendar(id, user);
    if (calendar.ownerId !== user.id) throw new UserError(403, 'Solo puede hacerlo quien creó el calendario.');
    return calendar;
  }

  function requireCalendarAdmin(id, user) {
    const calendar = requireCalendar(id, user);
    if (!calendar.canManage) throw new UserError(403, 'Solo pueden hacerlo los administradores del calendario.');
    return calendar;
  }

  // La misma receta, o una copia sin cambios, en ese recetario.
  function existingCopy(cookbookId, recipe) {
    if (recipe.cookbookId === cookbookId) return recipe;
    const content = (r) => JSON.stringify([r.title, r.ingredients, r.steps]);
    return (recipe.sourceUrl && db.findByUrl(cookbookId, recipe.sourceUrl))
      || db.recipes(cookbookId).find((r) => content(r) === content(recipe));
  }
  function copyTo(cookbookId, recipe, user) {
    const cookbook = requireCookbook(cookbookId, user);
    if (existingCopy(cookbook.id, recipe)) throw new UserError(409, `La receta ya está en «${cookbook.name}».`);
    return db.copyRecipe(recipe.id, cookbook.id, user.id);
  }

  function requireLinked(id, user) {
    const recipe = requireEditable(id, user);
    if (!recipe.sourceUrl) throw new UserError(400, NO_LINK);
    return recipe;
  }
  // Cada uno publica lo suyo. Lo leído de un enlace, si no se ha modificado, ya sale por el enlace.
  // La copia de una receta de otra persona, tampoco hasta que se modifica. Lo ya publicado se puede quitar siempre.
  const canPublish = (recipe, user) => recipe.addedById === user.id && canEdit(recipe, user)
    && (Boolean(recipe.edited) || (!recipe.sourceUrl && (recipe.createdBy ?? user.id) === user.id) || Boolean(db.publication(recipe.id)));
  function requirePublishable(id, user) {
    const recipe = requireRecipe(id, user);
    if (!canPublish(recipe, user)) throw new UserError(403, 'Solo puedes publicar las recetas que has añadido tú.');
    return recipe;
  }
  function requireDiscovered(id, user) {
    const recipe = db.discovered(Number(id));
    if (!recipe || (recipe.hidden && !user.isAdmin)) throw new UserError(404, 'Esta receta ya no está en Descubrir.');
    return recipe;
  }
  const calculating = new Set(); // Cuentas con un cálculo en marcha: uno cada vez.
  function requireIngredients(recipe) {
    if (!recipe.ingredients.length) throw new UserError(400, 'Añade antes los ingredientes.');
  }
  async function calculate(recipe, user) {
    requireIngredients(recipe);
    if (calculating.has(user.id)) throw new UserError(429, 'Ya se está calculando otra receta. Espera un momento.');
    calculating.add(user.id);
    try {
      const nutrition = await estimateNutrition(recipe);
      db.countRead(user.id);
      // Mientras tanto pueden haberla cambiado o borrado.
      const { same } = requireAny(db.anyRecipe(recipe.id));
      if (same !== recipe.same) throw new UserError(409, 'La receta ha cambiado mientras se calculaba. Inténtalo otra vez.');
      db.setNutrition(recipe.id, nutrition);
      db.attendNutrition(recipe.id);
    } finally {
      calculating.delete(user.id);
    }
  }
  function requireNutritionRequest(id) {
    const request = db.nutritionRequests().find((q) => q.id === Number(id));
    if (!request) throw new UserError(404, 'Esa petición ya no está.');
    return request;
  }
  function requireAny(recipe) {
    if (!recipe) throw new UserError(404, 'No encuentro esa receta.');
    return recipe;
  }
  function reread({ id, cookbookId, title, image }, userId, payload) {
    if (db.jobs(userId).some((j) => j.recipeId === id && j.status !== 'failed')) return;
    queue.add({ userId, cookbookId, recipeId: id, title, image, payload });
  }

  function requireAdmin(user) {
    if (!user.isAdmin) throw new UserError(403, 'Solo puede hacerlo un administrador.');
  }

  const entryTitle = (user) => (entry) => {
    const recipe = entry.recipeId && db.anyRecipe(entry.recipeId);
    return recipe ? { ...entry, title: withTitle(user)(recipe).title } : entry;
  };

  const photoId = (image) => /^\/api\/photos\/([0-9a-f]{64})(?:#|$)/.exec(image ?? '')?.[1];
  function sendPhoto(res, id) {
    const data = id && db.photo(id);
    if (!data) throw new UserError(404, 'No encontrado.');
    res.writeHead(200, { 'content-type': imageType(Buffer.from(data)) ?? 'image/jpeg', 'cache-control': 'private, max-age=31536000, immutable' });
    res.end(data);
  }

  const translating = new Set(); // Cuentas con una traducción en marcha: una cada vez.
  // La traducción guardada al idioma de quien la ve, si la receta está en otro.
  const translationFor = (recipe, user) => (needsTranslation(recipe, user) ? db.translation(recipe, user.language) : null);
  const needsTranslation = (recipe, user) => ![null, user.language].includes(baseLanguage(recipe.language));
  const withTitle = (user) => (recipe) => ({ ...recipe, title: translationFor(recipe, user)?.title ?? recipe.title });

  // Lo que enseñan las listas: ni los pasos ni los ingredientes, que con muchas recetas tardarían en bajar al móvil.
  const brief = (user) => (recipe) => {
    const { id, title, image, totalMinutes, ingredients, utensils, same, addedBy } = withTitle(user)(recipe);
    return { id, title, image, totalMinutes, ingredients: ingredients.length, utensils, same, addedBy };
  };

  async function translateTo(recipe, language, user) {
    if (translating.has(user.id)) throw new UserError(429, 'Ya se está traduciendo otra receta. Espera un momento.');
    db.requireReads(user.id);
    translating.add(user.id);
    try {
      const translated = await translate(recipe, language);
      db.countRead(user.id);
      db.saveTranslation(recipe, language, translated);
    } finally {
      translating.delete(user.id);
    }
  }

  function requireShared(token) {
    const recipe = db.sharedRecipe(token);
    if (!recipe) throw new UserError(404, 'Este enlace ya no funciona. Pide otro a quien te lo envió.');
    return recipe;
  }
  // Lo que se ve sin cuenta: la receta, sin decir de quién es ni en qué recetario está.
  function publicRecipe(token) {
    const { title, summary, servings, prepMinutes, cookMinutes, totalMinutes, ingredients, steps, utensils, notes, nutrition, language, sourceUrl, image } = requireShared(token);
    return {
      title, summary, servings, prepMinutes, cookMinutes, totalMinutes, ingredients, steps, utensils, notes, nutrition, language, sourceUrl,
      image: photoId(image) ? `/api/shared/${token}/photo${/#.*$/.exec(image)?.[0] ?? ''}` : image,
    };
  }
  // La página del enlace lleva el nombre y la foto, para que WhatsApp y otras apps los enseñen.
  function serveShared(req, res, token) {
    const recipe = db.sharedRecipe(token) && publicRecipe(token);
    let html = readFileSync(`${PUBLIC}index.html`, 'utf8');
    if (recipe) {
      const origin = `${req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http'}://${req.headers.host}`;
      const meta = {
        'og:type': 'article',
        'og:site_name': 'Recetario',
        'og:title': recipe.title,
        'og:description': recipe.summary ?? `${recipe.ingredients.length} ingredientes`,
        'og:image': recipe.image ? new URL(recipe.image.replace(/#.*/, ''), origin).href : null,
      };
      const tags = Object.entries(meta).filter(([, value]) => value).map(([name, value]) => `  <meta property="${name}" content="${escapeHtml(value)}">\n`);
      html = html
        .replace('<title>Recetario</title>', () => `<title>${escapeHtml(recipe.title)}</title>`)
        .replace('</head>', () => `${tags.join('')}</head>`);
    }
    res.writeHead(recipe ? 200 : 404, { 'content-type': TYPES['.html'], 'cache-control': 'no-store', 'x-robots-tag': 'noindex' });
    res.end(html);
  }

  const savePhoto = (photo) => (photo ? db.addPhoto(Buffer.from(photo, 'base64')) : null);

  const routes = [
    ['GET', '/me', ({ user }) => ({
      user,
      cookbooks: db.cookbooks(user.id),
      reads: db.reads(user.id),
      utensils: UTENSILS,
      languages: LANGUAGES,
      requests: user.isAdmin ? db.rereadRequests().length + db.nutritionRequests().length : 0,
      pendingTranslations: user.isAdmin ? db.pendingTranslations().length : 0,
      updateAvailable: user.isAdmin && Boolean(updates.status()?.news.length),
    })],
    ['POST', '/logout', ({ req, res }) => {
      auth.logout(cookieToken(req));
      setCookie(req, res, '', 0);
    }],
    ['POST', '/me/username', async ({ req, user }) => {
      auth.changeUsername(user, (await readBody(req, NewUsername)).username);
    }],
    ['POST', '/me/language', async ({ req, user }) => {
      db.setLanguage(user.id, (await readBody(req, Language, 'Ese idioma no está en la lista.')).language);
    }],
    ['POST', '/me/password', async ({ req, user }) => {
      await auth.changePassword(user, await readBody(req, NewPassword), cookieToken(req));
    }],
    // Con el botón de actualizar sin activar, update es null.
    ['GET', '/update', ({ user }) => {
      requireAdmin(user);
      return { update: updates.status() };
    }],
    ['POST', '/update', async ({ req, user }) => {
      requireAdmin(user);
      const { action, branch } = await readBody(req, UpdateAction);
      updates.request(action, branch);
    }],
    ['GET', '/users', ({ user }) => {
      requireAdmin(user);
      return db.users().map((u) => ({ ...u, reads: db.reads(u.id) }));
    }],
    ['GET', '/reads', ({ user }) => {
      requireAdmin(user);
      return { limit: db.defaultLimit() };
    }],
    ['PUT', '/reads', async ({ req, user }) => {
      requireAdmin(user);
      db.setDefaultLimit((await readBody(req, DefaultReads, BAD_LIMIT)).limit);
    }],
    ['PUT', '/users/:id/reads', async ({ req, user, ids: [id] }) => {
      requireAdmin(user);
      if (!db.setReads(Number(id), await readBody(req, UserReads, BAD_LIMIT))) throw new UserError(404, 'No hay ninguna cuenta así.');
    }],
    ['POST', '/users', async ({ req, user }) => {
      requireAdmin(user);
      await auth.createAccount(await readBody(req, Credentials));
    }],
    ['POST', '/users/:id/admin', ({ user, ids: [id] }) => {
      requireAdmin(user);
      if (!db.makeAdmin(Number(id)).changes) throw new UserError(404, 'No hay ninguna cuenta así.');
    }],
    ['GET', '/invitations', ({ user }) => {
      requireAdmin(user);
      return db.invitations();
    }],
    ['POST', '/invitations', ({ user }) => {
      requireAdmin(user);
      return auth.invite(user);
    }],
    ['DELETE', '/invitations/:id', ({ user, ids: [id] }) => {
      requireAdmin(user);
      if (!db.removeInvitation(Number(id))) throw new UserError(404, 'Esa invitación ya no existe.');
    }],
    ['POST', '/cookbooks', async ({ req, user }) => {
      const { name } = await readBody(req, NewCookbook, 'Escribe un nombre de hasta 60 caracteres.');
      return db.cookbook(db.createCookbook(name, user.id), user.id);
    }],
    ['GET', '/cookbooks/:id', ({ user, ids: [id] }) => {
      const cookbook = requireCookbook(id, user);
      return { ...cookbook, members: db.members(cookbook.id) };
    }],
    ['DELETE', '/cookbooks/:id', ({ user, ids: [id] }) => {
      db.removeCookbook(requireSharedOwner(id, user).id);
    }],
    ['GET', '/cookbooks/:id/recipes', ({ user, ids: [id], query }) =>
      db.recipes(requireCookbook(id, user).id, query.get('q') ?? '').map(brief(user))],
    // Receta escrita a mano, sin pasar por la IA.
    ['POST', '/cookbooks/:id/recipes', async ({ req, user, ids: [id] }) => {
      const { photo, ...recipe } = await readBody(req, EditedRecipe, BAD_RECIPE);
      const cookbook = requireCookbook(id, user);
      return db.addRecipe({ ...recipe, nutrition: editNutrition(recipe.nutrition), language: recipe.language ?? user.language, image: savePhoto(photo), createdBy: user.id }, { cookbookId: cookbook.id, userId: user.id });
    }],
    // El id es el hash de la foto: solo lo conoce quien ha visto una receta que la lleva.
    ['GET', '/photos/:hash', ({ res, ids: [id] }) => {
      sendPhoto(res, id);
    }],
    ['POST', '/cookbooks/:id/members', async ({ req, user, ids: [id] }) => {
      const { username } = await readBody(req, NewMember);
      const cookbook = requireSharedOwner(id, user);
      const other = db.findUser(normalizeUsername(username));
      if (!other) throw new UserError(404, 'No hay ninguna cuenta con ese nombre.');
      db.addMember(cookbook.id, other.id);
    }],
    // Quien creó el recetario puede quitar a cualquiera; el resto solo puede salirse.
    ['DELETE', '/cookbooks/:id/members/:id', ({ user, ids: [id, memberId] }) => {
      const cookbook = requireCookbook(id, user);
      const target = Number(memberId);
      if (target !== user.id) requireSharedOwner(id, user);
      if (target === cookbook.ownerId) throw new UserError(400, 'Quien creó el recetario no puede salir de él.');
      if (!db.removeMember(cookbook.id, target)) throw new UserError(404, 'Esa cuenta no está en el recetario.');
    }],
    ['GET', '/calendars', ({ user }) => db.calendars(user.id)],
    ['POST', '/calendars', async ({ req, user }) => {
      const { name } = await readBody(req, NewCookbook, 'Escribe un nombre de hasta 60 caracteres.');
      return db.calendar(db.createCalendar(name, user.id), user.id);
    }],
    ['GET', '/calendars/:id', ({ user, ids: [id], query }) => {
      const calendar = requireCalendar(id, user);
      const [from, to] = ['from', 'to'].map((name) => Day.safeParse(query.get(name)).data);
      return { ...calendar, members: db.calendarMembers(calendar.id), entries: from && to ? db.entries(calendar.id, from, to).map(entryTitle(user)) : [] };
    }],
    ['PUT', '/calendars/:id', async ({ req, user, ids: [id] }) => {
      const { name, meals } = await readBody(req, EditedCalendar, 'Pon un nombre al calendario y a cada comida. Puede haber de 1 a 10 comidas.');
      const calendar = requireCalendarAdmin(id, user);
      const ids = meals.map((m) => m.id).filter((mealId) => mealId !== undefined);
      if (new Set(ids).size !== ids.length || ids.some((mealId) => !calendar.meals.some((m) => m.id === mealId))) {
        throw new UserError(400, 'Las comidas han cambiado. Vuelve a abrir los ajustes.');
      }
      db.updateCalendar(calendar.id, name, meals);
    }],
    ['DELETE', '/calendars/:id', ({ user, ids: [id] }) => {
      db.removeCalendar(requireCalendarOwner(id, user).id);
    }],
    ['POST', '/calendars/:id/members', async ({ req, user, ids: [id] }) => {
      const { username } = await readBody(req, NewMember);
      const calendar = requireCalendarAdmin(id, user);
      const other = db.findUser(normalizeUsername(username));
      if (!other) throw new UserError(404, 'No hay ninguna cuenta con ese nombre.');
      db.addCalendarMember(calendar.id, other.id);
    }],
    ['DELETE', '/calendars/:id/members/:id', ({ user, ids: [id, memberId] }) => {
      const calendar = requireCalendar(id, user);
      const target = Number(memberId);
      if (target !== user.id) {
        requireCalendarAdmin(id, user);
        // Entre administradores no se echan: eso queda para quien lo creó.
        if (db.calendarMembers(calendar.id).some((m) => m.id === target && m.isAdmin)) requireCalendarOwner(id, user);
      }
      if (target === calendar.ownerId) throw new UserError(400, 'Quien creó el calendario no puede salir de él.');
      if (!db.removeCalendarMember(calendar.id, target)) throw new UserError(404, 'Esa cuenta no está en el calendario.');
    }],
    ['PUT', '/calendars/:id/members/:id', async ({ req, user, ids: [id, memberId] }) => {
      const { isAdmin } = await readBody(req, Role);
      const calendar = requireCalendarOwner(id, user);
      if (Number(memberId) === calendar.ownerId) throw new UserError(400, 'Quien creó el calendario siempre es administrador.');
      if (!db.setCalendarAdmin(calendar.id, Number(memberId), isAdmin)) throw new UserError(404, 'Esa cuenta no está en el calendario.');
    }],
    ['PUT', '/calendars/:id/entries/:id/reaction', async ({ req, user, ids: [id, entryId] }) => {
      const { reaction } = await readBody(req, Reaction);
      if (!db.react(requireCalendar(id, user).id, Number(entryId), user.id, reaction)) throw new UserError(404, 'Ya no está en el calendario.');
    }],
    ['POST', '/calendars/:id/entries', async ({ req, user, ids: [id] }) => {
      const { day, mealId, recipeId, title } = await readBody(req, NewEntry);
      const calendar = requireCalendarAdmin(id, user);
      if (!calendar.meals.some((m) => m.id === mealId)) throw new UserError(400, 'Esa comida ya no existe. Vuelve a abrir el calendario.');
      // Solo recetas de los recetarios propios: lo visto en un calendario no se puede volver a compartir en otro.
      const recipe = recipeId === undefined ? null : requireRecipe(recipeId, user);
      if (recipe && !inCookbooks(recipe, user)) throw new UserError(403, 'Copia antes la receta a uno de tus recetarios.');
      if (!recipe && !title) throw new UserError(400, 'Elige una receta o escribe algo.');
      return { id: db.addEntry({ calendarId: calendar.id, day, mealId, recipeId: recipe?.id, title: recipe?.title ?? title, userId: user.id }) };
    }],
    ['DELETE', '/calendars/:id/entries/:id', ({ user, ids: [id, entryId] }) => {
      if (!db.removeEntry(requireCalendarAdmin(id, user).id, Number(entryId))) throw new UserError(404, 'Ya no estaba en el calendario.');
    }],
    // La lista de la compra es de todo el calendario: cualquiera de su gente puede marcar y añadir.
    ['GET', '/calendars/:id/shopping', ({ user, ids: [id], query }) => {
      const calendar = requireCalendar(id, user);
      const [from, to] = ['from', 'to'].map((name) => Day.safeParse(query.get(name)).data);
      if (!from || !to || from > to) throw new UserError(400, 'Elige dos fechas, y que la segunda no sea anterior a la primera.');
      if ((Date.parse(to) - Date.parse(from)) / 86_400_000 >= MAX_SHOPPING_DAYS) throw new UserError(400, 'Elige como mucho tres meses.');
      const dishes = [];
      const without = new Set(); // Lo que no trae ingredientes, para que se note que falta.
      for (const entry of db.entries(calendar.id, from, to)) {
        const recipe = entry.recipeId && db.recipe(entry.recipeId, user.id);
        if (!recipe?.ingredients.length) {
          without.add(entry.title);
          continue;
        }
        const shown = translationFor(recipe, user) ?? recipe;
        const bought = db.bought(entry.id);
        dishes.push({ id: entry.id, title: shown.title, ingredients: shown.ingredients, bought: recipe.ingredients.map((line) => bought.has(line)) });
      }
      return { id: calendar.id, name: calendar.name, dishCount: dishes.length, items: shoppingList(dishes), extras: db.extras(calendar.id), without: [...without] };
    }],
    ['PUT', '/calendars/:id/shopping', async ({ req, user, ids: [id] }) => {
      const { lines, bought } = await readBody(req, BoughtLines);
      const calendar = requireCalendar(id, user);
      const found = lines.map(([entryId, i]) => {
        const recipeId = db.entry(calendar.id, entryId)?.recipeId;
        const line = recipeId && db.recipe(recipeId, user.id)?.ingredients[i];
        return line ? [entryId, line] : null;
      }).filter(Boolean);
      if (!found.length) throw new UserError(404, NOT_LISTED);
      db.setBought(found, bought);
    }],
    ['POST', '/calendars/:id/extras', async ({ req, user, ids: [id] }) => {
      const { text } = await readBody(req, NewExtra, 'Escribe qué hay que comprar, en 200 letras como mucho.');
      const calendar = requireCalendar(id, user);
      if (db.extras(calendar.id).length >= 200) throw new UserError(400, 'La lista está llena. Quita antes lo que ya no haga falta.');
      return { id: db.addExtra(calendar.id, text) };
    }],
    ['PUT', '/calendars/:id/extras/:id', async ({ req, user, ids: [id, extraId] }) => {
      const { bought } = await readBody(req, Bought);
      if (!db.setExtra(requireCalendar(id, user).id, Number(extraId), bought)) throw new UserError(404, NOT_LISTED);
    }],
    ['DELETE', '/calendars/:id/extras/:id', ({ user, ids: [id, extraId] }) => {
      if (!db.removeExtra(requireCalendar(id, user).id, Number(extraId))) throw new UserError(404, NOT_LISTED);
    }],
    ['POST', '/import', async ({ req, user }) => {
      const { cookbookId, ...shared } = await readBody(req, ImportBody, 'No se ha entendido lo compartido.');
      const cookbook = cookbookId === undefined ? db.personalCookbook(user.id) : requireCookbook(cookbookId, user);
      const link = shared.images?.length ? null : sharedLink(shared);
      const text = [shared.title, shared.text, shared.url].map((t) => t?.trim()).filter(Boolean);
      if (!text.length && !shared.images?.length) throw new UserError(400, 'No ha llegado nada que leer.');
      // Un enlace de esta misma app: se copia la receta tal cual, sin que la IA la vuelva a leer.
      const own = link && /(?:\/r\/|#\/compartida\/)([0-9a-f]{32})\b/.exec(text.join('\n'));
      const original = own && db.sharedRecipe(own[1]);
      if (original) {
        const saved = existingCopy(cookbook.id, original);
        return saved ? { recipe: saved } : { recipe: db.copyRecipe(original.id, cookbook.id, user.id), added: true };
      }
      if (own && new URL(link).host === req.headers.host) requireShared(own[1]);
      const recipe = link && db.findByUrl(cookbook.id, link);
      if (recipe) return { recipe };
      // Si ya se leyó alguna vez, se da aquella lectura, aunque la receta se haya editado o borrado.
      const read = link && db.original(link);
      if (read) {
        const added = db.addRecipe(read, { cookbookId: cookbook.id, userId: user.id, sourceUrl: link });
        if (shared.publish) db.publish(added);
        return { recipe: added, added: true };
      }
      const waiting = link && db.jobs(user.id).find((j) => j.link === link && j.cookbookId === cookbook.id);
      if (waiting) {
        if (waiting.status === 'failed') queue.retry(waiting.id);
        return { job: publicJob(db.job(waiting.id)) };
      }
      const title = link ? new URL(link).hostname.replace(/^www\./, '') : (text[0]?.split('\n')[0].slice(0, 80) ?? 'Foto');
      const id = queue.add({ userId: user.id, cookbookId: cookbook.id, link, payload: shared, title });
      if (shared.images?.length) db.updateJob(id, { image: `/api/jobs/${id}/image` });
      return { job: publicJob(db.job(id)) };
    }],
    ['GET', '/jobs', ({ user }) => db.jobs(user.id).map(publicJob)],
    ['GET', '/jobs/:id/image', ({ res, user, ids: [id] }) => {
      const image = db.jobPayload(requireJob(id, user).id).images?.[0];
      if (!image) throw new UserError(404, 'No encontrado.');
      res.writeHead(200, { 'content-type': image.mediaType, 'cache-control': 'private, max-age=3600' });
      res.end(Buffer.from(image.data, 'base64'));
    }],
    ['POST', '/jobs/:id/retry', ({ user, ids: [id] }) => {
      const job = requireJob(id, user);
      if (job.status === 'failed') queue.retry(job.id);
    }],
    ['DELETE', '/jobs/:id', ({ user, ids: [id] }) => {
      db.removeJob(requireJob(id, user).id);
    }],
    ['GET', '/recipes', ({ user }) => db.allRecipes(user.id).map(brief(user))],
    ['GET', '/recipes/:id', ({ user, ids: [id] }) => {
      const recipe = requireRecipe(id, user);
      // Vista desde un calendario, no se dice en qué recetario ajeno está.
      const hidden = !inCookbooks(recipe, user) && { cookbookId: null, cookbookName: null, cookbookOwnerId: null };
      const editable = canEdit(recipe, user);
      const originalTitle = (inCookbooks(recipe, user) && db.originalOf(recipe.id)?.recipe.title) || null;
      return { ...recipe, ...hidden, alsoIn: db.alsoIn(recipe.id, user.id), originalTitle, language: baseLanguage(recipe.language), translation: translationFor(recipe, user), canEdit: editable, shareToken: editable ? db.shareToken(recipe.id) : null, rereadRequested: editable && db.hasRereadRequest(recipe.id), nutritionRequested: editable && db.hasNutritionRequest(recipe.id), canPublish: canPublish(recipe, user), published: db.publication(recipe.id)?.hidden === 0 };
    }],
    ['POST', '/recipes/:id/copy', async ({ req, user, ids: [id] }) => {
      const { cookbookId } = await readBody(req, Copy);
      return copyTo(cookbookId, requireRecipe(id, user), user);
    }],
    ['POST', '/shared/:token/copy', async ({ req, user, ids: [token] }) => {
      const { cookbookId } = await readBody(req, Copy);
      return copyTo(cookbookId, requireShared(token), user);
    }],
    ['POST', '/recipes/:id/share', ({ user, ids: [id] }) => ({
      token: db.share(requireEditable(id, user).id, randomBytes(16).toString('hex')),
    })],
    ['DELETE', '/recipes/:id/share', ({ user, ids: [id] }) => {
      db.unshare(requireEditable(id, user).id);
    }],
    ['PUT', '/recipes/:id', async ({ req, user, ids: [id] }) => {
      const { photo, ...edited } = await readBody(req, EditedRecipe, BAD_RECIPE);
      const { language, image = null, sources, audio, origin, createdBy, nutrition = null } = requireEditable(id, user);
      db.updateRecipe(Number(id), {
        ...edited,
        nutrition: edited.nutrition === undefined ? nutrition : editNutrition(edited.nutrition, nutrition),
        language: edited.language ?? language,
        image: photo === undefined ? image : savePhoto(photo),
        sources,
        audio,
        origin,
        createdBy,
        edited: true,
      });
    }],
    // La traduce al idioma de quien la pide. Solo gasta una lectura si nadie la había traducido ya.
    ['POST', '/recipes/:id/translate', async ({ user, ids: [id] }) => {
      const recipe = requireRecipe(id, user);
      if (!needsTranslation(recipe, user)) throw new UserError(400, 'La receta ya está en tu idioma.');
      if (translationFor(recipe, user)) return;
      await translateTo(recipe, user.language, user);
    }],
    // Usa la IA, así que lo hacen los administradores. Los demás lo piden, o ponen los valores a mano.
    ['POST', '/recipes/:id/nutrition', async ({ user, ids: [id] }) => {
      const recipe = requireEditable(id, user);
      requireAdmin(user);
      await calculate(recipe, user);
    }],
    ['POST', '/recipes/:id/nutrition-request', ({ user, ids: [id] }) => {
      const recipe = requireEditable(id, user);
      if (recipe.nutrition) throw new UserError(400, 'La receta ya tiene las calorías. Puedes corregirlas en Editar.');
      requireIngredients(recipe);
      db.requestNutrition(recipe.id, user.id);
    }],
    ['GET', '/recipes/:id/original', ({ user, ids: [id] }) => {
      const recipe = requireRecipe(id, user);
      return requireAny(inCookbooks(recipe, user) && db.originalOf(recipe.id)?.recipe);
    }],
    ['POST', '/recipes/:id/restore', ({ user, ids: [id] }) => {
      if (!db.restoreOriginal(requireEditable(id, user).id)) throw new UserError(400, 'No se guardó la original de esta receta.');
    }],
    // Volver a leer gasta IA, así que lo hacen los administradores. Los demás lo piden.
    ['POST', '/recipes/:id/reread', ({ user, ids: [id] }) => {
      const recipe = requireLinked(id, user);
      requireAdmin(user);
      reread(recipe, user.id);
      db.attendRequests(recipe.id);
    }],
    ['POST', '/recipes/:id/reread-request', ({ user, ids: [id] }) => {
      db.requestReread(requireLinked(id, user).id, user.id);
    }],
    // Los administradores lo ven todo, pero desde aquí no cambian ni borran las recetas de otros.
    ['GET', '/admin/recipes', ({ user }) => {
      requireAdmin(user);
      return db.everyRecipe();
    }],
    // Descubrir: lo ven todas las cuentas. De los enlaces no se dice quién los leyó.
    ['GET', '/discover', ({ user, query }) => {
      const found = db.discover({ query: query.get('q') ?? '', before: Number(query.get('before')) || null, hidden: user.isAdmin, limit: DISCOVER_PAGE + 1 });
      return {
        recipes: found.slice(0, DISCOVER_PAGE).map((recipe) => ({ ...brief(user)(recipe), sourceUrl: recipe.sourceUrl, origin: recipe.origin, author: recipe.author, modified: recipe.modified, hidden: recipe.hidden })),
        more: found.length > DISCOVER_PAGE,
        waiting: user.isAdmin ? db.unpublishedOriginals() : 0,
      };
    }],
    ['GET', '/discover/:id', ({ user, ids: [id] }) => {
      const { recipeId, same, sources, audio, edited, ...recipe } = requireDiscovered(id, user);
      const mine = db.ownCopy({ sourceUrl: recipe.sourceUrl, same }, user.id);
      return {
        ...recipe,
        language: baseLanguage(recipe.language),
        translation: translationFor(recipe, user),
        mine: mine ? { id: mine.id, cookbookName: mine.cookbookName } : null,
      };
    }],
    ['POST', '/discover/:id/copy', async ({ req, user, ids: [id] }) => {
      const { cookbookId } = await readBody(req, Copy);
      const { recipeId, sourceUrl } = requireDiscovered(id, user);
      if (recipeId) return copyTo(cookbookId, db.anyRecipe(recipeId), user);
      const cookbook = requireCookbook(cookbookId, user);
      if (db.findByUrl(cookbook.id, sourceUrl)) throw new UserError(409, `La receta ya está en «${cookbook.name}».`);
      return db.addRecipe(db.original(sourceUrl), { cookbookId: cookbook.id, userId: user.id, sourceUrl });
    }],
    ['POST', '/discover/:id/hide', ({ user, ids: [id] }) => {
      requireAdmin(user);
      db.hideDiscovered(requireDiscovered(id, user).id, true);
    }],
    ['DELETE', '/discover/:id/hide', ({ user, ids: [id] }) => {
      requireAdmin(user);
      db.hideDiscovered(requireDiscovered(id, user).id, false);
    }],
    ['POST', '/admin/discover', ({ user }) => {
      requireAdmin(user);
      db.publishOriginals();
    }],
    ['POST', '/recipes/:id/publish', ({ user, ids: [id] }) => {
      const recipe = requirePublishable(id, user);
      if (db.publication(recipe.id)?.hidden) throw new UserError(403, 'Un administrador la ha quitado de Descubrir.');
      db.publish(recipe);
    }],
    ['DELETE', '/recipes/:id/publish', ({ user, ids: [id] }) => {
      db.unpublish(requirePublishable(id, user).id);
    }],
    ['GET', '/admin/translations', ({ user }) => {
      requireAdmin(user);
      return db.pendingTranslations();
    }],
    // Al español, que es el idioma con el que empiezan todas las cuentas.
    ['POST', '/admin/recipes/:id/translate', async ({ user, ids: [id] }) => {
      requireAdmin(user);
      const recipe = requireAny(db.anyRecipe(Number(id)));
      if (!db.translation(recipe, 'es')) await translateTo(recipe, 'es', user);
    }],
    ['DELETE', '/admin/recipes/:id/translate', ({ user, ids: [id] }) => {
      requireAdmin(user);
      db.skipTranslation(requireAny(db.anyRecipe(Number(id))));
    }],
    ['GET', '/admin/recipes/:id', ({ user, ids: [id] }) => {
      requireAdmin(user);
      const recipe = requireAny(db.anyRecipe(Number(id)));
      const versions = db.everyRecipe().originals.find((r) => r.same === recipe.same)?.versions ?? [];
      return { ...recipe, originalTitle: db.originalOf(recipe.id)?.recipe.title ?? null, places: db.places(recipe.id), versions };
    }],
    ['GET', '/admin/recipes/:id/original', ({ user, ids: [id] }) => {
      requireAdmin(user);
      return requireAny(db.originalOf(Number(id))?.recipe);
    }],
    ['GET', '/admin/originals/:id', ({ user, ids: [id] }) => {
      requireAdmin(user);
      return requireAny(db.originalById(Number(id)));
    }],
    ['POST', '/admin/recipes/:id/reread', ({ user, ids: [id] }) => {
      requireAdmin(user);
      const recipe = requireAny(db.anyRecipe(Number(id)));
      if (!recipe.sourceUrl) throw new UserError(400, NO_LINK);
      // Se lee en nombre de quien tiene el recetario, que siempre pertenece a él, sin gastarle lecturas.
      reread(recipe, recipe.cookbookOwnerId, { free: true });
      db.attendRequests(recipe.id);
    }],
    ['GET', '/requests', ({ user }) => {
      requireAdmin(user);
      return {
        reread: db.rereadRequests().map(({ id, recipeId, title, image, username, sourceUrl }) => ({ id, recipeId, title, image, username, sourceUrl })),
        nutrition: db.nutritionRequests(),
      };
    }],
    ['POST', '/nutrition-requests/:id', async ({ user, ids: [id] }) => {
      requireAdmin(user);
      await calculate(db.anyRecipe(requireNutritionRequest(id).recipeId), user);
    }],
    ['DELETE', '/nutrition-requests/:id', ({ user, ids: [id] }) => {
      requireAdmin(user);
      db.attendNutrition(requireNutritionRequest(id).recipeId);
    }],
    ['POST', '/requests/:id', ({ user, ids: [id] }) => {
      requireAdmin(user);
      const request = db.rereadRequests().find((q) => q.id === Number(id));
      if (!request) throw new UserError(404, 'Esa petición ya no está.');
      reread({ ...request, id: request.recipeId }, request.userId, { free: true });
      db.attendRequests(request.recipeId);
    }],
    ['DELETE', '/requests/:id', ({ user, ids: [id] }) => {
      requireAdmin(user);
      if (!db.removeRereadRequest(Number(id))) throw new UserError(404, 'Esa petición ya no está.');
    }],
    ['DELETE', '/recipes/:id', ({ user, ids: [id] }) => {
      db.removeRecipe(requireEditable(id, user).id);
    }],
  ].map(([method, path, run]) => ({
    method,
    pattern: new RegExp(`^/api${path.replaceAll(':id', '(\\d{1,15})').replace(':hash', '([0-9a-f]{64})').replace(':token', '([0-9a-f]{32})')}$`),
    run,
  }));

  async function handle(req, res) {
    const { pathname, searchParams } = new URL(req.url, 'http://localhost');
    const route = `${req.method} ${pathname}`;

    if (route === 'GET /salud') return json(res, 200, { ok: true });
    // Normalmente lo atiende el service worker; aquí solo se llega si aún no está activo.
    if (route === 'POST /compartir') {
      req.resume();
      res.writeHead(303, { location: '/?error=compartir' }).end();
      return;
    }
    const sharedPage = req.method === 'GET' && /^\/r\/([0-9a-f]{32})$/.exec(pathname);
    if (sharedPage) return serveShared(req, res, sharedPage[1]);
    if (!pathname.startsWith('/api/')) return serveFile(req, res, pathname);

    const shared = req.method === 'GET' && /^\/api\/shared\/([0-9a-f]{32})(\/photo)?$/.exec(pathname);
    if (shared?.[2]) return sendPhoto(res, photoId(requireShared(shared[1]).image));
    if (shared) return json(res, 200, publicRecipe(shared[1]));

    if (route === 'POST /api/login' || route === 'POST /api/signup') {
      const token = route.endsWith('login')
        ? await auth.login(await readBody(req, Credentials))
        : await auth.signup(await readBody(req, Signup));
      setCookie(req, res, token, auth.maxAge);
      return json(res, 200, { ok: true });
    }

    const user = auth.user(cookieToken(req));
    if (!user) throw new UserError(401, 'Entra con tu cuenta.');
    for (const { method, pattern, run } of routes) {
      const ids = method === req.method && pattern.exec(pathname)?.slice(1);
      if (!ids) continue;
      const result = (await run({ req, res, user, ids, query: searchParams })) ?? { ok: true };
      return res.writableEnded ? undefined : json(res, 200, result);
    }
    throw new UserError(404, 'No encontrado.');
  }

  return createServer((req, res) => {
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('content-security-policy', "default-src 'self'; img-src 'self' https: data:; frame-ancestors 'none'");
    handle(req, res).catch((err) => {
      if (!(err instanceof UserError)) console.error(err);
      if (res.headersSent) return res.destroy();
      const known = err instanceof UserError;
      json(res, known ? err.status : 500, { error: known ? err.message : 'Algo ha fallado en el servidor.' });
    });
  });
}

const DISCOVER_PAGE = 40;
const NO_LINK = 'Esta receta no viene de un enlace. Compártela otra vez.';
const escapeHtml = (text) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readBody(req, schema, message = 'Formato no válido.') {
  // Exigir JSON impide que un formulario de otra web haga peticiones.
  if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) throw new UserError(415, 'Formato no válido.');
  const max = schema === ImportBody ? MAX_BODY : schema === EditedRecipe ? 5_000_000 : 10_000;
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) throw new UserError(413, 'Lo compartido ocupa demasiado.');
    chunks.push(chunk);
  }
  let data;
  try {
    data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new UserError(400, message);
  }
  const body = schema.safeParse(data);
  if (!body.success) throw new UserError(400, message);
  return body.data;
}

async function serveFile(req, res, pathname) {
  const name = pathname === '/' ? 'index.html' : pathname.slice(1);
  if (!['GET', 'HEAD'].includes(req.method) || !FILES.has(name)) throw new UserError(404, 'No encontrado.');
  const data = await readFile(join(PUBLIC, name));
  res.writeHead(200, { 'content-type': TYPES[extname(name)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
  res.end(req.method === 'HEAD' ? undefined : data);
}
