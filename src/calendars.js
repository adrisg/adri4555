// Calendarios de comidas en la base de datos. Son independientes de los recetarios y tienen su propia gente.
export const CALENDAR_TABLES = `
  CREATE TABLE IF NOT EXISTS calendars (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    owner_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS calendar_members (
    calendar_id INTEGER NOT NULL REFERENCES calendars ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE,
    is_admin INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (calendar_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS meals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    calendar_id INTEGER NOT NULL REFERENCES calendars ON DELETE CASCADE,
    name TEXT NOT NULL,
    position INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    calendar_id INTEGER NOT NULL REFERENCES calendars ON DELETE CASCADE,
    day TEXT NOT NULL,
    meal_id INTEGER NOT NULL REFERENCES meals ON DELETE CASCADE,
    recipe_id INTEGER REFERENCES recipes ON DELETE SET NULL,
    title TEXT NOT NULL,
    added_by INTEGER REFERENCES users ON DELETE SET NULL
  );
  CREATE TABLE IF NOT EXISTS reactions (
    entry_id INTEGER NOT NULL REFERENCES entries ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE,
    reaction TEXT NOT NULL,
    PRIMARY KEY (entry_id, user_id)
  );
  -- Lo ya comprado de cada plato, por el texto del ingrediente: si cambia la receta, vuelve a la lista.
  CREATE TABLE IF NOT EXISTS bought (
    entry_id INTEGER NOT NULL REFERENCES entries ON DELETE CASCADE,
    line TEXT NOT NULL,
    PRIMARY KEY (entry_id, line)
  );
  -- Lo que se añade a mano a la lista de la compra. No es de ninguna fecha.
  CREATE TABLE IF NOT EXISTS shopping_extras (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    calendar_id INTEGER NOT NULL REFERENCES calendars ON DELETE CASCADE,
    text TEXT NOT NULL,
    bought INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS entries_by_day ON entries (calendar_id, day);
  CREATE INDEX IF NOT EXISTS entries_by_recipe ON entries (recipe_id);
`;

export const REACTIONS = ['😋', '❤️', '👍', '👎'];
const DEFAULT_MEALS = ['Comida', 'Cena'];

