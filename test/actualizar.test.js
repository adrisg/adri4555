import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';

const SCRIPT = fileURLToPath(new URL('../deploy/actualizar.sh', import.meta.url));

// Un GitHub y un servidor de mentira: instalar.sh solo anota qué versión arranca, o falla si es la rota.
test('el actualizador cambia de rama, vuelve y no pierde nada', () => {
  const root = mkdtempSync(join(tmpdir(), 'ramas-'));
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 'x', GIT_AUTHOR_EMAIL: 'x', GIT_COMMITTER_NAME: 'x', GIT_COMMITTER_EMAIL: 'x' };
  const [dev, server] = ['dev', 'server'].map((name) => join(root, name));
  const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const publish = (branch, version) => {
    writeFileSync(join(dev, 'version'), version);
    git(dev, 'add', '-A');
    git(dev, 'commit', '-qm', `Versión ${version}`);
    git(dev, 'push', '-q', 'origin', branch);
  };
  const order = join(server, 'actualizador/pedido/instalar');
  const update = (branch) => {
    if (branch !== undefined) writeFileSync(order, branch);
    spawnSync('bash', [join(server, 'deploy/actualizar.sh')], { env });
    assert.equal(existsSync(order), false);
    const lines = readFileSync(join(server, 'actualizador/estado/actual'), 'utf8').trim().split('\n').map((l) => l.split(/=(.*)/s));
    const all = (name) => lines.filter(([key]) => key === name).map(([, value]) => value);
    return { branch: all('rama')[0], others: all('otra').map((o) => o.split(' ')[0]).sort(), news: all('novedad'), error: all('error')[0], phase: all('fase')[0], running: existsSync(join(server, 'arrancada')) ? readFileSync(join(server, 'arrancada'), 'utf8') : '' };
  };
  try {
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', join(root, 'github')], { env });
    execFileSync('git', ['init', '-q', '-b', 'main', dev], { env });
    git(dev, 'remote', 'add', 'origin', join(root, 'github'));
    mkdirSync(join(dev, 'deploy'));
    writeFileSync(join(dev, '.gitignore'), 'actualizador\narrancada\n');
    writeFileSync(join(dev, 'instalar.sh'), 'grep -q rota version && exit 1; cat version > arrancada\n');
    writeFileSync(join(dev, 'deploy/actualizar.sh'), 'antiguo\n');
    publish('main', '0');
    git(dev, 'checkout', '-qb', 'antigua');
    publish('antigua', 'antigua');
    git(dev, 'checkout', '-q', 'main');
    copyFileSync(SCRIPT, join(dev, 'deploy/actualizar.sh'));
    publish('main', '1');
    git(dev, 'push', '-q', 'origin', 'main:igual');
    for (const name of ['claude/estilo', 'rota']) {
      git(dev, 'checkout', '-qb', name, 'main');
      publish(name, name);
    }
    // Descargado solo con main, como puede estar en el servidor.
    execFileSync('git', ['clone', '-q', '--single-branch', join(root, 'github'), server], { env, stdio: 'ignore' });
    for (const name of ['estado', 'pedido']) mkdirSync(join(server, 'actualizador', name), { recursive: true });

    assert.deepEqual(update(), { branch: 'main', others: ['claude/estilo', 'rota'], news: [], error: '', phase: 'lista', running: '' }, 'ni las iguales a main ni las que no sabrían volver');
    assert.deepEqual(update('claude/estilo'), { branch: 'claude/estilo', others: ['main', 'rota'], news: [], error: '', phase: 'lista', running: 'claude/estilo' });

    // En esa rama se siguen sus novedades, no las de main.
    git(dev, 'checkout', '-q', 'claude/estilo');
    publish('claude/estilo', 'estilo 2');
    assert.deepEqual(update().news, ['Versión estilo 2']);
    assert.equal(update('').running, 'estilo 2');
    git(server, 'pull', '-q');

    const failed = update('rota');
    assert.deepEqual([failed.branch, failed.running, failed.error], ['claude/estilo', 'estilo 2', 'La versión nueva no ha arrancado y se ha vuelto a la anterior.']);

    for (const bad of ['antigua', 'no-existe', '--orphan', '$(touch malo)', 'main\nrota']) {
      const state = update(bad);
      assert.deepEqual([state.branch, state.error], ['claude/estilo', 'Esa rama no está disponible.'], bad);
    }
    symlinkSync('/dev/zero', order);
    assert.equal(update().branch, 'claude/estilo', 'un aviso raro no lo cuelga');

    // Una rama rehecha en GitHub también se puede seguir.
    git(dev, 'commit', '-q', '--amend', '-m', 'Rehecha');
    git(dev, 'push', '-qf', 'origin', 'claude/estilo');
    assert.deepEqual([update('').error, git(server, 'log', '-1', '--format=%s')], ['', 'Rehecha']);
    git(dev, 'push', '-q', 'origin', ':claude/estilo');
    assert.equal(update().error, 'La rama claude/estilo ya no está en GitHub. Elige otra.');
    assert.deepEqual([update('main').branch, update().running, update().error], ['main', '1', '']);

    // Lo cambiado a mano en el servidor no se pisa.
    writeFileSync(join(server, 'version'), 'a mano');
    assert.match(update('rota').error, /cambios hechos a mano/);
    git(server, 'commit', '-qam', 'propio');
    assert.match(update('rota').error, /cambios hechos a mano/);
    assert.deepEqual([git(server, 'log', '-1', '--format=%s'), git(server, 'branch', '--show-current')], ['propio', 'main']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
