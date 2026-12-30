// Lista de la compra: junta los ingredientes repetidos de varias recetas y suma sus cantidades, sin usar la IA.
import { fold } from './utensils.js';

const FRACTIONS = { '½': 1 / 2, '¼': 1 / 4, '¾': 3 / 4, '⅓': 1 / 3, '⅔': 2 / 3, '⅛': 1 / 8 };
const WORDS = { un: 1, una: 1, uno: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, diez: 10, doce: 12, medio: 1 / 2, media: 1 / 2 };
const PART = String.raw`\d+\s*/\s*\d+|[½¼¾⅓⅔⅛]|medi[oa](?!\p{L})`;
const NUMBER = String.raw`\d+(?:\s+y\s+|\s*)(?:${PART})|${PART}|\d+(?:[.,]\d+)?|(?:${Object.keys(WORDS).join('|')})(?!\p{L})`;
const AMOUNT = new RegExp(String.raw`^(${NUMBER})(?:\s*(?:-|–|\sa\s|\so\s)\s*(${NUMBER}))?\s*`, 'iu');

// Cada medida con su plural y, si se puede sumar con otra, cuántas de esa son.
const UNITS = [
  [/g|grs?|gramos?/, 'g'], [/kgs?|kilos?|kilogramos?/, 'g', 1000], [/mg/, 'g', 0.001],
  [/ml|mililitros?/, 'ml'], [/cl|centilitros?/, 'ml', 10], [/dl/, 'ml', 100], [/l|lt|litros?/, 'ml', 1000],
  [/cucharaditas?|cditas?|cdtas?/, 'cucharadita', 1, 's'], [/cucharadas?|cdas?/, 'cucharada', 1, 's'],
  ...['taza', 'vaso', 'diente', 'cabeza', 'lata', 'bote', 'tarro', 'brick', 'paquete', 'sobre', 'bolsa', 'botella', 'hoja', 'rama', 'ramita', 'manojo', 'loncha', 'rebanada', 'rodaja', 'filete', 'cubito', 'lámina', 'barra', 'tableta', 'copa', 'onza', 'libra']
    .map((name) => [new RegExp(`${name}s?`), name, 1, 's']),
  [/unidad(?:es)?|uds?|u/, ''],
].map(([pattern, unit, factor = 1, plural = '']) => ({ pattern: new RegExp(String.raw`^(?:${pattern.source})(?!\p{L})\.?\s*(?:(?:soperas?|colmadas?|rasas?)\s+)?`, 'iu'), unit, factor, plural }));
const PLURALS = Object.fromEntries(UNITS.map(({ unit, plural }) => [unit, unit + plural]));
// Cantidades que no se pueden sumar.
const SOME = /^(?:(?:una?|un[ao]s)\s+)?(?:buen[oa]?s?\s+)?(?:pizcas?|puñados?|chorr(?:ito|o)s?|poco|pocos|gotas?|al gusto)(?!\p{L})\s*(?:de\s+)?/iu;
const OF = /^(?:de|del|of)\s+/i;

function numberOf(text) {
  const clean = text.toLowerCase();
  if (clean in WORDS) return WORDS[clean];
  const part = /(?:(\d+)\s*\/\s*(\d+)|([½¼¾⅓⅔⅛])|(medi[oa]))$/u.exec(clean);
  if (!part) return Number(clean.replace(',', '.'));
  const whole = parseInt(clean.slice(0, part.index), 10) || 0;
  return whole + (part[1] ? Number(part[1]) / (Number(part[2]) || 1) : FRACTIONS[part[3]] ?? 1 / 2);
}

// «Tomates» y «tomate», o «cebolla grande» y «cebolla, picada», son lo mismo en la tienda.
const PREPARED = /,\s*(?:en|sin|a|al|para|bien|muy|finamente|opcional|\p{L}+(?:ad|id)[oa]s?)(?!\p{L}).*$/iu;
const SIZES = /(?<!\p{L})(?:grandes?|median[oa]s?|peque[ñn][oa]s?|madur[oa]s?|al gusto|opcional)(?!\p{L})/giu;
function keyOf(name) {
  return fold(name.replace(/\([^()]*\)/g, ' ').replace(PREPARED, '').replace(SIZES, ' ').replace(/(aceite de oliva).*/i, '$1'))
    .split(/[^a-z0-9ñ]+/).filter((word) => word && !['de', 'del', 'la', 'el', 'los', 'las', 'of'].includes(word))
    .map((word) => (word.length > 3 ? word.replace(/s$/, '').replace(/e$/, '').replace(/z$/, 'c') : word)).join(' ');
}

