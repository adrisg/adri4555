import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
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
    const { fase, version, fecha, comprobado, error } = Object.fromEntries(lines);
    const waiting = requests.find((name) => existsSync(file(name)));
    return {
      version,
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
    request(action) {
      const now = dir && status();
      if (!now) throw new UserError(404, 'Esta instalación no se puede actualizar desde la app.');
      if (!now.busy) writeFileSync(file(action === 'install' ? 'instalar' : 'comprobar'), '');
    },
  };
}
