import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { openStore } from '../lib/store.mjs';
import { openStudio } from '../lib/studio.mjs';
import { serve } from '../lib/server.mjs';
import { renderMarkdown } from '../lib/markdown.mjs';
import { demo } from '../examples/demo.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));
const shotsDir = resolve(repo, process.env.TRACEBENCH_PASS6_SHOTS ?? 'data/screenshots/pass6-synthetic');
await mkdir(shotsDir, { recursive: true, mode: 0o700 });

const temp = await mkdtemp(join(tmpdir(), 'tracebench-pass6-shots-'));
const store = openStore(join(temp, 'demo.db'));
store.ingest(demo, renderMarkdown);
const studio = openStudio(join(temp, 'demo.studio.db'), { human: true });
const server = serve(store, resolve(repo, 'dist'), studio).listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = `http://127.0.0.1:${server.address().port}`;

// Pre-seed rich synthetic Studio state (fictional example data only)
const { draft } = studio.human({
  action: 'newDraft',
  title: 'Reconciling the renewal date conflict',
  kind: 'prose',
  text: 'The two fictional extractors returned different dates. Sample A gave June 1 while Sample B gave July 1. We should check the original page before choosing.',
  sourceRef: {
    type: 'doc',
    id: 'brief-r1',
    title: 'Welcome to the sample archive',
    quote: 'Sample A recorded June 1; Sample B recorded July 1.',
  },
});
studio.human({
  action: 'saveDraft',
  id: draft.id,
  baseRevision: 1,
  text: 'In order to resolve the conflicting dates, we checked the the fictional renewal table carefully. Sample A recorded June 1, while Sample B recorded July 1 — yet neither extractor always guarantees accuracy. (( ask: Which page holds the signed schedule? ))',
});

const c1 = studio.human({
  action: 'pin',
  kind: 'quote',
  title: 'Sample A vs. Sample B dates',
  body: 'Two fictional extraction tools read an invented maintenance agreement and returned different renewal dates. Sample A recorded June 1; Sample B recorded July 1.',
  sourceRef: { type: 'doc', id: 'brief-r1', title: 'Welcome to the sample archive', quote: 'Sample A recorded June 1; Sample B recorded July 1.' },
  lane: 'Inbox',
  tags: ['evidence', 'date-conflict'],
  x: 32,
  y: 34,
}).card;

const c2 = studio.human({
  action: 'pin',
  kind: 'figure',
  title: 'Authoring boundary diagram',
  body: 'Human writes prose on the warm sheet; five bounded elves stay strictly in the margin.',
  sketch: '<svg viewBox="0 0 240 88"><rect x="8" y="14" width="92" height="58" rx="6" fill="none" stroke="#1F5C4A" stroke-width="2"/><text x="54" y="40" text-anchor="middle" font-size="11" fill="#1E1B18">Human Prose</text><text x="54" y="56" text-anchor="middle" font-size="9" fill="#524B42">direct edits only</text><line x1="100" y1="43" x2="138" y2="43" stroke="#B85134" stroke-width="2" stroke-dasharray="4 3"/><rect x="140" y="14" width="92" height="58" rx="6" fill="none" stroke="#B85134" stroke-width="2"/><text x="186" y="40" text-anchor="middle" font-size="11" fill="#1E1B18">5 Margin Elves</text><text x="186" y="56" text-anchor="middle" font-size="9" fill="#524B42">notes &amp; marks</text></svg>',
  lane: 'Developing',
  status: 'sketched',
  tags: ['architecture', 'diagram'],
  x: 364,
  y: 34,
}).card;

studio.human({
  action: 'pin',
  kind: 'question',
  title: 'Verify signed schedule page',
  body: 'Does the original agreement list an auto-renewal grace window after June 1?',
  lane: 'Ready',
  tags: ['open-question'],
  x: 696,
  y: 34,
});

const draftCard = studio.snapshot().cards.find((c) => c.draftId === draft.id);
if (draftCard) studio.human({ action: 'positionCard', id: draftCard.id, x: 696, y: 245 });

studio.margin({
  kind: 'margin_card',
  elf: 'architect',
  quoteRef: 'brief-r2',
  text: 'Suggested bridge: state clearly that disagreement between two saved runs does not prove either date is right.',
});

