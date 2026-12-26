import { UserError } from './errors.js';
import { detectUtensils, fold } from './utensils.js';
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

// Muchas apps de Android envían el enlace dentro del texto, no en el campo url.
export const sharedLink = ({ text, url }) => findUrl(url) ?? findUrl(text);

// target indica dónde guardar: { cookbookId, userId }.
export function createImporter({ db, extract, fetchPage, readVideo = async () => null, fetchImage = async () => null }) {
  // Lee la receta y le pone la foto donde mejor se ve la comida, o la portada si no se ve en ninguna.
  // Se guarda aquí porque las direcciones de Instagram y TikTok caducan.
  async function extractWithPhoto(text, images, { coverUrl = null, hasCover = false, video = false } = {}) {
    const { photo, ...recipe } = await extract({ text, images, video });
    const chosen = images[photo?.image - 1];
    if (chosen) {
      const percent = (n) => Math.min(100, Math.max(0, Math.round(n)));
      return { ...recipe, image: `${savePhoto(chosen)}#foco=${percent(photo.x)},${percent(photo.y)}` };
    }
    return { ...recipe, image: hasCover ? savePhoto(images[0]) : coverUrl };
  }
  const savePhoto = ({ data }) => db.addPhoto(Buffer.from(data, 'base64'));

  // Se guarda aparte lo leído de cada enlace, para dárselo tal cual a quien lo pida otra vez.
  function keep(link, recipe) {
    db.saveOriginal(link, recipe);
    return recipe;
  }

  // progress recibe el título y la foto en cuanto se conocen, para enseñarlos mientras se lee.
  async function readLink(link, sharedText = '', progress = () => {}) {
    if (isVideoUrl(link)) {
      const video = await readVideo(link, progress);
      if (video && (video.description || video.subtitles || video.transcript || video.comments.length || video.frames.length)) {
        const text = sections({
          mensaje_compartido: sharedText,
          titulo_del_video: video.title,
          descripcion_del_video: video.description,
          comentarios_del_autor: video.comments.join('\n---\n'),
          subtitulos: video.subtitles,
          transcripcion_del_audio: video.transcript,
        });
        const sources = [
          video.description && 'descripción',
          video.subtitles && 'subtítulos',
          video.transcript && 'audio',
          video.frames.length && 'imágenes',
          video.comments.length && 'comentarios del autor',
        ].filter(Boolean);
        const cover = video.image && (await fetchImage(video.image));
        const recipe = await extractWithPhoto(limit(text), cover ? [cover, ...video.frames] : video.frames, { coverUrl: video.image, hasCover: Boolean(cover), video: true });
        return keep(link, { ...recipe, sources, ...(video.audio && { audio: video.audio }) });
      }
    }

    let page;
    try {
      page = parsePage(await fetchPage(link), link);
    } catch (err) {
      // Si la página no se deja leer pero el mensaje compartido trae la receta, sirve igual.
      if (!(err instanceof UserError) || sharedText.length < MIN_TEXT) throw err;
      return await extractWithPhoto(limit(sections({ mensaje_compartido: sharedText })), []);
    }
    const title = page.recipe?.title ?? page.title;
    progress({ ...(title && { title: title.slice(0, 200) }), image: page.recipe?.image ?? page.image });
    if (!page.recipe) {
      const text = sections({ mensaje_compartido: sharedText, pagina: page.text });
      const cover = isVideoUrl(link) && page.image && (await fetchImage(page.image));
      return keep(link, {
        ...(await extractWithPhoto(limit(text), cover ? [cover] : [], { coverUrl: page.image, hasCover: Boolean(cover) })),
        // Que se note cuando de un vídeo solo se ha podido leer el texto.
        ...(isVideoUrl(link) && { sources: ['texto de la página'] }),
      });
    }

    // La web ya trae la receta: la IA la redacta mejor y, si no está disponible, se guarda tal cual.
    const { image, ...data } = page.recipe;
    const known = { mensaje_compartido: sharedText, datos_de_la_receta: JSON.stringify(data) };
    const full = sections({ ...known, pagina: aroundRecipe(page.text, page.recipe) });
    try {
      return keep(link, { ...keepDetail(await extractWithPhoto(full.length > MAX_TEXT ? sections(known) : full, []), page.recipe), image });
    } catch (err) {
      if (!(err instanceof UserError)) throw err;
      console.warn('Receta guardada sin IA:', err.message);
      return { ...page.recipe, utensils: detectUtensils(page.recipe) };
    }
  }

  async function importRecipe({ title = '', text = '', url = '', images = [] }, target, progress, isWanted = () => true) {
    // Si se descarta mientras se lee, el resultado ya no se guarda.
    const save = (recipe, sourceUrl) => (isWanted() ? db.addRecipe(recipe, { ...target, sourceUrl }) : null);
    // Sin enlace, se anota de dónde salió: es lo que la distingue de una escrita a mano.
    if (images.length) return save({ ...(await extractWithPhoto(join(title, text), images)), origin: 'foto' });

    const link = sharedLink({ text, url });
    const sharedText = join(title, text.replace(/https?:\/\/\S+/gi, ''));
    if (!link) {
      if (!sharedText) throw new UserError(400, 'No ha llegado nada que leer.');
      return save({ ...(await extractWithPhoto(limit(sharedText), [])), origin: 'texto' });
    }
    const known = () => db.findByUrl(target.cookbookId, link);
    if (known()) return known();
    // Otra persona puede haber compartido lo mismo mientras esta esperaba en la cola.
    const read = db.original(link);
    if (read) return save(read, link);
    const recipe = await readLink(link, sharedText, progress);
    return known() ?? save(recipe, link);
  }

  return { importRecipe, readLink };
}

// Si la IA ha recortado mucho lo que la web traía escrito, se queda lo de la web.
function keepDetail(recipe, original) {
  const length = (steps) => steps.filter((s) => !s.startsWith('#')).join(' ').length;
  return {
    ...recipe,
    steps: length(recipe.steps) < 0.6 * length(original.steps) ? original.steps : recipe.steps,
    ingredients: recipe.ingredients.length < original.ingredients.length ? original.ingredients : recipe.ingredients,
  };
}

// De una web que ya trae la receta basta lo que la rodea: los consejos y apartados del autor, no los cientos de comentarios.
const BEFORE = 10_000;
const AFTER = 3000;
export function aroundRecipe(text, { ingredients, steps }) {
  const plain = (line) => fold(line).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const recipe = [...ingredients, ...steps].map(plain).join('\n');
  const lines = text.split('\n');
  const isRecipe = lines.map(plain).map((line) => line.length >= 12 && recipe.includes(line));
  const first = isRecipe.indexOf(true);
  if (first < 0) return text; // No se sabe dónde está: va entera.
  let from = first;
  for (let left = BEFORE; from > 0 && (left -= lines[from - 1].length) >= 0; ) from--;
  let to = isRecipe.lastIndexOf(true) + 1;
  for (let left = AFTER; to < lines.length && (left -= lines[to].length) >= 0; ) to++;
  return lines.slice(from, to).join('\n');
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
