import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { CALENDAR_TABLES, createCalendars } from './calendars.js';
import { baseLanguage } from './languages.js';
import { READS_TABLES, createReads } from './reads.js';
import { detectUtensils, fold } from './utensils.js';

// Texto por el que se busca una receta.
const plainSearch = (recipe) => fold([recipe.title, ...recipe.ingredients, ...(recipe.utensils ?? [])].join('\n'));

// Lo que se traduce. Si cambia algo de esto, la traducción deja de valer.
const textHash = ({ title, summary, servings, ingredients, steps, notes }) =>
  createHash('sha256').update(JSON.stringify([title, summary ?? null, servings ?? null, ingredients, steps, notes ?? null])).digest('hex');

const PHOTO_PATH = '/api/photos/';

export function openDb(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS invitations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code_hash TEXT NOT NULL UNIQUE,
      created_by INTEGER NOT NULL REFERENCES users ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS cookbooks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      owner_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE,
      personal INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS members (
      cookbook_id INTEGER NOT NULL REFERENCES cookbooks ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE,
      PRIMARY KEY (cookbook_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS recipes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cookbook_id INTEGER NOT NULL REFERENCES cookbooks ON DELETE CASCADE,
      added_by INTEGER REFERENCES users ON DELETE SET NULL,
      source_url TEXT,
      data TEXT NOT NULL,
      search TEXT NOT NULL,
      UNIQUE (cookbook_id, source_url)
    );
    CREATE TABLE IF NOT EXISTS jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE,
      cookbook_id INTEGER NOT NULL REFERENCES cookbooks ON DELETE CASCADE,
      recipe_id INTEGER REFERENCES recipes ON DELETE CASCADE,
      link TEXT,
      payload TEXT NOT NULL,
      title TEXT NOT NULL,
      image TEXT,
      status TEXT NOT NULL DEFAULT 'queued',
      error TEXT,
      attempts INTEGER NOT NULL DEFAULT 0
    );
  `);

  db.exec(CALENDAR_TABLES);
  db.exec(READS_TABLES);
  // Fotos puestas a mano. Su id es el hash del contenido, así que las copias de una receta comparten la misma.
  db.exec('CREATE TABLE IF NOT EXISTS photos (id TEXT PRIMARY KEY, data BLOB NOT NULL)');

  // Enlaces públicos: quien tenga el token puede ver la receta, sin cuenta y sin cambiarla.
  db.exec(`CREATE TABLE IF NOT EXISTS shares (
    recipe_id INTEGER PRIMARY KEY REFERENCES recipes ON DELETE CASCADE,
    token TEXT NOT NULL UNIQUE
  )`);

  // Lo que leyó la IA de cada enlace, tal cual. No depende de ninguna receta: sigue ahí aunque se editen o se borren todas.
  const hadOriginals = db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'originals'").get();
  db.exec(`
    CREATE TABLE IF NOT EXISTS originals (url TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS reread_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      recipe_id INTEGER NOT NULL UNIQUE REFERENCES recipes ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE
    );
  `);
  if (!hadOriginals) {
    // De las recetas que ya había se guardan las que nadie ha cambiado, y de cada enlace la más reciente.
    db.exec(`INSERT OR IGNORE INTO originals
      SELECT source_url, data FROM recipes
      WHERE source_url IS NOT NULL AND json_extract(data, '$.edited') IS NULL AND source_url NOT GLOB '*/r/${'[0-9a-f]'.repeat(32)}'
      ORDER BY id DESC`);
  }

  // Cada texto se traduce una vez a cada idioma, y sirve para todos los recetarios que tengan esa misma receta.
  db.exec('CREATE TABLE IF NOT EXISTS translations (hash TEXT NOT NULL, language TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (hash, language))');
  db.exec(`CREATE TABLE IF NOT EXISTS nutrition_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    recipe_id INTEGER NOT NULL UNIQUE REFERENCES recipes ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE
  )`);
  // Recetas publicadas en Descubrir: la lectura de un enlace (url) o una receta de alguien (recipe_id).
  // Las que oculta un administrador siguen aquí, para que no se vuelvan a publicar solas.
  db.exec(`CREATE TABLE IF NOT EXISTS discover (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    url TEXT UNIQUE,
    recipe_id INTEGER UNIQUE REFERENCES recipes ON DELETE CASCADE,
    hidden INTEGER NOT NULL DEFAULT 0
  )`);
  // Las que un administrador ha decidido no traducir.
  db.exec('CREATE TABLE IF NOT EXISTS untranslated (hash TEXT PRIMARY KEY)');

  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  // También se encuentra por el texto traducido.
  const searchText = (recipe) =>
    [plainSearch(recipe), ...all('SELECT data FROM translations WHERE hash = ?', textHash(recipe)).map((t) => plainSearch(JSON.parse(t.data)))].join('\n');
  // Las bases anteriores a los administradores no tienen esta columna.
  if (!all('PRAGMA table_info(users)').some((c) => c.name === 'is_admin')) {
    db.exec('ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0');
  }
  function transaction(work) {
    db.exec('BEGIN');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  if (!all('PRAGMA table_info(users)').some((c) => c.name === 'read_limit')) {
    // Sin límite propio (null) se usa el que haya por defecto.
    db.exec('ALTER TABLE users ADD COLUMN read_limit INTEGER; ALTER TABLE users ADD COLUMN extra_reads INTEGER NOT NULL DEFAULT 0');
  }
  if (!all('PRAGMA table_info(users)').some((c) => c.name === 'language')) {
    db.exec("ALTER TABLE users ADD COLUMN language TEXT NOT NULL DEFAULT 'es'");
  }
  if (!all('PRAGMA table_info(calendar_members)').some((c) => c.name === 'is_admin')) {
    db.exec('ALTER TABLE calendar_members ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0');
  }
  // «base» y «base_same» son la receta de la que cuelga una editada: su contenido antes del primer cambio y su grupo.
  // Las filas con el mismo «same» son la misma receta en varios recetarios: comparten contenido hasta que alguien edita la suya.
  if (!all('PRAGMA table_info(recipes)').some((c) => c.name === 'same')) {
    transaction(() => {
      db.exec('ALTER TABLE recipes ADD COLUMN same INTEGER; ALTER TABLE recipes ADD COLUMN base TEXT; ALTER TABLE recipes ADD COLUMN base_same INTEGER; CREATE INDEX recipes_same ON recipes (same)');
      const groups = new Map();
      for (const row of all('SELECT id, source_url, data FROM recipes ORDER BY id DESC')) {
        // Que una copia no tenga las calorías calculadas, o tenga otro cálculo de la IA, no la hace distinta.
        const { nutrition, ...content } = JSON.parse(row.data);
        const key = JSON.stringify([row.source_url, content, nutrition?.estimated ? null : nutrition ?? null]);
        const group = groups.get(key) ?? { same: groups.size + 1, ids: [], data: row.data, hasNutrition: Boolean(nutrition) };
        if (nutrition && !group.hasNutrition) Object.assign(group, { data: row.data, hasNutrition: true });
        group.ids.push(row.id);
        groups.set(key, group);
      }
      for (const { same, ids, data } of groups.values()) {
        for (const id of ids) run('UPDATE recipes SET data = ?, same = ? WHERE id = ?', data, same, id);
      }
    });
  }
  // Las fotos que ya no usa ninguna receta se limpian al arrancar.
  // El nombre puede llevar detrás dónde está el plato («#foco=50,70»).
  const usedPhotos = [['data', 'recipes'], ['base', 'recipes'], ['data', 'originals']]
    .map(([column, table]) => `SELECT substr(json_extract(${column}, '$.image'), 1, ${PHOTO_PATH.length + 64}) AS image FROM ${table}`);
  db.exec(`DELETE FROM photos WHERE '${PHOTO_PATH}' || id NOT IN (SELECT image FROM (${usedPhotos.join(' UNION ')}) WHERE image IS NOT NULL)`);

  // Las recetas anteriores a los utensilios los reciben según lo que dicen sus pasos.
  for (const row of all("SELECT id, data FROM recipes WHERE json_type(data, '$.utensils') IS NULL")) {
    const recipe = JSON.parse(row.data);
    recipe.utensils = detectUtensils(recipe);
    run('UPDATE recipes SET data = ?, search = ? WHERE id = ?', JSON.stringify(recipe), searchText(recipe), row.id);
  }

  const RECIPES = `SELECT r.*, u.username AS added_by_name, c.name AS cookbook_name, c.owner_id
    FROM recipes r JOIN cookbooks c ON c.id = r.cookbook_id LEFT JOIN users u ON u.id = r.added_by`;
  const UNEDITED = "json_extract(data, '$.edited') IS NULL";
  const NEW_SAME = '(SELECT max(coalesce(max(same), 0), coalesce(max(base_same), 0)) + 1 FROM recipes)';
  const toRecipe = (row) =>
    row && {
      ...JSON.parse(row.data),
      id: row.id,
      sourceUrl: row.source_url,
      cookbookId: row.cookbook_id,
      cookbookName: row.cookbook_name,
      addedBy: row.added_by_name,
      addedById: row.added_by,
      cookbookOwnerId: row.owner_id,
      same: row.same,
    };
  const JOB = 'id, user_id AS userId, cookbook_id AS cookbookId, recipe_id AS recipeId, link, title, image, status, error, attempts';
  const JOB_FIELDS = ['title', 'image', 'status', 'error', 'attempts'];
  const COOKBOOKS = `SELECT c.id, c.name, c.owner_id AS ownerId, c.personal, o.username AS owner,
      (SELECT count(*) FROM members WHERE cookbook_id = c.id) AS memberCount,
      (SELECT count(*) FROM recipes WHERE cookbook_id = c.id) AS recipeCount
    FROM cookbooks c JOIN users o ON o.id = c.owner_id JOIN members m ON m.cookbook_id = c.id AND m.user_id = ?`;
  const toCookbook = (row) => row && { ...row, personal: Boolean(row.personal) };

  // Una receta modificada que ha vuelto a su original no sale aparte: ya está la del enlace.
  const DISCOVER = `SELECT d.id, d.url, d.hidden, d.recipe_id, coalesce(r.data, o.data) AS data, coalesce(d.url, r.source_url) AS source_url, r.same, r.added_by, u.username AS added_by_name, w.username AS creator
    FROM discover d LEFT JOIN recipes r ON r.id = d.recipe_id LEFT JOIN users u ON u.id = r.added_by
      LEFT JOIN users w ON w.id = json_extract(r.data, '$.createdBy') LEFT JOIN originals o ON o.url = d.url
    WHERE coalesce(r.data, o.data) IS NOT NULL
      AND NOT (r.id IS NOT NULL AND json_extract(r.data, '$.edited') IS NULL AND EXISTS (SELECT 1 FROM originals WHERE url = r.source_url))`;
  // Lo que ha leído la IA no es de nadie: no lleva autor. Lo escrito a mano es de quien lo creó, aunque lo publique otro.
  // Si alguien cambia lo leído, o lo de otra persona, consta como modificado por él.
  function credit(row, { edited, origin, createdBy = row.added_by }) {
    const isRead = Boolean(row.source_url || origin);
    if (edited && (isRead || createdBy !== row.added_by)) return { author: row.added_by_name, modified: true };
    return { author: isRead ? null : row.creator ?? row.added_by_name, modified: false };
  }
  function toDiscover(row) {
    if (!row) return row;
    const { createdBy, ...recipe } = JSON.parse(row.data);
    return { ...recipe, id: row.id, recipeId: row.recipe_id, sourceUrl: row.source_url, same: row.same, ...credit(row, { createdBy, ...recipe }), hidden: Boolean(row.hidden) };
  }

  function createCookbook(name, ownerId, personal = 0) {
    const id = run('INSERT INTO cookbooks (name, owner_id, personal) VALUES (?, ?, ?)', name, ownerId, personal).lastInsertRowid;
    run('INSERT INTO members VALUES (?, ?)', id, ownerId);
    return id;
  }

  const api = {
    ...createCalendars({ get, all, run, transaction }),
    ...createReads({ get, run, transaction }),

    // Cuentas
    findUser: (username) => get('SELECT * FROM users WHERE username = ?', username),
    createUser: (username, password, isAdmin = false) =>
      transaction(() => {
        const id = run('INSERT INTO users (username, password, is_admin) VALUES (?, ?, ?)', username, password, isAdmin ? 1 : 0).lastInsertRowid;
        createCookbook('Mis recetas', id, 1);
        return id;
      }),
    makeAdmin: (id) => run('UPDATE users SET is_admin = 1 WHERE id = ?', id),
    users: () => all('SELECT id, username, is_admin AS isAdmin FROM users ORDER BY username').map((u) => ({ ...u, isAdmin: Boolean(u.isAdmin) })),
    setUsername: (id, username) => run('UPDATE users SET username = ? WHERE id = ?', username, id),
    setLanguage: (id, language) => run('UPDATE users SET language = ? WHERE id = ?', language, id),
    addInvitation(codeHash, userId, expiresAt) {
      run('DELETE FROM invitations WHERE expires_at <= ?', Date.now());
      run('INSERT INTO invitations (code_hash, created_by, expires_at) VALUES (?, ?, ?)', codeHash, userId, expiresAt);
    },
    hasInvitation: (codeHash) => Boolean(get('SELECT 1 FROM invitations WHERE code_hash = ? AND expires_at > ?', codeHash, Date.now())),
    useInvitation: (codeHash) => run('DELETE FROM invitations WHERE code_hash = ? AND expires_at > ?', codeHash, Date.now()).changes > 0,
    invitations: () =>
      all('SELECT i.id, i.expires_at AS expiresAt, u.username AS createdBy FROM invitations i JOIN users u ON u.id = i.created_by WHERE expires_at > ? ORDER BY i.id DESC', Date.now()),
    removeInvitation: (id) => run('DELETE FROM invitations WHERE id = ?', id).changes > 0,
    // Cierra las demás sesiones: quien supiera la contraseña anterior se queda fuera.
    setPassword: (id, password, keepSession = '') =>
      transaction(() => {
        run('UPDATE users SET password = ? WHERE id = ?', password, id);
        run('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?', id, keepSession);
      }),
    addSession(tokenHash, userId, expiresAt) {
      run('DELETE FROM sessions WHERE expires_at < ?', Date.now());
      run('INSERT INTO sessions VALUES (?, ?, ?)', tokenHash, userId, expiresAt);
    },
    sessionUser(tokenHash) {
      const user = get(
        'SELECT u.id, u.username, u.is_admin AS isAdmin, u.language FROM sessions s JOIN users u ON u.id = s.user_id WHERE token_hash = ? AND expires_at > ?',
        tokenHash, Date.now(),
      );
      return user && { ...user, isAdmin: Boolean(user.isAdmin) };
    },
    removeSession: (tokenHash) => run('DELETE FROM sessions WHERE token_hash = ?', tokenHash),

    // Recetarios: toda lectura pasa por la cuenta, así que solo se ven aquellos a los que pertenece.
    cookbooks: (userId) => all(`${COOKBOOKS} ORDER BY c.personal DESC, c.name`, userId).map(toCookbook),
    cookbook: (id, userId) => toCookbook(get(`${COOKBOOKS} WHERE c.id = ?`, userId, id)),
    personalCookbook: (userId) => toCookbook(get(`${COOKBOOKS} WHERE c.personal = 1`, userId)),
    createCookbook: (name, ownerId) => transaction(() => createCookbook(name, ownerId)),
    removeCookbook: (id) => run('DELETE FROM cookbooks WHERE id = ?', id),
    members: (id) => all('SELECT u.id, u.username FROM members m JOIN users u ON u.id = m.user_id WHERE cookbook_id = ? ORDER BY u.username', id),
    addMember: (id, userId) => run('INSERT OR IGNORE INTO members VALUES (?, ?)', id, userId),
    // Quien sale del recetario tampoco puede seguir enseñando sus recetas en un calendario.
    removeMember: (id, userId) =>
      transaction(() => {
        run('UPDATE entries SET recipe_id = NULL WHERE added_by = ? AND recipe_id IN (SELECT id FROM recipes WHERE cookbook_id = ?)', userId, id);
        return run('DELETE FROM members WHERE cookbook_id = ? AND user_id = ?', id, userId).changes > 0;
      }),

    // Recetas: la búsqueda no distingue tildes ni mayúsculas y exige todas las palabras.
    recipes(cookbookId, query = '') {
      const words = fold(query).split(/\s+/).filter(Boolean);
      const where = words.map(() => ' AND instr(r.search, ?) > 0').join('');
      return all(`${RECIPES} WHERE r.cookbook_id = ?${where} ORDER BY r.id DESC`, cookbookId, ...words).map(toRecipe);
    },
    allRecipes: (userId) =>
      all(`${RECIPES} JOIN members m ON m.cookbook_id = r.cookbook_id AND m.user_id = ? ORDER BY r.id DESC`, userId).map(toRecipe),
    // Se puede leer si está en uno de sus recetarios o puesta en uno de sus calendarios.
    recipe: (id, userId) =>
      toRecipe(get(
        `${RECIPES} WHERE r.id = ? AND (
          EXISTS (SELECT 1 FROM members WHERE cookbook_id = r.cookbook_id AND user_id = ?)
          OR EXISTS (SELECT 1 FROM entries e JOIN calendar_members m ON m.calendar_id = e.calendar_id WHERE e.recipe_id = r.id AND m.user_id = ?))`,
        id, userId, userId,
      )),
    findByUrl: (cookbookId, url) => toRecipe(get(`${RECIPES} WHERE r.cookbook_id = ? AND r.source_url = ?`, cookbookId, url)),
    // Un enlace que ya está en otro recetario sin cambios es la misma receta.
    addRecipe(recipe, { cookbookId, userId, sourceUrl = null }) {
      const twin = sourceUrl && get(`SELECT id FROM recipes WHERE source_url = ? AND ${UNEDITED} ORDER BY id DESC`, sourceUrl);
      if (twin) return api.copyRecipe(twin.id, cookbookId, userId);
      const id = run(
        `INSERT INTO recipes (cookbook_id, added_by, source_url, data, search, same) VALUES (?, ?, ?, ?, ?, ${NEW_SAME})`,
        cookbookId, userId, sourceUrl, JSON.stringify(recipe), searchText(recipe),
      ).lastInsertRowid;
      return toRecipe(get(`${RECIPES} WHERE r.id = ?`, id));
    },
    // Al editarla deja de ser la misma que en los demás recetarios, que siguen como estaban.
    updateRecipe(id, recipe) {
      run(`UPDATE recipes SET base = data, base_same = same WHERE id = ? AND base IS NULL AND ${UNEDITED}`, id);
      run(`UPDATE recipes SET data = ?, search = ?, same = ${NEW_SAME} WHERE id = ?`, JSON.stringify(recipe), searchText(recipe), id);
    },
    // Una lectura nueva vale para todos los recetarios donde nadie la haya cambiado.
    rereadRecipe(id, recipe) {
      const { same } = get(`SELECT ${NEW_SAME} AS same`);
      run(
        `UPDATE recipes SET data = ?, search = ?, same = ?, base = NULL, base_same = NULL WHERE id = ? OR (source_url = (SELECT source_url FROM recipes WHERE id = ?) AND ${UNEDITED})`,
        JSON.stringify(recipe), searchText(recipe), same, id, id,
      );
    },
    setNutrition: (id, nutrition) =>
      run("UPDATE recipes SET data = json_set(data, '$.nutrition', json(?)) WHERE same = (SELECT same FROM recipes WHERE id = ?)", JSON.stringify(nutrition), id),
    // Quien la copia desde un enlace o un calendario se lleva lo que ve, no lo que decía antes de editarla.
    copyRecipe(id, cookbookId, userId) {
      const { lastInsertRowid } = run(
        `INSERT INTO recipes (cookbook_id, added_by, source_url, data, search, same, base, base_same)
         SELECT ?1, ?2, source_url, data, search, same, iif(mine, base, NULL), iif(mine, base_same, NULL)
         FROM (SELECT *, EXISTS (SELECT 1 FROM members m WHERE m.cookbook_id = r.cookbook_id AND m.user_id = ?2) AS mine FROM recipes r WHERE id = ?3)`,
        cookbookId, userId, id,
      );
      return toRecipe(get(`${RECIPES} WHERE r.id = ?`, lastInsertRowid));
    },
    // La original de una receta editada, como esté ahora en otro recetario o como se guardó. Sin editar, no hay.
    originalOf(id) {
      const row = get(`SELECT source_url, base, base_same FROM recipes WHERE id = ? AND NOT ${UNEDITED}`, id);
      if (!row) return null;
      const found = get('SELECT data, same FROM recipes WHERE same = ?', row.base_same)
        ?? (row.source_url && get(`SELECT data, same FROM recipes WHERE source_url = ? AND ${UNEDITED} ORDER BY id DESC`, row.source_url))
        ?? (row.source_url && get('SELECT data, NULL AS same FROM originals WHERE url = ?', row.source_url))
        ?? (row.base && { data: row.base, same: row.base_same });
      return found ? { recipe: { ...JSON.parse(found.data), sourceUrl: row.source_url }, same: found.same } : null;
    },
    // Se quita la versión editada y en su sitio queda la original.
    restoreOriginal(id) {
      const original = api.originalOf(id);
      if (!original) return false;
      const { recipe: { sourceUrl, ...recipe }, same } = original;
      run(`UPDATE recipes SET data = ?, search = ?, same = coalesce(?, ${NEW_SAME}), base = NULL, base_same = NULL WHERE id = ?`, JSON.stringify(recipe), searchText(recipe), same, id);
      return true;
    },
    translation(recipe, language) {
      const row = get('SELECT data FROM translations WHERE hash = ? AND language = ?', textHash(recipe), language);
      return row ? JSON.parse(row.data) : null;
    },
    saveTranslation(recipe, language, translated) {
      run('INSERT OR REPLACE INTO translations VALUES (?, ?, ?)', textHash(recipe), language, JSON.stringify(translated));
      run('UPDATE recipes SET search = ? WHERE same = ?', searchText(recipe), recipe.same);
    },
    // Descubrir, de lo último publicado a lo primero.
    discover({ query = '', before = null, hidden = false, limit }) {
      const words = fold(query).split(/\s+/).filter(Boolean);
      const found = [];
      for (const row of db.prepare(`${DISCOVER} AND (d.hidden = 0 OR ?) AND (? IS NULL OR d.id < ?) ORDER BY d.id DESC`).iterate(hidden ? 1 : 0, before, before)) {
        const recipe = toDiscover(row);
        if (words.length) {
          const text = searchText(recipe);
          if (!words.every((w) => text.includes(w))) continue;
        }
        if (found.push(recipe) >= limit) break;
      }
      return found;
    },
    discovered: (id) => toDiscover(get(`${DISCOVER} AND d.id = ?`, id)),
    // De un enlace se publica lo leído, una sola vez; de lo demás, la receta de quien la añadió.
    publish({ id, sourceUrl, edited }) {
      if (sourceUrl && !edited && api.original(sourceUrl)) run('INSERT OR IGNORE INTO discover (url) VALUES (?)', sourceUrl);
      else run('INSERT OR IGNORE INTO discover (recipe_id) VALUES (?)', id);
    },
    publication: (recipeId) => get('SELECT id, hidden FROM discover WHERE recipe_id = ?', recipeId),
    unpublish: (recipeId) => run('DELETE FROM discover WHERE recipe_id = ? AND hidden = 0', recipeId),
    hideDiscovered: (id, hidden) => run('UPDATE discover SET hidden = ? WHERE id = ?', hidden ? 1 : 0, id).changes > 0,
    // Enlaces leídos antes de que existiera Descubrir, cuando no se avisaba de que se publicaban.
    unpublishedOriginals: () => get('SELECT count(*) AS n FROM originals WHERE url NOT IN (SELECT url FROM discover WHERE url IS NOT NULL)').n,
    publishOriginals: () => run('INSERT OR IGNORE INTO discover (url) SELECT url FROM originals ORDER BY rowid'),
    // La que ya tiene esa persona, si la tiene.
    ownCopy: ({ sourceUrl, same }, userId) =>
      toRecipe(get(`${RECIPES} JOIN members m ON m.cookbook_id = r.cookbook_id AND m.user_id = ? WHERE r.source_url = ? OR r.same = ? ORDER BY r.id`, userId, sourceUrl, same)),
    // Recetas en otro idioma que esperan a que un administrador las traduzca al español. Cada una sale una vez.
    pendingTranslations: () =>
      all(`SELECT max(id) AS id, source_url AS sourceUrl, data FROM recipes WHERE json_extract(data, '$.language') NOT LIKE 'es%' GROUP BY same ORDER BY 1 DESC`)
        .map(({ data, ...row }) => ({ ...row, recipe: JSON.parse(data) }))
        .filter(({ recipe }) => ![null, 'es'].includes(baseLanguage(recipe.language))
          && !get("SELECT 1 FROM translations WHERE hash = ?1 AND language = 'es' UNION SELECT 1 FROM untranslated WHERE hash = ?1", textHash(recipe)))
        .map(({ id, sourceUrl, recipe }) => ({ id, sourceUrl, title: recipe.title, image: recipe.image, language: baseLanguage(recipe.language) })),
    skipTranslation: (recipe) => run('INSERT OR IGNORE INTO untranslated VALUES (?)', textHash(recipe)),
    // En qué otros recetarios suyos está la misma receta.
    alsoIn: (id, userId) =>
      all(`SELECT c.name FROM recipes r JOIN cookbooks c ON c.id = r.cookbook_id JOIN members m ON m.cookbook_id = c.id AND m.user_id = ?
           WHERE r.id <> ? AND r.same = (SELECT same FROM recipes WHERE id = ?) ORDER BY c.id`, userId, id, id).map((c) => c.name),
    original(url) {
      const row = get('SELECT data FROM originals WHERE url = ?', url);
      return row && JSON.parse(row.data);
    },
    saveOriginal: (url, recipe) => run('INSERT INTO originals VALUES (?, ?) ON CONFLICT (url) DO UPDATE SET data = excluded.data', url, JSON.stringify(recipe)),
    // Todo lo del servidor, sin mirar de quién es: solo para administradores.
    // Las originales, cada una con los recetarios en los que está y las modificadas que salen de ella, y aparte las modificadas.
    // «view» dice dónde se abre: una original puede quedar solo guardada, sin estar ya en ningún recetario.
    everyRecipe() {
      const groups = new Map();
      for (const { same, baseSame, edited, addedBy, cookbookName, owner, ...recipe } of all(
        `SELECT r.id, r.same, r.base_same AS baseSame, json_extract(r.data, '$.edited') AS edited, json_extract(r.data, '$.title') AS title, json_extract(r.data, '$.image') AS image, r.source_url AS sourceUrl,
           u.username AS addedBy, c.name AS cookbookName, o.username AS owner
         FROM recipes r JOIN cookbooks c ON c.id = r.cookbook_id JOIN users o ON o.id = c.owner_id LEFT JOIN users u ON u.id = r.added_by
         ORDER BY r.id DESC`,
      )) {
        if (!groups.has(same)) groups.set(same, { recipe: { ...recipe, view: 'receta', places: [] }, same, baseSame, edited });
        groups.get(same).recipe.places.push({ addedBy, cookbookName, owner });
      }
      const originals = [];
      const known = new Map(); // Por grupo y por enlace.
      const addOriginal = (original, ...keys) => {
        originals.push(original);
        for (const key of keys) if (key && !known.has(key)) known.set(key, original);
      };
      const list = [...groups.values()];
      for (const { recipe, same, edited } of list) if (!edited) addOriginal({ ...recipe, same, versions: [] }, same, recipe.sourceUrl);
      const modified = list.filter((g) => g.edited).map(({ recipe, baseSame }) => {
        const find = () => known.get(baseSame) ?? known.get(recipe.sourceUrl);
        const saved = !find() && api.originalOf(recipe.id)?.recipe;
        if (saved) {
          addOriginal({ id: recipe.id, title: saved.title, image: saved.image, sourceUrl: recipe.sourceUrl, view: 'original', places: [], versions: [] }, baseSame, recipe.sourceUrl);
        }
        const original = find();
        original?.versions.push({ id: recipe.id, title: recipe.title, places: recipe.places });
        return { ...recipe, originalTitle: original?.title ?? null };
      });
      for (const { url, ...saved } of all("SELECT rowid AS id, url, json_extract(data, '$.title') AS title, json_extract(data, '$.image') AS image FROM originals ORDER BY rowid DESC")) {
        if (!known.has(url)) addOriginal({ ...saved, sourceUrl: url, view: 'guardada', places: [], versions: [] }, url);
      }
      return { originals, modified };
    },
    places: (id) =>
      all(`SELECT c.name AS cookbookName, o.username AS owner, u.username AS addedBy
           FROM recipes r JOIN cookbooks c ON c.id = r.cookbook_id JOIN users o ON o.id = c.owner_id LEFT JOIN users u ON u.id = r.added_by
           WHERE r.same = (SELECT same FROM recipes WHERE id = ?) ORDER BY r.id DESC`, id),
    anyRecipe: (id) => toRecipe(get(`${RECIPES} WHERE r.id = ?`, id)),
    originalById(id) {
      const row = get('SELECT url, data FROM originals WHERE rowid = ?', id);
      return row && { ...JSON.parse(row.data), sourceUrl: row.url };
    },
    requestReread: (recipeId, userId) => run('INSERT OR IGNORE INTO reread_requests (recipe_id, user_id) VALUES (?, ?)', recipeId, userId),
    hasRereadRequest: (recipeId) => Boolean(get('SELECT 1 FROM reread_requests WHERE recipe_id = ?', recipeId)),
    rereadRequests: () =>
      all(`SELECT q.id, q.recipe_id AS recipeId, q.user_id AS userId, u.username, r.source_url AS sourceUrl, r.cookbook_id AS cookbookId,
             json_extract(r.data, '$.title') AS title, json_extract(r.data, '$.image') AS image
           FROM reread_requests q JOIN recipes r ON r.id = q.recipe_id JOIN users u ON u.id = q.user_id ORDER BY q.id`),
    // Al releer una receta quedan atendidas las peticiones de todas sus copias.
    attendRequests: (recipeId) => run('DELETE FROM reread_requests WHERE recipe_id IN (SELECT id FROM recipes WHERE same = (SELECT same FROM recipes WHERE id = ?))', recipeId),
    // Lo mismo para calcular las calorías. Si entretanto alguien las ha puesto a mano, ya no hace falta y no sale.
    requestNutrition: (recipeId, userId) => run('INSERT OR IGNORE INTO nutrition_requests (recipe_id, user_id) VALUES (?, ?)', recipeId, userId),
    hasNutritionRequest: (recipeId) => Boolean(get('SELECT 1 FROM nutrition_requests WHERE recipe_id = ?', recipeId)),
    nutritionRequests: () =>
      all(`SELECT q.id, q.recipe_id AS recipeId, u.username, json_extract(r.data, '$.title') AS title, json_extract(r.data, '$.image') AS image
           FROM nutrition_requests q JOIN recipes r ON r.id = q.recipe_id JOIN users u ON u.id = q.user_id
           WHERE json_extract(r.data, '$.nutrition') IS NULL ORDER BY q.id`),
    attendNutrition: (recipeId) => run('DELETE FROM nutrition_requests WHERE recipe_id IN (SELECT id FROM recipes WHERE same = (SELECT same FROM recipes WHERE id = ?))', recipeId),
    removeRereadRequest: (id) => run('DELETE FROM reread_requests WHERE id = ?', id).changes > 0,
    shareToken: (id) => get('SELECT token FROM shares WHERE recipe_id = ?', id)?.token ?? null,
    share(id, token) {
      run('INSERT OR IGNORE INTO shares VALUES (?, ?)', id, token);
      return api.shareToken(id);
    },
    unshare: (id) => run('DELETE FROM shares WHERE recipe_id = ?', id),
    sharedRecipe: (token) => toRecipe(get(`${RECIPES} JOIN shares s ON s.recipe_id = r.id WHERE s.token = ?`, token)),
    addPhoto(data) {
      const id = createHash('sha256').update(data).digest('hex');
      run('INSERT OR IGNORE INTO photos VALUES (?, ?)', id, data);
      return PHOTO_PATH + id;
    },
    photo: (id) => get('SELECT data FROM photos WHERE id = ?', id)?.data,
    removeRecipe: (id) => run('DELETE FROM recipes WHERE id = ?', id),

    // Cola de lectura
    addJob: ({ userId, cookbookId, recipeId = null, link = null, payload = {}, title, image = null }) =>
      Number(run(
        'INSERT INTO jobs (user_id, cookbook_id, recipe_id, link, payload, title, image) VALUES (?, ?, ?, ?, ?, ?, ?)',
        userId, cookbookId, recipeId, link, JSON.stringify(payload), title, image,
      ).lastInsertRowid),
    job: (id) => get(`SELECT ${JOB} FROM jobs WHERE id = ?`, id),
    jobPayload: (id) => JSON.parse(get('SELECT payload FROM jobs WHERE id = ?', id).payload),
    jobs: (userId) => all(`SELECT ${JOB} FROM jobs WHERE user_id = ? ORDER BY id DESC`, userId),
    nextJob() {
      const job = get(`SELECT ${JOB} FROM jobs WHERE status = 'queued' ORDER BY id LIMIT 1`);
      return job && { ...job, payload: api.jobPayload(job.id) };
    },
    updateJob(id, changes) {
      for (const [field, value] of Object.entries(changes)) {
        if (!JOB_FIELDS.includes(field)) throw new Error(`Campo desconocido: ${field}`);
        run(`UPDATE jobs SET ${field} = ? WHERE id = ?`, value, id);
      }
    },
    removeJob: (id) => run('DELETE FROM jobs WHERE id = ?', id),
    pauseJobs: () => run("UPDATE jobs SET status = 'queued', attempts = max(attempts - 1, 0) WHERE status = 'reading'"),
    recoverJobs(maxAttempts) {
      run("UPDATE jobs SET status = 'failed', error = 'El servidor se paró al leerla. Puede que le falte memoria.' WHERE status = 'reading' AND attempts >= ?", maxAttempts);
      run("UPDATE jobs SET status = 'queued' WHERE status = 'reading'");
    },
    close: () => db.close(),
  };
  return api;
}
