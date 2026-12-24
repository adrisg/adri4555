import { z } from 'zod';

// Calorías y macronutrientes por ración. estimated distingue el cálculo de la IA de lo que dice la fuente.
const MAX = { calories: 10_000, protein: 1000, carbs: 1000, fat: 1000 };
const amount = (max) => z.number().min(0).max(max).nullable();
export const EditedNutrition = z.object(Object.fromEntries(Object.entries(MAX).map(([key, max]) => [key, amount(max)])));

const FIELDS = Object.keys(MAX);

// Redondea y descarta lo imposible. Sin ningún dato, null.
export function cleanNutrition(data, estimated = Boolean(data?.estimated)) {
  if (!data) return null;
  const values = FIELDS.map((key) => {
    const n = data[key];
    return [key, Number.isFinite(n) && n >= 0 && n <= MAX[key] ? Math.round(n) : null];
  });
  return values.some(([, n]) => n !== null) ? { ...Object.fromEntries(values), estimated } : null;
}

// Lo corregido a mano deja de ser una estimación; lo que no se ha tocado sigue como estaba.
export function editNutrition(edited, old) {
  const next = cleanNutrition(edited, false);
  return next && old && FIELDS.every((key) => next[key] === (old[key] ?? null)) ? old : next;
}
