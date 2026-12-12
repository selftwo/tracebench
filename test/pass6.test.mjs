import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { openStudio } from '../lib/studio.mjs';
import { clampWithRubberband, formatDate, plural, rubberband } from '../ui/format.mjs';
import { createConfirmButton } from '../ui/vendor/craft-kit/confirm-button.js';
import { createDecisionCard } from '../ui/vendor/craft-kit/decision-card.js';
import { mountWriting } from '../ui/studio.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));

test('Craft-Kit v0.3 vendor files and manifest are standalone-wired in index.html', async () => {
  const manifest = JSON.parse(await readFile(join(repo, 'ui/vendor/craft-kit/MANIFEST.json'), 'utf8'));
  assert.equal(manifest.version, '0.3.0');
  assert.equal(manifest.sourceCommit, 'ddc84c7');
  for (const name of ['tokens.css', 'editorial.css', 'density-motion.css', 'primitives.css', 'confirm-button.js', 'decision-card.js']) {
    assert.ok(manifest.files.includes(name), `manifest must list ${name}`);
    const content = await readFile(join(repo, 'ui/vendor/craft-kit', name), 'utf8');
    assert.ok(content.length > 100, `vendored ${name} must be non-empty`);
  }
  const html = await readFile(join(repo, 'index.html'), 'utf8');
  assert.match(html, /data-surface-mode="prosumer"/);
  assert.match(html, /\/ui\/vendor\/craft-kit\/tokens\.css/);
  assert.match(html, /\/ui\/vendor\/craft-kit\/editorial\.css/);
  assert.match(html, /\/ui\/vendor\/craft-kit\/density-motion\.css/);
  assert.equal(/[\u2318\u2325\u2303\u21e7]/.test(html), false, 'index.html must not contain Mac-only modifier glyphs');
});

test('plural(), formatDate(), and Apple rubberband() helpers behave deterministically', () => {
  assert.equal(plural(0, 'card', 'cards'), '0 cards');
  assert.equal(plural(1, 'card', 'cards'), '1 card');
  assert.equal(plural(2, 'card', 'cards'), '2 cards');
  assert.equal(plural(1, 'run', 'runs'), '1 run');
  assert.equal(plural(1, 'recorded step', 'recorded steps'), '1 recorded step');
  assert.equal(plural(1, 'local note', 'local notes'), '1 local note');

  const now = Date.parse('2026-12-12T12:00:00.000Z');
  assert.equal(formatDate('2026-12-12T11:59:40.000Z', now), 'Just now');
  assert.equal(formatDate('2026-12-12T11:45:00.000Z', now), '15m ago');
  assert.equal(formatDate('2026-12-12T09:00:00.000Z', now), '3h ago');
  assert.equal(formatDate('2026-12-10T12:00:00.000Z', now), '2d ago');
  assert.equal(formatDate('2026-11-28T12:00:00.000Z', now), 'Nov 28, 2026');
  assert.equal(formatDate('', now), 'Date unavailable');

  assert.equal(rubberband(0, 1000), 0);
  const damp = rubberband(-120, 1000, 0.55);
  assert.ok(damp < 0 && damp > -120, 'overshoot must be damped');
  const clamped = clampWithRubberband(-100, 0, 800, 1000);
  assert.equal(clamped.clamped, 0);
  assert.equal(clamped.overshot, true);
  assert.ok(clamped.pos < 0 && clamped.pos > -100);
});

test('Spatial Board uses compositor-only translate3d drag with multi-touch guard and zero style.left/top', async () => {
  const boardSrc = await readFile(join(repo, 'ui/board.mjs'), 'utf8');
  assert.equal(/\.style\.(?:left|top)\s*=/.test(boardSrc), false, 'board.mjs must never mutate style.left/top');
  assert.match(boardSrc, /translate3d\(/);
  assert.match(boardSrc, /scale\(1\.015\)/);
  assert.match(boardSrc, /activePointerId/);
  assert.match(boardSrc, /clampWithRubberband/);
  assert.match(boardSrc, /pointercancel/);
  assert.match(boardSrc, /createConfirmButton/);
});

test('ConfirmButton and DecisionCard + SettleGuard enforce Anomaly two-step & trust semantics', () => {
  let confirmed = 0;
  const btn = createConfirmButton({ label: 'Archive', armedLabel: 'Confirm archive', armDurationMs: 4000, onConfirm: () => { confirmed++; } });
  assert.equal(btn.getState(), 'idle');
  assert.equal(btn.click(), 'armed');
  assert.equal(confirmed, 0);
  assert.equal(btn.click(), 'confirmed');
  assert.equal(confirmed, 1);
  btn.destroy();

  let now = 1000;
  let approved = 0;
  const card = createDecisionCard({
    title: 'Proposed edit',
    verifiedFacts: [{ label: 'Base rev', value: 'v2' }],
    unverifiedRationale: 'Agent-claimed justification.',
    settleMs: 600,
    now: () => now,
    onApprove: () => { approved++; },
  });
  assert.equal(card.isSettled(), false);
  assert.equal(card.approve(), false, 'SettleGuard must block instant approval');
  assert.equal(approved, 0);
  now += 650;
  assert.equal(card.isSettled(), true);
  assert.equal(card.approve(), true);
  assert.equal(approved, 1);
  card.destroy();
});

test('Studio margin renders two-zone trust separation and preserves Maggie Appleton human:false authoring wall', async () => {
  const studio = openStudio(':memory:', { human: false });
  try {
    assert.throws(
      () => studio.human({ action: 'newDraft', title: 'Blocked', kind: 'prose', text: 'Nope' }),
      (err) => err.code === 'FORBIDDEN' && /writing interface/i.test(err.message),
    );
  } finally {
    studio.close();
  }

  const doc = {
    documentElement: { dataset: {} },
    createElement: () => ({ dataset: {}, children: [], setAttribute() {}, append(c) { this.children.push(c); }, replaceChildren() { this.children = []; } }),
    createTextNode: (t) => ({ textContent: t }),
    addEventListener() {},
    removeEventListener() {},
  };
  const root = {
    ownerDocument: doc,
    html: '',
    classList: { add() {} },
    setAttribute() {},
    addEventListener() {},
    removeEventListener() {},
    contains() { return true; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    set innerHTML(v) { this.html = v; },
  };
  const controller = mountWriting(root, {
    get: () => ({
      drafts: [{ id: 'd1', title: 'Draft', kind: 'prose', text: 'A synthetic draft.', revision: 1, sourceRef: null }],
      cards: [{ id: 'c1', kind: 'quote', title: 'Quote', body: 'One card', lane: 'Inbox', rank: 0 }],
      items: [{ id: 'm1', kind: 'suggestion', draftId: 'd1', elf: 'trimmer', text: 'Tighten wording.', quote: 'synthetic', replacement: 'sample', baseRevision: 1, start: 2, end: 11, status: 'pending' }],
      requests: [],
      pins: [],
      prefs: {},
    }),
    act: async () => ({}),
  });
  await controller.ready;
  assert.match(root.html, /data-zone="verified"/);
  assert.match(root.html, /data-zone="unverified"/);
  assert.match(root.html, /ck-unverified-tag">Unverified</);
  assert.match(root.html, /Notes board · 1 card/);
  assert.equal(/[\u2318\u2325\u2303\u21e7]/.test(root.html), false);
  controller.dispose();
});
