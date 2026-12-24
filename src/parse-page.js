import { cleanNutrition } from './nutrition.js';
import { UserError } from './errors.js';
import { Parser } from 'htmlparser2';

const SKIP = new Set(['script', 'style', 'noscript', 'svg', 'nav', 'header', 'footer', 'iframe', 'form', 'template', 'title']);
const BLOCK = new Set(['br', 'p', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'div', 'tr', 'section', 'article']);
const MAX_DEPTH = 2000;

// Lee el HTML de principio a fin sin construir un árbol: una página enorme o maliciosa no bloquea el servidor.
function scan(html) {
  const page = { title: '', language: '', meta: new Map(), jsonLd: [], text: '' };
  let depth = 0;
  let skipping = null;
  let skipDepth = 0;
  let capture = null;
  const parser = new Parser({
    onopentag(name, attrs) {
      if (++depth > MAX_DEPTH) throw new UserError(422, 'No he podido entender esa página. Prueba a compartir una captura.');
      if (name === 'html') page.language = attrs.lang ?? '';
      if (name === 'meta' && attrs.content) {
        const key = attrs.property ?? attrs.name;
        if (key && !page.meta.has(key)) page.meta.set(key, attrs.content);
      }
      if (name === 'script' && attrs.type?.trim().toLowerCase() === 'application/ld+json') {
        page.jsonLd.push('');
        capture = 'jsonLd';
      } else if (name === 'title' && !page.title && !skipping) capture = 'title';
      if (skipping === name) skipDepth++;
      else if (!skipping && SKIP.has(name)) {
        skipping = name;
        skipDepth = 1;
      }
      if (!skipping && BLOCK.has(name)) page.text += '\n';
    },
    ontext(text) {
      if (capture === 'jsonLd') page.jsonLd[page.jsonLd.length - 1] += text;
      else if (capture === 'title') page.title += text;
      else if (!skipping) page.text += text;
    },
    onclosetag(name) {
      depth--;
      if (name === 'script' || name === 'title') capture = null;
      if (skipping === name && --skipDepth === 0) skipping = null;
      else if (!skipping && BLOCK.has(name)) page.text += '\n';
    },
  });
  parser.write(html);
  parser.end();
  return page;
}

const tidy = (text) => text.replace(/[^\S\n]+/g, ' ').replace(/ ?\n[ \n]*/g, '\n').trim();

const list = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);

function clean(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  // Dos pasadas: muchas webs guardan el texto con las entidades escapadas dos veces.
  let text = String(value);
  for (let i = 0; i < 2; i++) text = scan(text).text;
  return tidy(text);
}

export function parseDuration(value) {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:[\d.]+S)?)?$/i.exec(String(value ?? '').trim());
  if (!m) return null;
  return (+(m[1] ?? 0) * 1440 + +(m[2] ?? 0) * 60 + +(m[3] ?? 0)) || null;
}

function findRecipe(node) {
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findRecipe(item);
      if (found) return found;
    }
    return null;
  }
  if (!node || typeof node !== 'object') return null;
  if (list(node['@type']).some((t) => /(^|\/)Recipe$/.test(t))) return node;
  return findRecipe(node['@graph']) ?? findRecipe(node.mainEntity) ?? findRecipe(node.mainEntityOfPage);
}

function readSteps(node) {
  return list(node).flatMap((step) => {
    if (typeof step === 'string') return clean(step).split('\n').filter(Boolean);
    if (!step || typeof step !== 'object') return [];
    if (step.itemListElement && !step.text) {
      // Una sección con nombre, como «Para la salsa», es una parte del plato.
      const name = list(step['@type']).includes('HowToSection') && clean(step.name).replace(/\s*\n\s*/g, ' ');
      const steps = readSteps(step.itemListElement);
      return name && steps.length ? [`# ${name}`, ...steps] : steps;
    }
    return [clean(step.text) || clean(step.name)].filter(Boolean);
  });
}

function httpUrl(value, base) {
  try {
    const url = new URL(value, base);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

// schema.org da los valores por ración, como texto: «240 kcal», «9,5 g».
function readNutrition(node) {
  const data = list(node)[0];
  if (!data || typeof data !== 'object') return null;
  const number = (value) => {
    const text = clean(value);
    const match = /kj|kilojul/i.test(text) ? null : /\d+(?:[.,]\d{1,2})?(?!\d)/.exec(text);
    return match ? Number(match[0].replace(',', '.')) : null;
  };
  return cleanNutrition({
    calories: number(data.calories),
    protein: number(data.proteinContent),
    carbs: number(data.carbohydrateContent),
    fat: number(data.fatContent),
  }, false);
}

// Devuelve la receta si la web la publica como datos estructurados (schema.org), y además el texto para la IA.
export function parsePage(html, pageUrl) {
  const page = scan(html);
  const meta = (name) => page.meta.get(name) ?? '';
  const language = page.language.trim() || 'es';
  const pageImage = meta('og:image') ? httpUrl(meta('og:image'), pageUrl) : null;

  let recipe = null;
  for (const source of page.jsonLd) {
    let data;
    try {
      data = JSON.parse(source.replace(/[\u0000-\u001f]+/g, ' '));
    } catch {
      continue;
    }
    const node = findRecipe(data);
    if (!node) continue;
    const ingredients = list(node.recipeIngredient ?? node.ingredients).map(clean).filter(Boolean);
    const steps = readSteps(node.recipeInstructions);
    const title = clean(node.name);
    if (!title || !ingredients.length || !steps.length) continue;
    const image = list(node.image)[0];
    const imageUrl = typeof image === 'string' ? image : image?.url;
    // Suele venir como ["4", "4 raciones"]: interesa la versión más completa.
    const servings = list(node.recipeYield).map(clean).sort((a, b) => b.length - a.length)[0] || null;
    recipe = {
      title,
      summary: null,
      servings,
      prepMinutes: parseDuration(node.prepTime),
      cookMinutes: parseDuration(node.cookTime),
      totalMinutes: parseDuration(node.totalTime),
      ingredients,
      steps,
      notes: null,
      nutrition: readNutrition(node.nutrition),
      language,
      image: (imageUrl && httpUrl(imageUrl, pageUrl)) || pageImage,
    };
    break;
  }

  const text = [meta('og:title') || page.title, meta('og:description') || meta('description'), tidy(page.text)]
    .map((s) => s.trim())
    .filter(Boolean)
    .join('\n\n');
  return { recipe, text, title: (meta('og:title') || page.title).trim(), image: pageImage };
}
