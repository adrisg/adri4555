import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const index = new URL('../src/index.js', import.meta.url).pathname;

test('el programa completo arranca, permite crear una cuenta y la conserva al reiniciar', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'recetario-'));
  const probe = createServer().listen(0);
  await once(probe, 'listening');
  const { port } = probe.address();
  probe.close();
  const env = { ...process.env, INVITE_CODE: 'codigo', ANTHROPIC_API_KEY: '', PORT: port, DB_PATH: join(dir, 'r.db') };
  const start = async () => {
    const child = spawn(process.execPath, [index], { env, stdio: ['ignore', 'pipe', 'ignore'] });
    await once(child.stdout, 'data');
    return child;
  };
  const post = (path, body) =>
    fetch(`http://127.0.0.1:${port}/api${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json', connection: 'close' }, body: JSON.stringify(body),
    });
  const account = { username: 'ana', password: 'contraseña' };
  let child = await start();
  try {
    assert.equal((await post('/signup', { ...account, code: 'codigo' })).status, 200);
    child.kill();
    const [exit] = await once(child, 'exit');
    assert.equal(exit, 0);
    child = await start();
    assert.equal((await post('/login', account)).status, 200);
  } finally {
    child.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('no arranca sin código de invitación', async () => {
  const child = spawn(process.execPath, [index], { env: { ...process.env, INVITE_CODE: '' }, stdio: 'ignore' });
  assert.equal((await once(child, 'exit'))[0], 1);
});
