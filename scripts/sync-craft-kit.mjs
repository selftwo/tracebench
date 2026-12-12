#!/usr/bin/env node
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const vendorDir = join(repoRoot, 'ui', 'vendor', 'craft-kit');

const args = process.argv.slice(2);
const sourceFlagIdx = args.indexOf('--source');
const sourceRoot = resolve(
  sourceFlagIdx >= 0 && args[sourceFlagIdx + 1]
    ? args[sourceFlagIdx + 1]
    : join(repoRoot, '..', 'craft-kit'),
);

const FILES = [
  ['packages/tokens/tokens.css', 'tokens.css'],
  ['packages/tokens/editorial.css', 'editorial.css'],
  ['packages/tokens/density-motion.css', 'density-motion.css'],
  ['packages/primitives/primitives.css', 'primitives.css'],
  ['packages/primitives/confirm-button.js', 'confirm-button.js'],
  ['packages/primitives/decision-card.js', 'decision-card.js'],
];

function readGitCommit(dir) {
  try {
    return execFileSync('git', ['-C', dir, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

async function readVersion(dir) {
  try {
    const pkg = JSON.parse(await readFile(join(dir, 'packages/tokens/package.json'), 'utf8'));
    return pkg.version || '0.3.0';
  } catch {
    return '0.3.0';
  }
}

await mkdir(vendorDir, { recursive: true });
const copied = [];
for (const [srcRel, destName] of FILES) {
  const src = join(sourceRoot, srcRel);
  const dest = join(vendorDir, destName);
  await mkdir(dirname(dest), { recursive: true });
  await copyFile(src, dest);
  copied.push(destName);
}

const manifest = {
  package: '@craft-kit/*',
  version: await readVersion(sourceRoot),
  sourceCommit: readGitCommit(sourceRoot),
  syncedAt: new Date().toISOString(),
  files: copied,
};

await writeFile(join(vendorDir, 'MANIFEST.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
console.log(JSON.stringify({ synced: true, vendorDir, manifest }, null, 2));