// «500 g de patatas (para la tortilla)» → { amount: 500, unit: 'g', name: 'patatas' }. Sin cantidad, amount es null.
export function readIngredient(line) {
  let rest = line.replace(/\s*\(para [^()]+\)\s*$/i, '').replace(/^[-•*·\s]+/, '').replace(/[\s.,;]+$/, '').replace(/^(?:un[oa]s|aprox\.?|aproximadamente|alrededor de)\s+/i, '').replace(/(.)[\s,]+al gusto$/i, '$1');
  const some = SOME.exec(rest);
  let amount = null;
  let unit = '';
  if (some) rest = rest.slice(some[0].length);
  else {
    const found = AMOUNT.exec(rest);
    if (found) {
      rest = rest.slice(found[0].length);
      amount = numberOf(found[2] ?? found[1]); // De «2 o 3», lo que seguro que llega.
      const vague = SOME.exec(rest);
      const measure = !vague && UNITS.find(({ pattern }) => pattern.test(rest));
      if (vague) {
        amount = null;
        rest = rest.slice(vague[0].length);
      } else if (measure) {
        rest = rest.replace(measure.pattern, '');
        if (measure.factor === 1 && /^\d{1,3}\.\d{3}$/.test(found[2] ?? found[1])) amount *= 1000; // «1.000 g» son mil.
        amount *= measure.factor;
        unit = measure.unit;
        // «2 latas de 400 g de tomate» o «1 lata (400 g) de tomate»: las de otro tamaño se cuentan aparte.
        const size = /^(?:de\s+)?\(?(\d+(?:[.,]\d+)?\s*(?:g|gr|kg|ml|cl|l))\)?\s+(?:de\s+)?(?=\p{L})/iu.exec(rest);
        if (size && measure.plural) {
          rest = rest.slice(size[0].length);
          unit += ` de ${size[1]}`;
        }
      }
      rest = rest.replace(OF, '');
    } else {
      // «Hojas de albahaca», sin decir cuántas.
      const measure = UNITS.find(({ pattern, plural }) => plural && pattern.test(rest) && OF.test(rest.replace(pattern, '')));
      if (measure) rest = rest.replace(measure.pattern, '').replace(OF, '');
    }
  }
  const name = rest.trim() || line.trim();
  return { amount, unit, name, key: keyOf(name) || fold(name) };
}

const show = (n) => n.toLocaleString('es', { maximumFractionDigits: 2, useGrouping: false });
function amountText(sums, some) {
  const parts = [...sums].map(([unit, n]) => {
    if (unit === 'g' || unit === 'ml') return n >= 1000 ? `${show(n / 1000)} ${unit === 'g' ? 'kg' : 'l'}` : `${show(n)} ${unit}`;
    if (!unit) return sums.size > 1 ? `${show(n)} ${n > 1 ? 'uds.' : 'ud.'}` : show(n);
    const [name] = unit.split(' ');
    return `${show(n)} ${n > 1 ? PLURALS[name] : name}${unit.slice(name.length)}`;
  });
  if (some && parts.length) parts.push('un poco más');
  return parts.join(' + ');
}

// Cada plato es { id, title, ingredients, bought }, con «bought» diciendo si ya se ha comprado cada ingrediente.
// Lo comprado y lo que falta van aparte: si después se añade otra receta, solo aparece lo suyo.
export function shoppingList(dishes) {
  const items = new Map();
  for (const { id, title, ingredients, bought } of dishes) {
    ingredients.forEach((line, i) => {
      if (/:\s*$/.test(line)) return; // Un título, como «Para la salsa:».
      const { amount, unit, name, key } = readIngredient(line);
      if (/^agua( (fria|tibia|calient|templada|hirviendo))?$/.test(key)) return;
      const group = `${bought[i]} ${key}`;
      if (!items.has(group)) items.set(group, { name, bought: bought[i], sums: new Map(), some: false, dishes: new Set(), lines: [] });
      const item = items.get(group);
      if (name.length < item.name.length) item.name = name;
      if (amount === null) item.some = true;
      else item.sums.set(unit, (item.sums.get(unit) ?? 0) + amount);
      item.dishes.add(title);
      item.lines.push([id, i]);
    });
  }
  return [...items.values()]
    .map(({ name, sums, some, dishes: titles, ...item }) => ({ ...item, name: name[0].toUpperCase() + name.slice(1), amount: amountText(sums, some), dishes: [...titles] }))
    .sort((a, b) => a.name.localeCompare(b.name, 'es'));
}
