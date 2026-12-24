import { UserError } from './errors.js';
import { parsePage } from './parse-page.js';
import { isVideoUrl } from './video.js';

const MAX_TEXT = 100_000;
const MIN_TEXT = 80;

export function findUrl(text) {
  const match = /https?:\/\/[^\s<>"]+/i.exec(text ?? '');
  if (!match) return null;
  try {
    const url = new URL(match[0].replace(/[).,;!?]+$/, ''));
    url.hash = '';
    // Parámetros de seguimiento: sin quitarlos, la misma receta se guardaría dos veces.
    const youtube = /(^|\.)(youtube\.com|youtu\.be)$/.test(url.hostname);
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_.*|fbclid|gclid|igsh|igshid)$/i.test(key) || (youtube && key === 'si')) url.searchParams.delete(key);
    }
    return url.href;
  } catch {
    return null;
  }
}

// target indica dónde guardar: { cookbookId, userId }.
export function createImporter({ db, extract, fetchPage, readVideo = async () => null }) {
  async function readLink(link, sharedText = '') {
    if (isVideoUrl(link)) {
      const video = await readVideo(link);
      if (video && (video.description || video.subtitles || video.comments.length)) {
        const text = sections({
          mensaje_compartido: sharedText,
          titulo_del_video: video.title,
          descripcion_del_video: video.description,
          comentarios_del_autor: video.comments.join('\n---\n'),
          subtitulos: video.subtitles,
        });
        return { ...(await extract({ text: limit(text) })), image: video.image };
      }
    }

    let page;
    try {
      page = parsePage((await fetchPage(link)).html, link);
    } catch (err) {
      // Si la página no se deja leer pero el mensaje compartido trae la receta, sirve igual.
      if (!(err instanceof UserError) || sharedText.length < MIN_TEXT) throw err;
      return { ...(await extract({ text: limit(sections({ mensaje_compartido: sharedText })) })), image: null };
    }
    if (!page.recipe) {
      const text = sections({ mensaje_compartido: sharedText, pagina: page.text });
      return { ...(await extract({ text: limit(text) })), image: page.image };
    }

    // La web ya trae la receta: la IA la redacta mejor y, si no está disponible, se guarda tal cual.
    const { image, ...data } = page.recipe;
    const known = { mensaje_compartido: sharedText, datos_de_la_receta: JSON.stringify(data) };
    const full = sections({ ...known, pagina: page.text });
    try {
      return { ...(await extract({ text: full.length > MAX_TEXT ? sections(known) : full })), image };
    } catch (err) {
      if (!(err instanceof UserError)) throw err;
      console.warn('Receta guardada sin IA:', err.message);
      return page.recipe;
    }
  }

  async function importRecipe({ title = '', text = '', url = '', images = [] }, target) {
    if (images.length) {
      return { recipe: db.addRecipe(await extract({ images, text: join(title, text) }), target), existing: false };
    }

    // Muchas apps de Android envían el enlace dentro del texto, no en el campo url.
    const link = findUrl(url) ?? findUrl(text);
    const sharedText = join(title, text.replace(/https?:\/\/\S+/gi, ''));
    if (!link) {
      if (!sharedText) throw new UserError(400, 'No ha llegado nada que leer.');
      return { recipe: db.addRecipe(await extract({ text: limit(sharedText) }), target), existing: false };
    }

    const known = db.findByUrl(target.cookbookId, link);
    if (known) return { recipe: known, existing: true };
    const recipe = await readLink(link, sharedText);
    // Otra petición del mismo enlace puede haber terminado mientras tanto.
    const raced = db.findByUrl(target.cookbookId, link);
    if (raced) return { recipe: raced, existing: true };
    return { recipe: db.addRecipe(recipe, { ...target, sourceUrl: link }), existing: false };
  }

  return { importRecipe, readLink };
}

const join = (...parts) => parts.map((p) => p.trim()).filter(Boolean).join('\n\n');

const sections = (parts) =>
  Object.entries(parts)
    .filter(([, text]) => text.trim())
    .map(([name, text]) => `<${name}>\n${text.trim()}\n</${name}>`)
    .join('\n\n');

function limit(text) {
  if (text.length > MAX_TEXT) {
    throw new UserError(413, 'Es demasiado texto. Comparte solo la parte de la receta.');
  }
  return text;
}
