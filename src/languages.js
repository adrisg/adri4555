// Idiomas en los que se pueden leer las recetas. La app en sí está en español.
export const LANGUAGES = { es: 'español', en: 'inglés', ca: 'catalán', gl: 'gallego', eu: 'euskera', fr: 'francés', it: 'italiano', pt: 'portugués', de: 'alemán' };

// «en-US» y «EN» son «en». Lo que no sea un código da null.
export const baseLanguage = (code) => /^[a-z]{2,3}(?=$|[-_])/.exec(String(code ?? '').trim().toLowerCase())?.[0] ?? null;
