// Lista cerrada: si cada receta usara sus propios nombres, no se podría filtrar por ellos.
const RULES = {
  Horno: /\bhorn(o|ea|ear|eado|ead)\b|\boven\b/,
  Airfryer: /\bair ?-?fryer\b|\bfreidora (de aire|sin aceite)\b/,
  Freidora: /\bfreidora\b(?! (de aire|sin aceite))/,
  Sartén: /\bsarten(es)?\b|\bwok\b|\b(frying|non-?stick) pan\b|\bskillet\b/,
  Olla: /\bollas?\b(?! (expres|a presion|rapida|lenta))|\bcazuelas?\b|\bcazos?\b|\bcacerolas?\b|\bpots?\b|\bsaucepan\b/,
  'Olla exprés': /\bolla (expres|a presion|rapida)\b|\bpressure cooker\b/,
  'Olla lenta': /\bolla lenta\b|\bcrock ?-?pot\b|\bslow cooker\b/,
  Microondas: /\bmicroondas\b|\bmicrowave\b/,
  Plancha: /\ba la plancha\b|\bplancha (caliente|de cocina)\b|\bsandwichera\b/,
  Barbacoa: /\bbarbacoa\b|\bparrilla\b|\bbarbecue\b/,
  Batidora: /\bbatidora\b|\bminipimer\b|\blicuadora\b|\bturmix\b|\bblender\b/,
  'Robot de cocina': /\brobot de cocina\b|\bthermomix\b|\bmonsieur cuisine\b|\bfood processor\b/,
  Vaporera: /\bvaporera\b|\bal vapor\b|\bsteamer\b/,
  Panificadora: /\bpanificadora\b/,
};
export const UTENSILS = Object.keys(RULES);

export const fold = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

// Para recetas que no han pasado por la IA o son anteriores a que existieran los utensilios.
export function detectUtensils(recipe) {
  const text = fold([recipe.title, ...recipe.steps].join('\n'));
  return UTENSILS.filter((name) => RULES[name].test(text));
}