export function createCalendars({ get, all, run, transaction }) {
  const CALENDARS = `SELECT c.id, c.name, c.owner_id AS ownerId, (SELECT count(*) FROM calendar_members WHERE calendar_id = c.id) AS memberCount,
      (c.owner_id = m.user_id OR m.is_admin) AS canManage
    FROM calendars c JOIN calendar_members m ON m.calendar_id = c.id AND m.user_id = ?`;
  const meals = (id) => all('SELECT id, name FROM meals WHERE calendar_id = ? ORDER BY position', id);
  const withMeals = (row) => row && { ...row, canManage: Boolean(row.canManage), meals: meals(row.id) };

  return {
    calendars: (userId) => all(`${CALENDARS} ORDER BY c.id`, userId).map(withMeals),
    calendar: (id, userId) => withMeals(get(`${CALENDARS} WHERE c.id = ?`, userId, id)),
    createCalendar: (name, ownerId) =>
      transaction(() => {
        const id = Number(run('INSERT INTO calendars (name, owner_id) VALUES (?, ?)', name, ownerId).lastInsertRowid);
        run('INSERT INTO calendar_members (calendar_id, user_id) VALUES (?, ?)', id, ownerId);
        DEFAULT_MEALS.forEach((meal, i) => run('INSERT INTO meals (calendar_id, name, position) VALUES (?, ?, ?)', id, meal, i));
        return id;
      }),
    // Las comidas conservan su id al cambiar de nombre u orden, y con él lo planificado. Las que faltan se borran.
    updateCalendar: (id, name, list) =>
      transaction(() => {
        run('UPDATE calendars SET name = ? WHERE id = ?', name, id);
        for (const old of meals(id)) if (!list.some((m) => m.id === old.id)) run('DELETE FROM meals WHERE id = ?', old.id);
        list.forEach((meal, i) => {
          if (meal.id) run('UPDATE meals SET name = ?, position = ? WHERE id = ? AND calendar_id = ?', meal.name, i, meal.id, id);
          else run('INSERT INTO meals (calendar_id, name, position) VALUES (?, ?, ?)', id, meal.name, i);
        });
      }),
    removeCalendar: (id) => run('DELETE FROM calendars WHERE id = ?', id),
    calendarMembers: (id) =>
      all('SELECT u.id, u.username, m.is_admin AS isAdmin FROM calendar_members m JOIN users u ON u.id = m.user_id WHERE calendar_id = ? ORDER BY u.username', id)
        .map((m) => ({ ...m, isAdmin: Boolean(m.isAdmin) })),
    setCalendarAdmin: (id, userId, isAdmin) =>
      run('UPDATE calendar_members SET is_admin = ? WHERE calendar_id = ? AND user_id = ?', isAdmin ? 1 : 0, id, userId).changes > 0,
    addCalendarMember: (id, userId) => run('INSERT OR IGNORE INTO calendar_members (calendar_id, user_id) VALUES (?, ?)', id, userId),
    // Al salir, sus recetas dejan de verse desde el calendario; queda el nombre de lo planificado.
    removeCalendarMember: (id, userId) =>
      transaction(() => {
        run('UPDATE entries SET recipe_id = NULL WHERE calendar_id = ? AND added_by = ?', id, userId);
        run('DELETE FROM reactions WHERE user_id = ? AND entry_id IN (SELECT id FROM entries WHERE calendar_id = ?)', userId, id);
        return run('DELETE FROM calendar_members WHERE calendar_id = ? AND user_id = ?', id, userId).changes > 0;
      }),

    entries: (id, from, to) =>
      all(
        `SELECT e.id, e.day, e.meal_id AS mealId, e.recipe_id AS recipeId, coalesce(json_extract(r.data, '$.title'), e.title) AS title,
           json_extract(r.data, '$.image') AS image, json_extract(r.data, '$.totalMinutes') AS minutes, json_extract(r.data, '$.nutrition.calories') AS calories, u.username AS addedBy,
           (SELECT json_group_array(json_object('userId', x.user_id, 'username', y.username, 'reaction', x.reaction))
            FROM reactions x JOIN users y ON y.id = x.user_id WHERE x.entry_id = e.id) AS reactions
         FROM entries e LEFT JOIN recipes r ON r.id = e.recipe_id LEFT JOIN users u ON u.id = e.added_by
         WHERE e.calendar_id = ? AND e.day BETWEEN ? AND ? ORDER BY e.id`,
        id, from, to,
      ).map((e) => ({ ...e, reactions: JSON.parse(e.reactions) })),
    addEntry: ({ calendarId, day, mealId, recipeId = null, title, userId }) =>
      Number(run(
        'INSERT INTO entries (calendar_id, day, meal_id, recipe_id, title, added_by) VALUES (?, ?, ?, ?, ?, ?)',
        calendarId, day, mealId, recipeId, title, userId,
      ).lastInsertRowid),
    // Una reacción por persona y comida; null la quita.
    react(calendarId, entryId, userId, reaction) {
      if (!get('SELECT 1 FROM entries WHERE calendar_id = ? AND id = ?', calendarId, entryId)) return false;
      if (reaction) run('INSERT OR REPLACE INTO reactions VALUES (?, ?, ?)', entryId, userId, reaction);
      else run('DELETE FROM reactions WHERE entry_id = ? AND user_id = ?', entryId, userId);
      return true;
    },
    entry: (calendarId, id) => get('SELECT id, recipe_id AS recipeId FROM entries WHERE calendar_id = ? AND id = ?', calendarId, id),
    bought: (entryId) => new Set(all('SELECT line FROM bought WHERE entry_id = ?', entryId).map((b) => b.line)),
    setBought: (list, isBought) =>
      transaction(() => {
        for (const [entryId, line] of list) run(isBought ? 'INSERT OR IGNORE INTO bought VALUES (?, ?)' : 'DELETE FROM bought WHERE entry_id = ? AND line = ?', entryId, line);
      }),
    extras: (id) => all('SELECT id, text, bought FROM shopping_extras WHERE calendar_id = ? ORDER BY id', id).map((e) => ({ ...e, bought: Boolean(e.bought) })),
    addExtra: (id, text) => Number(run('INSERT INTO shopping_extras (calendar_id, text) VALUES (?, ?)', id, text).lastInsertRowid),
    setExtra: (calendarId, id, isBought) => run('UPDATE shopping_extras SET bought = ? WHERE calendar_id = ? AND id = ?', isBought ? 1 : 0, calendarId, id).changes > 0,
    removeExtra: (calendarId, id) => run('DELETE FROM shopping_extras WHERE calendar_id = ? AND id = ?', calendarId, id).changes > 0,
    removeEntry: (calendarId, id) => run('DELETE FROM entries WHERE calendar_id = ? AND id = ?', calendarId, id).changes > 0,
  };
}
