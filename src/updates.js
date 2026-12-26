import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { UserError } from './errors.js';

// La app no puede actualizarse sola: deja un aviso y deploy/actualizar.sh, fuera del contenedor, hace el resto.
export function createUpdates(dir) {
  const requests = ['instalar', 'comprobar'];
  const file = (name) => join(dir, 'pedido', name);

  // null si esta instalación no tiene el servicio que actualiza.
  function status() {
    let text;
    try {
      text = readFileSync(join(dir, 'estado', 'actual'), 'utf8');
    } catch {
      return null;
    }
    const lines = text.split('\n').filter(Boolean).map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]);
    const { fase, version, fecha, comprobado, error, rama } = Object.fromEntries(lines);
    const waiting = requests.find((name) => existsSync(file(name)));
    return {
      version,
      branch: rama ?? null,
      // Otras ramas que se pueden instalar, para probarlas. El actualizador las vuelve a comprobar.
      branches: lines.filter(([key]) => key === 'otra').map(([, value]) => {
        const [name, date] = value.split(' ');
        return { name, date: date * 1000 };
      }),
      date: fecha * 1000,
      checkedAt: comprobado * 1000,
      error: error || null,
      news: lines.filter(([key]) => key === 'novedad').map(([, value]) => value),
      installing: fase === 'instalando' || waiting === 'instalar',
      busy: fase === 'instalando' || Boolean(waiting),
      // Si nadie recoge el aviso en un minuto, el servicio no está funcionando.
      stuck: Boolean(waiting) && fase !== 'instalando' && Date.now() - statSync(file(waiting)).mtimeMs > 60_000,
    };
  }

  return {
    status: dir ? status : () => null,
    // Sin branch se actualiza la rama instalada.
    request(action, branch = '') {
      const now = dir && status();
      if (!now) throw new UserError(404, 'Esta instalación no se puede actualizar desde la app.');
      if (branch && !now.branches.some((b) => b.name === branch)) throw new UserError(400, 'Esa rama no está disponible. Busca actualizaciones y vuelve a elegir.');
      if (now.busy) return;
      // Se escribe aparte y se cambia de nombre, para que nadie lo recoja a medias.
      writeFileSync(file('nuevo'), action === 'install' ? branch : '');
      renameSync(file('nuevo'), file(action === 'install' ? 'instalar' : 'comprobar'));
    },
  };
}
