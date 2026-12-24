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
  CREATE INDEX IF NOT EXISTS entries_by_day ON entries (calendar_id, day);
  CREATE INDEX IF NOT EXISTS entries_by_recipe ON entries (recipe_id);
`;

const DEFAULT_MEALS = ['Comida', 'Cena'];

export function createCalendars({ get, all, run, transaction }) {
  const CALENDARS = `SELECT c.id, c.name, c.owner_id AS ownerId, (SELECT count(*) FROM calendar_members WHERE calendar_id = c.id) AS memberCount
    FROM calendars c JOIN calendar_members m ON m.calendar_id = c.id AND m.user_id = ?`;
  const meals = (id) => all('SELECT id, name FROM meals WHERE calendar_id = ? ORDER BY position', id);
  const withMeals = (row) => row && { ...row, meals: meals(row.id) };

  return {
    calendars: (userId) => all(`${CALENDARS} ORDER BY c.id`, userId).map(withMeals),
    calendar: (id, userId) => withMeals(get(`${CALENDARS} WHERE c.id = ?`, userId, id)),
    createCalendar: (name, ownerId) =>
      transaction(() => {
        const id = Number(run('INSERT INTO calendars (name, owner_id) VALUES (?, ?)', name, ownerId).lastInsertRowid);
        run('INSERT INTO calendar_members VALUES (?, ?)', id, ownerId);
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
      all('SELECT u.id, u.username FROM calendar_members m JOIN users u ON u.id = m.user_id WHERE calendar_id = ? ORDER BY u.username', id),
    addCalendarMember: (id, userId) => run('INSERT OR IGNORE INTO calendar_members VALUES (?, ?)', id, userId),
    // Al salir, sus recetas dejan de verse desde el calendario; queda el nombre de lo planificado.
    removeCalendarMember: (id, userId) =>
      transaction(() => {
        run('UPDATE entries SET recipe_id = NULL WHERE calendar_id = ? AND added_by = ?', id, userId);
        return run('DELETE FROM calendar_members WHERE calendar_id = ? AND user_id = ?', id, userId).changes > 0;
      }),

    entries: (id, from, to) =>
      all(
        `SELECT e.id, e.day, e.meal_id AS mealId, e.recipe_id AS recipeId, coalesce(json_extract(r.data, '$.title'), e.title) AS title,
           json_extract(r.data, '$.image') AS image, u.username AS addedBy
         FROM entries e LEFT JOIN recipes r ON r.id = e.recipe_id LEFT JOIN users u ON u.id = e.added_by
         WHERE e.calendar_id = ? AND e.day BETWEEN ? AND ? ORDER BY e.id`,
        id, from, to,
      ),
    addEntry: ({ calendarId, day, mealId, recipeId = null, title, userId }) =>
      Number(run(
        'INSERT INTO entries (calendar_id, day, meal_id, recipe_id, title, added_by) VALUES (?, ?, ?, ?, ?, ?)',
        calendarId, day, mealId, recipeId, title, userId,
      ).lastInsertRowid),
    removeEntry: (calendarId, id) => run('DELETE FROM entries WHERE calendar_id = ? AND id = ?', calendarId, id).changes > 0,
  };
}
