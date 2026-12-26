import { createAi } from './ai.js';
import { openDb } from './db.js';
import { fetchImage, fetchPage } from './fetch-page.js';
import { createImporter } from './import.js';
import { createQueue } from './queue.js';
import { createApp } from './server.js';
import { createUpdates } from './updates.js';
import { createVideoReader } from './video.js';

const { ANTHROPIC_API_KEY, AI_MODEL, YTDLP_PATH, MEDIA_PYTHON, WHISPER_DIR, UPDATE_DIR, PORT = 3000, DB_PATH = 'data/recetas.db' } = process.env;
if (!ANTHROPIC_API_KEY) console.warn('Sin ANTHROPIC_API_KEY: solo se leerán webs con datos de receta.');

const db = openDb(DB_PATH);
if (!db.users().some((u) => u.isAdmin)) console.warn('Aún no hay administrador. Créalo con: npm run admin');
const { extract, estimateNutrition, translate } = createAi({ apiKey: ANTHROPIC_API_KEY, model: AI_MODEL || undefined });
const importer = createImporter({ db, extract, fetchPage, fetchImage, readVideo: createVideoReader({ command: YTDLP_PATH || undefined, python: MEDIA_PYTHON, whisperDir: WHISPER_DIR }) });
const queue = createQueue({ db, importer });
const server = createApp({ db, estimateNutrition, translate, updates: createUpdates(UPDATE_DIR), queue });
queue.start();
server.listen(PORT, () => console.log(`Recetario en http://localhost:${PORT}`));

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    queue.stop();
    server.close(() => {
      db.close();
      process.exit(0);
    });
    server.closeIdleConnections();
  });
}
