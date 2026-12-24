import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { CALENDAR_TABLES, createCalendars } from './calendars.js';
import { READS_TABLES, createReads } from './reads.js';
import { detectUtensils, fold } from './utensils.js';

// Texto por el que se busca una receta.
const searchText = (recipe) => fold([recipe.title, ...recipe.ingredients, ...(recipe.utensils ?? [])].join('\n'));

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

  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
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
  if (!all('PRAGMA table_info(calendar_members)').some((c) => c.name === 'is_admin')) {
    db.exec('ALTER TABLE calendar_members ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0');
  }
  // Las fotos que ya no usa ninguna receta se limpian al arrancar.
  db.exec(`DELETE FROM photos WHERE '${PHOTO_PATH}' || id NOT IN (
    SELECT json_extract(data, '$.image') FROM recipes WHERE json_extract(data, '$.image') IS NOT NULL)`);

  // Las recetas anteriores a los utensilios los reciben según lo que dicen sus pasos.
  for (const row of all("SELECT id, data FROM recipes WHERE json_type(data, '$.utensils') IS NULL")) {
    const recipe = JSON.parse(row.data);
    recipe.utensils = detectUtensils(recipe);
    run('UPDATE recipes SET data = ?, search = ? WHERE id = ?', JSON.stringify(recipe), searchText(recipe), row.id);
  }

  const RECIPES = `SELECT r.*, u.username AS added_by_name, c.name AS cookbook_name, c.owner_id
    FROM recipes r JOIN cookbooks c ON c.id = r.cookbook_id LEFT JOIN users u ON u.id = r.added_by`;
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
    };
  const JOB = 'id, user_id AS userId, cookbook_id AS cookbookId, recipe_id AS recipeId, link, title, image, status, error, attempts';
  const JOB_FIELDS = ['title', 'image', 'status', 'error', 'attempts'];
  const COOKBOOKS = `SELECT c.id, c.name, c.owner_id AS ownerId, c.personal, o.username AS owner,
      (SELECT count(*) FROM members WHERE cookbook_id = c.id) AS memberCount,
      (SELECT count(*) FROM recipes WHERE cookbook_id = c.id) AS recipeCount
    FROM cookbooks c JOIN users o ON o.id = c.owner_id JOIN members m ON m.cookbook_id = c.id AND m.user_id = ?`;
  const toCookbook = (row) => row && { ...row, personal: Boolean(row.personal) };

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
        'SELECT u.id, u.username, u.is_admin AS isAdmin FROM sessions s JOIN users u ON u.id = s.user_id WHERE token_hash = ? AND expires_at > ?',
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
    addRecipe(recipe, { cookbookId, userId, sourceUrl = null }) {
      const id = run(
        'INSERT INTO recipes (cookbook_id, added_by, source_url, data, search) VALUES (?, ?, ?, ?, ?)',
        cookbookId, userId, sourceUrl, JSON.stringify(recipe), searchText(recipe),
      ).lastInsertRowid;
      return toRecipe(get(`${RECIPES} WHERE r.id = ?`, id));
    },
    updateRecipe(id, recipe) {
      run('UPDATE recipes SET data = ?, search = ? WHERE id = ?', JSON.stringify(recipe), searchText(recipe), id);
    },
    setNutrition: (id, nutrition) => run("UPDATE recipes SET data = json_set(data, '$.nutrition', json(?)) WHERE id = ?", JSON.stringify(nutrition), id),
    copyRecipe(id, cookbookId, userId) {
      const { lastInsertRowid } = run(
        `INSERT INTO recipes (cookbook_id, added_by, source_url, data, search)
         SELECT ?, ?, source_url, data, search FROM recipes WHERE id = ?`,
        cookbookId, userId, id,
      );
      return toRecipe(get(`${RECIPES} WHERE r.id = ?`, lastInsertRowid));
    },
    original(url) {
      const row = get('SELECT data FROM originals WHERE url = ?', url);
      return row && JSON.parse(row.data);
    },
    saveOriginal: (url, recipe) => run('INSERT INTO originals VALUES (?, ?) ON CONFLICT (url) DO UPDATE SET data = excluded.data', url, JSON.stringify(recipe)),
    // Todo lo del servidor, sin mirar de quién es: solo para administradores.
    everyRecipe: () =>
      all(`SELECT r.id, json_extract(r.data, '$.title') AS title, json_extract(r.data, '$.image') AS image, r.source_url AS sourceUrl,
             u.username AS addedBy, c.name AS cookbookName, o.username AS owner
           FROM recipes r JOIN cookbooks c ON c.id = r.cookbook_id JOIN users o ON o.id = c.owner_id LEFT JOIN users u ON u.id = r.added_by
           ORDER BY r.id DESC`),
    anyRecipe: (id) => toRecipe(get(`${RECIPES} WHERE r.id = ?`, id)),
    originals: () =>
      all(`SELECT rowid AS id, json_extract(data, '$.title') AS title, json_extract(data, '$.image') AS image, url AS sourceUrl,
             (SELECT count(*) FROM recipes WHERE source_url = url) AS uses
           FROM originals ORDER BY rowid DESC`),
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
