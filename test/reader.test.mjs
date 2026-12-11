import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

let browser;
const source = await readFile(new URL('../ui/reader.mjs', import.meta.url), 'utf8');
const css = await readFile(new URL('../ui/reader.css', import.meta.url), 'utf8');
const fixture = `<h1>Synthetic reader fixture</h1>
<p>Opening source paragraph with <em>original emphasis</em> and [T2].</p>
<h2 id="source-heading">Synthetic section one</h2>
<p>A source-backed lead with <mark data-annotation-id="saved">a saved highlight</mark> and [M2848–2865].</p>
<p>Details and a split citation [C<mark data-annotation-id="split">354</mark>–404] remain available.</p>
<table><thead><tr><th>Evidence</th></tr></thead><tbody><tr><td>Synthetic table [T3]</td></tr></tbody></table>
<h3>Synthetic table section</h3>
<table><tbody><tr><td>No paragraph summary supplied.</td></tr></tbody></table>
<h2>Final synthetic section</h2>
<p>A final source paragraph with [T4] and [T5] for navigation.</p>
<ul><li>First item</li><li>Second item with <strong>source markup</strong></li></ul>
<pre>[T90] literal source</pre>
<p><a href="#source-heading">[T91]</a> and <code>[T92]</code> keep their semantics.</p>`;

before(async () => { browser = await chromium.launch({ headless: true }); });
after(async () => { await browser?.close(); });