const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const issues = { external: 0, failed: 0, http: 0, console: 0, pageerror: 0 };
  await context.route('**/*', (r) => {
    if (new URL(r.request().url()).origin !== origin) { issues.external++; return r.abort(); }
    return r.continue();
  });
  page.on('requestfailed', () => issues.failed++);
  page.on('response', (r) => { if (r.status() >= 400) issues.http++; });
  page.on('console', (m) => { if (m.type() === 'error') issues.console++; });
  page.on('pageerror', () => issues.pageerror++);
  await page.addInitScript(() => {
    const orig = window.setInterval;
    window.__intervals = 0;
    window.setInterval = (...a) => { window.__intervals++; return orig(...a); };
  });

  const assertNoOverflow = async (label) => {
    const ok = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    assert.ok(ok, `Horizontal overflow detected on ${label}`);
  };

  // 1. Reader Paper & Ink sanctuary view (studio closed for focused reading check)
  await page.goto(origin);
  await page.locator('#studio-writing').waitFor();
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
  assert.equal(await page.locator('html').getAttribute('data-surface-mode'), 'prosumer');
  await page.locator('#studio-toggle').click();
  await page.locator('#reader').waitFor();
  await assertNoOverflow('reader-paper');
  await page.screenshot({ path: join(shotsDir, 'reader-paper-1440x900.png'), animations: 'disabled' });

  // Reopen studio for split Paper & Ink view + Elves + DecisionCard trust separation
  await page.locator('#studio-toggle').click();
  await page.locator('#studio-writing').waitFor();
  await page.getByTestId('studio-elf-trimmer').click();
  await page.locator('[data-testid="studio-margin-item"][data-elf="trimmer"]').first().waitFor();
  await page.getByTestId('studio-elf-fact_checker').click();
  await page.locator('[data-testid="studio-margin-item"][data-elf="fact_checker"]').first().waitFor();
  await page.getByTestId('studio-elf-devils_advocate').click();
  await page.locator('[data-testid="studio-margin-item"][data-elf="devils_advocate"]').first().waitFor();

  // Verify two-zone trust separation + DecisionCard SettleGuard + ConfirmButton presence
  assert.ok(await page.locator('[data-zone="verified"]').count() >= 1);
  assert.ok(await page.locator('[data-zone="unverified"] .ck-unverified-tag').count() >= 1);
  assert.ok(await page.locator('.ck-decision-card').count() >= 1);

  await page.locator('#studio-writing').evaluate((el) => { el.scrollTop = 580; });
  await assertNoOverflow('studio-paper');
  await page.screenshot({ path: join(shotsDir, 'studio-paper-1440x900.png'), animations: 'disabled' });

  // 2. Ramble Focus Mode ('r') + Offline Copy Check + Initial vs. Now diff
  await page.locator('#studio-writing').evaluate((el) => { el.scrollTop = 0; });
  await page.keyboard.press('r');
  assert.equal(await page.locator('html').getAttribute('data-ramble'), 'on');
  await page.getByTestId('studio-ramble-bar').waitFor();
  await page.getByTestId('studio-copy-check').click();
  await page.getByTestId('studio-diff-toggle').click();
  await page.getByTestId('studio-diff-drawer').waitFor();
  await page.locator('[data-testid="studio-diff-text"] ins').first().waitFor();
  await page.locator('[data-testid="studio-diff-text"] del').first().waitFor();
  await assertNoOverflow('studio-ramble');
  await page.screenshot({ path: join(shotsDir, 'studio-ramble-1440x900.png'), animations: 'disabled' });

  // Exit Ramble Focus back to split view
  await page.keyboard.press('r');
  assert.equal(await page.locator('html').getAttribute('data-ramble'), 'off');

  // 3. Board -> Spatial Canvas mode + translate3d positioning + ConfirmButton arming + multi-select
  await page.getByRole('button', { name: 'Board', exact: true }).click();
  await page.getByTestId('studio-board').waitFor();
  await page.getByTestId('board-mode-canvas').click();
  await page.getByTestId('board-canvas').waitFor();

  // Confirm cards use transform translate3d (not left/top)
  const cardTransform = await page.locator(`.board-canvas-card[data-card-id="${c1.id}"]`).evaluate((el) => ({
    transform: el.style.transform,
    left: el.style.left,
    top: el.style.top,
  }));
  assert.match(cardTransform.transform, /translate3d\(/);
  assert.equal(cardTransform.left, '');
  assert.equal(cardTransform.top, '');

  // Confirm ConfirmButton arms in place on single click without firing modal or archiving prematurely
  const firstArchive = page.getByTestId('board-archive-confirm').first();
  await firstArchive.click();
  assert.equal(await firstArchive.getAttribute('data-confirm-state'), 'armed');
  await page.keyboard.press('Escape');
  assert.equal(await firstArchive.getAttribute('data-confirm-state'), 'idle');

  await page.locator(`[data-board-select="${c1.id}"]`).check();
  await page.locator(`[data-board-select="${c2.id}"]`).check();
  const weaveBtn = page.getByTestId('board-weave');
  assert.equal(await weaveBtn.isDisabled(), false);
  assert.match(await weaveBtn.innerText(), /Weave Selected.*\(2\)/);
  await assertNoOverflow('board-canvas');
  await page.screenshot({ path: join(shotsDir, 'board-canvas-1440x900.png'), animations: 'disabled' });

  // 4. Warm Charcoal dark mode Studio
  await page.getByRole('button', { name: 'Briefings', exact: true }).click();
  await page.locator('#studio-writing').waitFor();
  await page.getByRole('button', { name: 'Toggle color theme' }).click();
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
  await page.locator('#studio-writing').evaluate((el) => { el.scrollTop = 580; });
  await assertNoOverflow('studio-charcoal');
  await page.screenshot({ path: join(shotsDir, 'studio-charcoal-1440x900.png'), animations: 'disabled' });

  assert.equal(await page.evaluate(() => window.__intervals), 0, 'Zero polling intervals');
  assert.deepEqual(issues, { external: 0, failed: 0, http: 0, console: 0, pageerror: 0 });
  console.log(JSON.stringify({ pass6Flight: true, shotsDir, issues }));
  await context.close();
} finally {
  await browser.close();
  await new Promise((r) => { server.close(r); server.closeAllConnections(); });
  studio.close();
  store.close();
  await rm(temp, { recursive: true, force: true });
}
