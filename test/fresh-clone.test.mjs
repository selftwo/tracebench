import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, cp, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { demo } from '../examples/demo.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
async function exists(path) {
  try { await access(path); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}
async function freePort() {
  const socket = createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise((resolve, reject) => socket.close(error => error ? reject(error) : resolve()));
  return port;
}
async function launch(cwd) {
  const port = await freePort();
  const env = { ...process.env };
  // A developer's archive selection or module path must never reach this test.
  for (const key of Object.keys(env)) {
    if (key.startsWith('TRACEBENCH_') || ['NODE_PATH', 'NODE_OPTIONS'].includes(key)) delete env[key];
  }
  const child = spawn('./bench', ['start', '--port', String(port)], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  let spawnError;
  child.on('error', error => { spawnError = error; });
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  const closed = once(child, 'close');
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 2000);
    try { await closed; } finally { clearTimeout(timer); }
  };
  const origin = `http://127.0.0.1:${port}`;
  try {
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      if (spawnError) throw spawnError;
      if (child.exitCode !== null || child.signalCode !== null) throw new Error(`Launch failed: ${output}`);
      try {
        const response = await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(500) });
        if (response.ok) return { origin, stop };
      } catch { /* Retry only while the child is starting. */ }
      await delay(40);
    }
    throw new Error(`Launch did not become healthy: ${output}`);
  } catch (error) {
    await stop();
    throw error;
  }
}

test('a fresh offline clone launches without packages and retains synthetic review notes', { timeout: 30000 }, async t => {
  if (!await exists(join(root, 'examples/bundle/index.html'))) {
    t.skip('Offline bundle is not generated yet; run npm run bundle:offline before the final gate.');
    return;
  }
  const isolated = await mkdtemp(join(tmpdir(), 'tracebench-clone-'));
  let running;
  try {
    // Allowlisted source only: never copy a real archive, dist, or node_modules.
    for (const name of ['bench', 'package.json', 'bin/tracebench.mjs', 'lib/store.mjs', 'lib/server.mjs', 'lib/studio.mjs', 'examples/demo.mjs', 'examples/demo-html.json', 'examples/bundle']) {
      const destination = join(isolated, name);
      await mkdir(join(destination, '..'), { recursive: true });
      await cp(join(root, name), destination, { recursive: true });
    }
    assert.equal(await exists(join(isolated, 'node_modules')), false);
    assert.equal(await exists(join(isolated, 'dist')), false);
    assert.equal(await exists(join(isolated, 'data')), false);
    running = await launch(isolated);
    const page = await fetch(running.origin);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /<html[\s>]/i);
    const assets = [...html.matchAll(/(?:src|href)=["'](\/assets\/[^"']+)["']/g)].map(match => match[1]);
    assert.ok(assets.some(asset => asset.endsWith('.js')), 'built browser script must be served');
    for (const asset of assets) {
      const response = await fetch(running.origin + asset);
      assert.equal(response.status, 200, asset);
      assert.ok((await response.arrayBuffer()).byteLength > 0, asset);
    }
    const health = await (await fetch(`${running.origin}/api/health`)).json();
    assert.equal(health.counts.docs, demo.docs.length);
    assert.equal(health.counts.runs, demo.runs.length);
    assert.equal(health.counts.annotations, 0);
    const docs = await (await fetch(`${running.origin}/api/docs`)).json();
    assert.ok(JSON.stringify(docs).includes(demo.docs[0].title));
    assert.equal(await exists(join(isolated, 'data/demo/tracebench.db')), true);
    assert.equal(await exists(join(isolated, 'data/local/tracebench.db')), false);
    const note = 'Fictional review: verify the original agreement before choosing a date.';
    const saved = await fetch(`${running.origin}/api/annotations`, {
      method: 'POST', headers: { Origin: running.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetType: 'doc', targetId: demo.docs[0].id, note, tag: 'question' }),
    });
    assert.equal(saved.status, 201);
    await running.stop();
    running = await launch(isolated);
    const notes = await (await fetch(`${running.origin}/api/annotations`)).json();
    assert.equal(notes.items.length, 1);
    assert.equal(notes.items[0].note, note);
    // The launch copy stays free of installed packages after both starts.
    assert.equal(await exists(join(isolated, 'node_modules')), false);
    assert.equal(JSON.parse(await readFile(join(isolated, 'package.json'), 'utf8')).engines.node, '>=24');
  } finally {
    if (running) await running.stop();
    await rm(isolated, { recursive: true, force: true });
  }
});
