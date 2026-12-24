import { UserError } from './errors.js';

// Cuántas recetas puede leer la IA para cada cuenta al mes. Los administradores no tienen límite.
export const READS_TABLES = `
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS readings (
    user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE,
    at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS readings_by_user ON readings (user_id, at);
`;
const DEFAULT_LIMIT = 30;

function monthStart() {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), 1).getTime();
}

export function createReads({ get, run, transaction }) {
  const defaultLimit = () => Number(get("SELECT value FROM settings WHERE key = 'reads_per_month'")?.value ?? DEFAULT_LIMIT);

  // left descuenta también lo que está en cola, para que no se pueda pedir más de lo que queda.
  function reads(userId) {
    const row = get(
      `SELECT is_admin AS isAdmin, read_limit AS ownLimit, extra_reads AS extra,
         (SELECT count(*) FROM readings WHERE user_id = u.id AND at >= ?) AS used,
         (SELECT count(*) FROM jobs WHERE user_id = u.id AND status <> 'failed') AS pending
       FROM users u WHERE id = ?`,
      monthStart(), userId,
    );
    if (!row) return null;
    const { isAdmin, ownLimit, extra, used, pending } = row;
    const limit = ownLimit ?? defaultLimit();
    return { unlimited: Boolean(isAdmin), limit, ownLimit, extra, used, left: Math.max(0, Math.max(0, limit - used) + extra - pending) };
  }

  return {
    defaultLimit,
    setDefaultLimit: (limit) => run("INSERT OR REPLACE INTO settings VALUES ('reads_per_month', ?)", String(limit)),
    reads,
    setReads: (userId, { limit, extra }) =>
      run('UPDATE users SET read_limit = ?, extra_reads = ? WHERE id = ?', limit, extra, userId).changes > 0,
    requireReads(userId) {
      const { unlimited, left, limit } = reads(userId);
      if (unlimited || left > 0) return;
      throw new UserError(429, `Has llegado a tu límite de lecturas automáticas (${limit} al mes). Pide más a un administrador o escribe la receta a mano.`);
    },
    // Las extra solo se gastan cuando se acaban las del mes.
    countRead: (userId) =>
      transaction(() => {
        const { unlimited, used, limit, extra } = reads(userId);
        if (!unlimited && used >= limit && extra > 0) run('UPDATE users SET extra_reads = extra_reads - 1 WHERE id = ?', userId);
        run('INSERT INTO readings VALUES (?, ?)', userId, Date.now());
      }),
  };
}
