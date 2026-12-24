import { createAi } from './ai.js';
import { openDb } from './db.js';
import { fetchPage } from './fetch-page.js';
import { createImporter } from './import.js';
import { createQueue } from './queue.js';
import { createApp } from './server.js';
import { createVideoReader } from './video.js';

const { INVITE_CODE, ADMIN_CODE, ANTHROPIC_API_KEY, AI_MODEL, YTDLP_PATH, MEDIA_PYTHON, WHISPER_DIR, PORT = 3000, DB_PATH = 'data/recetas.db' } = process.env;
if (!INVITE_CODE) {
  console.error('Falta INVITE_CODE: elige el código que pedirá la app para crear cuentas (mira .env.example).');
  process.exit(1);
}
if (ADMIN_CODE === INVITE_CODE) {
  console.error('ADMIN_CODE e INVITE_CODE no pueden ser iguales: cualquiera con invitación sería administrador.');
  process.exit(1);
}
if (!ANTHROPIC_API_KEY) console.warn('Sin ANTHROPIC_API_KEY: solo se leerán webs con datos de receta.');

const db = openDb(DB_PATH);
const extract = createAi({ apiKey: ANTHROPIC_API_KEY, model: AI_MODEL || undefined });
const importer = createImporter({ db, extract, fetchPage, readVideo: createVideoReader({ command: YTDLP_PATH || undefined, python: MEDIA_PYTHON, whisperDir: WHISPER_DIR }) });
const queue = createQueue({ db, importer });
const server = createApp({ db, inviteCode: INVITE_CODE, adminCode: ADMIN_CODE, queue });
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
