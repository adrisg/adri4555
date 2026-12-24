// Crea el primer administrador y muestra su contraseña, solo si aún no hay ninguno.
// Con un nombre de usuario, le pone una contraseña nueva: node src/admin.js NOMBRE
import { hashPassword, normalizeUsername, randomCode } from './auth.js';
import { openDb } from './db.js';

const db = openDb(process.env.DB_PATH || 'data/recetas.db');
const reset = process.argv[2];
const password = randomCode();
let username;

if (reset) {
  const user = db.findUser(normalizeUsername(reset));
  if (!user) {
    console.error('No hay ninguna cuenta con ese nombre.');
    process.exit(1);
  }
  username = user.username;
  db.setPassword(user.id, await hashPassword(password));
} else if (!db.users().some((u) => u.isAdmin)) {
  username = 'recipe';
  for (let n = 2; db.findUser(username); n++) username = `recipe${n}`;
  db.createUser(username, await hashPassword(password), true);
}
db.close();

// La contraseña solo sale aquí: en la base de datos queda su hash.
if (username) {
  console.log(`${reset ? 'Contraseña nueva' : 'Primer administrador'}
  Usuario:    ${username}
  Contraseña: ${password}
Apúntala: no se volverá a mostrar. Puedes cambiarla en la app, en Cuenta.`);
}
