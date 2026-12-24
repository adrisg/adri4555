import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const index = new URL('../src/index.js', import.meta.url).pathname;

test('el programa completo arranca, crea el administrador una vez y lo conserva al reiniciar', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'recetario-'));
  const probe = createServer().listen(0);
  await once(probe, 'listening');
  const { port } = probe.address();
  probe.close();
  const env = { ...process.env, ANTHROPIC_API_KEY: '', PORT: port, DB_PATH: join(dir, 'r.db') };
  const start = async () => {
    const child = spawn(process.execPath, [index], { env, stdio: ['ignore', 'pipe', 'ignore'] });
    await once(child.stdout, 'data');
    return child;
  };
  const post = (path, body) =>
    fetch(`http://127.0.0.1:${port}/api${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json', connection: 'close' }, body: JSON.stringify(body),
    });
  const admin = (...args) => execFileSync(process.execPath, [new URL('../src/admin.js', import.meta.url).pathname, ...args], { env, stdio: ['ignore', 'pipe', 'ignore'] }).toString();
  const passwordIn = (output) => /Contraseña: (\S+)/.exec(output)[1];
  let child = await start();
  try {
    // Con el programa en marcha, como hace el instalador.
    const output = admin();
    assert.match(output, /Usuario: +recipe\n/);
    const account = { username: 'recipe', password: passwordIn(output) };
    assert.equal((await post('/login', account)).status, 200);
    assert.equal(admin(), '', 'la contraseña no se repite');
    assert.ok(!readFileSync(env.DB_PATH).includes(account.password));
    child.kill();
    const [exit] = await once(child, 'exit');
    assert.equal(exit, 0);
    child = await start();
    assert.equal((await post('/login', account)).status, 200);
    const changed = passwordIn(admin('recipe'));
    assert.equal((await post('/login', account)).status, 401);
    assert.equal((await post('/login', { ...account, password: changed })).status, 200);
  } finally {
    child.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});
