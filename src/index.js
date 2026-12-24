import { createAi } from './ai.js';
import { openDb } from './db.js';
import { fetchPage } from './fetch-page.js';
import { createImporter } from './import.js';
import { createApp } from './server.js';

const { INVITE_CODE, ANTHROPIC_API_KEY, AI_MODEL, PORT = 3000, DB_PATH = 'data/recetas.db' } = process.env;
if (!INVITE_CODE) {
  console.error('Falta INVITE_CODE: elige el código que pedirá la app para crear cuentas (mira .env.example).');
  process.exit(1);
}
if (!ANTHROPIC_API_KEY) console.warn('Sin ANTHROPIC_API_KEY: solo se leerán webs con datos de receta.');

const db = openDb(DB_PATH);
const extract = createAi({ apiKey: ANTHROPIC_API_KEY, model: AI_MODEL || undefined });
const server = createApp({ db, inviteCode: INVITE_CODE, importRecipe: createImporter({ db, extract, fetchPage }) });
server.listen(PORT, () => console.log(`Recetario en http://localhost:${PORT}`));

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => {
      db.close();
      process.exit(0);
    });
    server.closeIdleConnections();
  });
}
