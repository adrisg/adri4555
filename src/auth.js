import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { UserError } from './errors.js';

const derive = promisify(scrypt);
const SESSION_MS = 180 * 24 * 60 * 60 * 1000;
const sha = (value) => createHash('sha256').update(value).digest();

export async function hashPassword(password, salt = randomBytes(16)) {
  return `${salt.toString('hex')}:${(await derive(password, salt, 64)).toString('hex')}`;
}

async function checkPassword(password, stored) {
  const again = await hashPassword(password, Buffer.from(stored.split(':')[0], 'hex'));
  return timingSafeEqual(sha(again), sha(stored));
}

// Frena a quien prueba contraseñas: 10 fallos por clave cada 10 minutos.
function createLimiter(max = 10, windowMs = 10 * 60_000) {
  let failures = [];
  return {
    check(key) {
      failures = failures.filter((f) => Date.now() - f.at < windowMs);
      if (failures.filter((f) => f.key === key).length >= max) {
        throw new UserError(429, 'Demasiados intentos. Espera unos minutos.');
      }
    },
    fail: (key) => failures.push({ key, at: Date.now() }),
  };
}

// 80 bits al azar, sin letras que se confundan (l, o, 0, 1). Sirve de invitación y de contraseña inicial.
export function randomCode() {
  const letters = '23456789abcdefghijkmnpqrstuvwxyz';
  return [...randomBytes(16)].map((byte) => letters[byte % 32]).join('').replace(/.{4}(?=.)/g, '$&-');
}
const hashCode = (code) => sha(code.toLowerCase().replace(/[^a-z0-9]/g, '')).toString('hex');
const INVITATION_MS = 7 * 24 * 60 * 60 * 1000;

export const normalizeUsername = (name) => name.trim().replace(/^@/, '').toLowerCase();

export function createAuth({ db }) {
  const limiter = createLimiter();
  const dummy = hashPassword(randomBytes(16).toString('hex'));

  function startSession(userId) {
    const token = randomBytes(32).toString('hex');
    db.addSession(sha(token).toString('hex'), userId, Date.now() + SESSION_MS);
    return token;
  }

  async function newPassword(password) {
    if (password.length < 8) throw new UserError(400, 'La contraseña debe tener al menos 8 caracteres.');
    return hashPassword(password);
  }

  function newUsername(username) {
    const name = normalizeUsername(username);
    if (!/^[\p{L}\p{N}._-]{3,30}$/u.test(name)) {
      throw new UserError(400, 'El nombre debe tener de 3 a 30 letras, números, puntos o guiones.');
    }
    if (db.findUser(name)) throw new UserError(409, 'Ese nombre ya está en uso.');
    return name;
  }

  async function createAccount({ username, password }, beforeCreating = () => {}) {
    newUsername(username);
    const hash = await newPassword(password);
    // Otra petición ha podido quedarse el nombre mientras se calculaba el hash.
    const name = newUsername(username);
    beforeCreating();
    return db.createUser(name, hash);
  }

  return {
    createAccount: (credentials) => createAccount(credentials),
    // El código solo se conoce aquí: en la base de datos queda su hash.
    invite(user) {
      const code = randomCode();
      const expiresAt = Date.now() + INVITATION_MS;
      db.addInvitation(hashCode(code), user.id, expiresAt);
      return { code, expiresAt };
    },
    changeUsername(user, username) {
      if (normalizeUsername(username) !== user.username) db.setUsername(user.id, newUsername(username));
    },
    async changePassword(user, { current, next }, token) {
      const key = `contraseña:${user.id}`;
      limiter.check(key);
      if (!(await checkPassword(current, db.findUser(user.username).password))) {
        limiter.fail(key);
        throw new UserError(403, 'La contraseña actual no es correcta.');
      }
      db.setPassword(user.id, await newPassword(next), sha(token).toString('hex'));
    },
    maxAge: SESSION_MS / 1000,
    async signup({ username, password, code }) {
      limiter.check('alta');
      const invitation = hashCode(code);
      const refuse = () => {
        limiter.fail('alta');
        throw new UserError(403, 'La invitación no es válida, ha caducado o ya se ha usado.');
      };
      if (!db.hasInvitation(invitation)) refuse();
      // Se gasta justo al crear la cuenta: si el nombre está ocupado, la invitación sigue sirviendo.
      return startSession(await createAccount({ username, password }, () => db.useInvitation(invitation) || refuse()));
    },
    async login({ username, password }) {
      const name = normalizeUsername(username);
      limiter.check(`entrar:${name}`);
      const user = db.findUser(name);
      // Se calcula siempre, para que el tiempo de respuesta no revele qué cuentas existen.
      const ok = await checkPassword(password, user?.password ?? (await dummy));
      if (!user || !ok) {
        limiter.fail(`entrar:${name}`);
        throw new UserError(401, 'Nombre o contraseña incorrectos.');
      }
      return startSession(user.id);
    },
    user: (token) => (token ? db.sessionUser(sha(token).toString('hex')) : undefined),
    logout: (token) => db.removeSession(sha(token).toString('hex')),
  };
}
