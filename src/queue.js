import { UserError } from './errors.js';

const MAX_PENDING = 30;
const MAX_ATTEMPTS = 2;

// Lee las recetas una a una en segundo plano. La cola está en la base de datos: sobrevive a un reinicio.
export function createQueue({ db, importer }) {
  let running = null;
  let stopped = false;

  async function process(job) {
    const target = { cookbookId: job.cookbookId, userId: job.userId };
    // Puede que mientras esperaba haya dejado de pertenecer al recetario.
    if (!db.cookbook(job.cookbookId, job.userId)) return db.removeJob(job.id);
    const progress = (changes) => db.updateJob(job.id, changes);
    try {
      const isWanted = () => Boolean(db.job(job.id));
      if (job.recipeId) {
        const old = db.recipe(job.recipeId, job.userId);
        if (old?.sourceUrl) {
          const fresh = await importer.readLink(old.sourceUrl, '', progress);
          if (isWanted()) {
            db.rereadRecipe(old.id, { ...fresh, image: fresh.image ?? old.image });
            if (!job.payload.free) db.countRead(job.userId);
          }
        }
      } else {
        // Lo que falla, se descarta o ya había leído otra persona mientras esperaba no cuenta para el límite.
        const alreadyRead = job.link && db.original(job.link);
        const recipe = await importer.importRecipe(job.payload, target, progress, isWanted);
        if (recipe) {
          if (!alreadyRead) db.countRead(job.userId);
          if (job.payload.publish) db.publish(recipe);
        }
      }
      db.removeJob(job.id);
    } catch (err) {
      if (stopped) return;
      if (!(err instanceof UserError)) console.error(err);
      db.updateJob(job.id, { status: 'failed', error: err instanceof UserError ? err.message : 'Algo ha fallado al leer la receta.' });
    }
  }

  async function drain() {
    for (let job; !stopped && (job = db.nextJob()); ) {
      db.updateJob(job.id, { status: 'reading', attempts: job.attempts + 1 });
      await process(job);
    }
  }
  function kick() {
    running ??= drain()
      .catch((err) => console.error(err))
      .finally(() => {
        running = null;
        if (!stopped && db.nextJob()) kick();
      });
  }

  return {
    // Lo que quedó a medias vuelve a la cola, salvo que ya haya tumbado el servidor antes.
    start() {
      db.recoverJobs(MAX_ATTEMPTS);
      kick();
    },
    // Con payload.free no gasta lecturas: la ha autorizado un administrador.
    add(job) {
      if (!job.payload?.free) db.requireReads(job.userId);
      if (db.jobs(job.userId).length >= MAX_PENDING) throw new UserError(429, 'Hay demasiadas recetas en cola. Espera a que se lean algunas.');
      const id = db.addJob(job);
      kick();
      return id;
    },
    retry(id) {
      if (!db.jobPayload(id).free) db.requireReads(db.job(id).userId);
      db.updateJob(id, { status: 'queued', error: null, attempts: 0 });
      kick();
    },
    stop() {
      stopped = true;
      db.pauseJobs();
    },
    idle: () => running ?? Promise.resolve(),
  };
}
