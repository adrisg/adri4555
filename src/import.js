import { UserError } from './errors.js';
import { parsePage } from './parse-page.js';

const MAX_TEXT = 100_000;
const MIN_TEXT = 80;

export function findUrl(text) {
  const match = /https?:\/\/[^\s<>"]+/i.exec(text ?? '');
  if (!match) return null;
  try {
    const url = new URL(match[0].replace(/[).,;!?]+$/, ''));
    url.hash = '';
    // Parámetros de seguimiento: sin quitarlos, la misma receta se guardaría dos veces.
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_.*|fbclid|gclid|igsh|igshid)$/i.test(key)) url.searchParams.delete(key);
    }
    return url.href;
  } catch {
    return null;
  }
}

// target indica dónde guardar: { cookbookId, userId }.
export function createImporter({ db, extract, fetchPage }) {
  return async function importRecipe({ title = '', text = '', url = '', images = [] }, target) {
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

    let page;
    try {
      page = parsePage((await fetchPage(link)).html, link);
    } catch (err) {
      // Si la página no se deja leer pero el mensaje compartido trae la receta, sirve igual.
      if (!(err instanceof UserError) || sharedText.length < MIN_TEXT) throw err;
      page = { recipe: null, text: '', image: null };
    }
    const recipe = page.recipe ?? {
      ...(await extract({ text: limit(join(sharedText, page.text)) })),
      image: page.image,
    };
    // Otra petición del mismo enlace puede haber terminado mientras tanto.
    const raced = db.findByUrl(target.cookbookId, link);
    if (raced) return { recipe: raced, existing: true };
    return { recipe: db.addRecipe(recipe, { ...target, sourceUrl: link }), existing: false };
  };
}

const join = (...parts) => parts.map((p) => p.trim()).filter(Boolean).join('\n\n');

function limit(text) {
  if (text.length > MAX_TEXT) {
    throw new UserError(413, 'Es demasiado texto. Comparte solo la parte de la receta.');
  }
  return text;
}