async function syntheticPage(t, html = fixture) {
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  t.after(() => page.close());
  await page.route('**/*', route => route.abort());
  await page.setContent(`<style>body{margin:0}#reader{height:240px;width:600px;overflow:auto;padding:20px;line-height:1.7}p{margin:1em 0}table{height:180px}h2{margin-top:32px}</style><article id="reader">${html}</article>`);
  await page.addStyleTag({ content: css });
  await page.evaluate(async moduleURL => {
    window.readerAPI = await import(moduleURL);
    window.root = document.querySelector('#reader');
    window.originalText = root.textContent;
    window.evidence = [];
  }, `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
  return page;
}

test('setup, both densities, expansion and repeated setup preserve source text and marks', async t => {
  const page = await syntheticPage(t);
  const result = await page.evaluate(() => {
    const mark = root.querySelector('mark');
    const emphasis = root.querySelector('em');
    readerAPI.prepareReader(root, { onEvidence: citation => evidence.push(citation) });
    const ids = [...root.querySelectorAll('[data-review-block]')].map(element => element.id);
    const checks = [root.textContent === originalText, root.dataset.density === 'full'];
    readerAPI.setDensity(root, 'scan');
    checks.push(root.textContent === originalText);
    root.querySelectorAll('.reader-section-toggle').forEach(button => button.click());
    checks.push(root.textContent === originalText);
    readerAPI.setDensity(root, 'full');
    readerAPI.prepareReader(root);
    checks.push(root.textContent === originalText, root.contains(mark), root.contains(emphasis));
    return { checks, ids, afterIds: [...root.querySelectorAll('[data-review-block]')].map(element => element.id), sections: root.querySelectorAll('[data-reader-section]').length, controlsEmpty: [...root.querySelectorAll('.reader-section-toggle')].every(button => !button.textContent && button.getAttribute('aria-label')), sourceId: root.querySelector('#source-heading')?.id };
  });
  assert.ok(result.checks.every(Boolean));
  assert.deepEqual(result.ids, result.afterIds);
  assert.equal(result.sections, 4);
  assert.equal(result.controlsEmpty, true);
  assert.equal(result.sourceId, 'source-heading');
});

test('Scan hides supporting prose but keeps real leads and evidence tables; Full restores every source block', async t => {
  const page = await syntheticPage(t);
  const result = await page.evaluate(() => {
    readerAPI.prepareReader(root, { density: 'scan' });
    const section = root.querySelectorAll('[data-reader-section]')[1];
    const detail = section.querySelectorAll('p')[1];
    const tableOnlySection = root.querySelectorAll('[data-reader-section]')[2];
    const hidden = getComputedStyle(detail).display === 'none';
    const leadVisible = getComputedStyle(section.querySelector('.reader-lead')).display !== 'none';
    const tableVisible = getComputedStyle(tableOnlySection.querySelector('table')).display !== 'none';
    const noFakeSummary = !tableOnlySection.querySelector('.reader-lead') && root.textContent === originalText;
    section.querySelector('button.reader-section-toggle').click();
    const expanded = getComputedStyle(detail).display !== 'none';
    section.querySelector('button.reader-section-toggle').click();
    const collapsed = getComputedStyle(detail).display === 'none';
    readerAPI.setDensity(root, 'full');
    return { hidden, leadVisible, tableVisible, noFakeSummary, expanded, collapsed, full: [...root.querySelectorAll('[data-review-block]')].every(block => getComputedStyle(block).display !== 'none'), text: root.textContent === originalText };
  });
  assert.ok(Object.values(result).every(Boolean), JSON.stringify(result));
});

test('evidence chips preserve inline highlights and call the callback without inventing links', async t => {
  const page = await syntheticPage(t);
  const result = await page.evaluate(() => {
    readerAPI.prepareReader(root, { onEvidence: citation => evidence.push(citation) });
    root.querySelectorAll('.reader-evidence').forEach(button => button.click());
    const firstCount = evidence.length;
    readerAPI.prepareReader(root, { onEvidence: citation => evidence.push(`updated:${citation}`) });
    root.querySelector('.reader-evidence').click();
    return { evidence, firstCount, chips: root.querySelectorAll('.reader-evidence').length, links: root.querySelectorAll('a').length, splitMark: root.querySelector('.reader-evidence mark')?.textContent, text: root.textContent === originalText };
  });
  assert.deepEqual(result.evidence, ['[T2]', '[M2848–2865]', '[C354–404]', '[T3]', '[T4]', '[T5]', 'updated:[T2]']);
  assert.equal(result.chips, result.firstCount);
  assert.equal(result.links, 1);
  assert.equal(result.splitMark, '354');
  assert.ok(result.text);
});

test('navigation activates focusable blocks, reveals hidden sections and scrolls only root', async t => {
  const page = await syntheticPage(t);
  const result = await page.evaluate(() => {
    readerAPI.prepareReader(root, { density: 'scan' });
    const noInitialBlock = readerAPI.activeBlock(root) === null;
    const first = readerAPI.moveBlock(root, 1);
    const firstFocused = document.activeElement === first;
    const located = readerAPI.locateHeading(root, /final synthetic/ig);
    const activeHeading = readerAPI.activeBlock(root) === located;
    const scrolled = root.scrollTop > 0;
    const moved = readerAPI.moveBlock(root, 2);
    const section = moved.closest('[data-reader-section]');
    const revealed = section.dataset.expanded === 'true' && section.querySelector('.reader-section-toggle').getAttribute('aria-expanded') === 'true';
    const last = readerAPI.moveBlock(root, 1000);
    const clampLast = readerAPI.moveBlock(root, 1) === last;
    const clampFirst = readerAPI.moveBlock(root, -1000) === first;
    return { noInitialBlock, firstFocused, activeHeading, scrolled, revealed, clampLast, clampFirst, outerStill: window.scrollY === 0, focusable: [...root.querySelectorAll('[data-review-block]')].every(block => block.tabIndex === -1), text: root.textContent === originalText, unmatched: readerAPI.locateHeading(root, 'not a fixture heading') === null };
  });
  assert.ok(Object.values(result).every(Boolean), JSON.stringify(result));
});

test('block identifiers survive re-render and existing offset anchors still select exact source', async t => {
  const page = await syntheticPage(t);
  const result = await page.evaluate(html => {
    const quote = 'a saved highlight';
    const start = root.textContent.indexOf(quote);
    readerAPI.prepareReader(root);
    const ids = [...root.querySelectorAll('[data-review-block]')].map(block => block.id);
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node, at = 0, from, to;
    while ((node = walker.nextNode())) {
      if (start >= at && start < at + node.length) from = [node, start - at];
      if (start + quote.length > at && start + quote.length <= at + node.length) to = [node, start + quote.length - at];
      at += node.length;
    }
    const range = document.createRange();
    range.setStart(...from); range.setEnd(...to);
    const selected = range.toString();
    root.innerHTML = html;
    readerAPI.prepareReader(root);
    return { selected, ids, freshIds: [...root.querySelectorAll('[data-review-block]')].map(block => block.id), text: root.textContent === originalText };
  }, fixture);
  assert.equal(result.selected, 'a saved highlight');
  assert.deepEqual(result.ids, result.freshIds);
  assert.ok(result.text);
});

test('empty and heading-free roots work and invalid density is rejected before mutation', async t => {
  const page = await syntheticPage(t, '');
  const result = await page.evaluate(() => {
    readerAPI.prepareReader(root);
    const empty = readerAPI.activeBlock(root) === null && readerAPI.moveBlock(root, 1) === null;
    root.innerHTML = '<p>Synthetic paragraph without a heading and with [T1].</p>';
    readerAPI.prepareReader(root);
    const snapshot = root.innerHTML;
    let rejected = false;
    try { readerAPI.prepareReader(root, { density: 'invalid' }); } catch (error) { rejected = error instanceof RangeError; }
    return { empty, rejected, unchanged: snapshot === root.innerHTML, lead: !!root.querySelector('.reader-lead'), sections: root.querySelectorAll('[data-reader-section]').length };
  });
  assert.ok(result.empty && result.rejected && result.unchanged && result.lead);
  assert.equal(result.sections, 1);
});
