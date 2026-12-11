import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SYNTHETIC_HTML =
  '<h1>Follow the recorded evidence</h1>' +
  '<p><strong>Sample text for visual verification.</strong> Start with the saved run and mark the earliest difference it actually records.</p>' +
  '<h2>What the evidence can show</h2>' +
  '<table><thead><tr><th scope="col">Recorded</th><th scope="col">Still unknown</th></tr></thead>' +
  '<tbody><tr><td>Both runs used the same sample input.</td><td>Whether the first disagreement caused the later result.</td></tr></tbody></table>' +
  '<blockquote>Record the finding and the open question separately.</blockquote>';

export async function verifyReader({ browser, origin, shots }) {
  if (shots) {
    await mkdir(shots, { recursive: true, mode: 0o700 });
  }

  // API-level contract checks (read-only / non-mutating)
  const probe = await browser.newContext();
  async function getJson(path) {
    const res = await probe.request.get(origin + path);
    assert.ok(res.ok(), `${path.split('?')[0]}: HTTP ${res.status()}`);
    return res.json();
  }

  const queue = await getJson('/api/queue');
  assert.ok(Array.isArray(queue.items), 'GET /api/queue must return items array');
  assert.ok(queue.signals && typeof queue.signals === 'object', 'GET /api/queue must return signals');
  assert.equal(typeof queue.signals.unread, 'number');
  assert.equal(typeof queue.signals.changed, 'number');
  assert.equal(typeof queue.signals.openDecisions, 'number');

  const handoff = await getJson('/api/handoff?sinceLast=1');
  assert.equal(handoff.schemaVersion, 1);
  assert.equal(handoff.execution, 'none');
  assert.ok(Array.isArray(handoff.annotations), 'GET /api/handoff must return annotations array');
  assert.ok(Array.isArray(handoff.decisions), 'GET /api/handoff must return decisions array');
  await probe.close();

  const outcomes = [];
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 1280, height: 800 },
  ]) {
    const context = await browser.newContext({
      viewport,
      serviceWorkers: 'block',
      acceptDownloads: true, permissions:['clipboard-read','clipboard-write'],
    });
    let external = 0;
    let failed = 0;
    let consoleErrors = 0;
    let pageErrors = 0;
    let httpErrors = 0;

    await context.route('**/*', (route) => {
      if (new URL(route.request().url()).origin !== origin) {
        external++;
        return route.abort();
      }
      return route.continue();
    });

    const page = await context.newPage();
    await page.addInitScript(()=>{const original=window.setInterval;window.__tracebenchIntervals=0;window.setInterval=(...args)=>{window.__tracebenchIntervals++;return original(...args);};});
    page.setDefaultTimeout(3000);
    page.on('requestfailed', () => failed++);
    page.on('response', (r) => {
      if (r.status() >= 400) httpErrors++;
    });
    page.on('console', (m) => {
      if (m.type() === 'error') consoleErrors++;
    });
    page.on('pageerror', () => pageErrors++);

    const shot = async (name, mask = []) => {
      if (!shots) return;
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        'Page overflows viewport horizontally',
      );
      await page.screenshot({
        path: `${shots.replace(/\/$/, '')}/${name}-${viewport.width}x${viewport.height}.png`,
        mask,
        maskColor: '#344239',
        animations: 'disabled',
      });
    };

    await page.goto(origin);
    if(viewport.width>=1280) {await page.locator('#studio-toggle[aria-expanded="true"]').waitFor();await page.locator('#studio-toggle').click();}
    await page.getByRole('button', { name: 'Briefings', exact: true }).click();

    const signals = page.getByTestId('signals');
    await signals.waitFor();

    const queueItems = page.getByTestId('queue-item');
    await queueItems.first().waitFor();
    await page.getByTestId('doc-row').first().waitFor();

    // Verify queue filter exists
    const queueFilter = page.locator('#queue-filter');
    await queueFilter.waitFor();

    // Open R1 reading item
    const r1 = page.locator('[data-testid="queue-item"][data-queue-id="r1"]');
    await r1.waitFor();
    await r1.click();

    const reader = page.locator('#reader');
    await reader.waitFor();
    const hasStructuredHtml = await reader.evaluate((el) => {
      const root = el.tagName === 'IFRAME' ? el.contentDocument?.body : el;
      return root?.querySelector('h1,h2,h3,p') != null;
    });
    assert.ok(hasStructuredHtml, 'Reader must render structured HTML');

    // Privacy-safe screenshot with synthetic prose substituted only during capture
    await reader.evaluate((el, html) => { el.innerHTML = html; }, SYNTHETIC_HTML);
    await shot('reader', [page.getByTestId('queue-item')]);
    // Reopen to restore actual DOM enhancement and block anchors.
    await r1.click();
    await page.waitForFunction(()=>document.querySelector('#workspace')?.getAttribute('aria-busy')==='false');

    // Switch to Scan density and add a note while in Scan mode
    await page.locator('#density-scan').click();
    assert.equal(await reader.getAttribute('data-density'),'scan');
    await reader.locator('table').first().waitFor();
    const receipt=reader.locator('.section-receipt').first();
    if(viewport.width===1440){
      assert.equal(await receipt.getAttribute('data-section-status'),'unread');
      await receipt.click();
      await page.getByRole('button',{name:'Section seen',exact:true}).first().waitFor();
      const response=await page.request.get(origin+'/api/doc?id=brief-r1');
      assert.ok((await response.json()).sections[0].seenAt);
    }
    await reader.evaluate((el) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode()) && node.length < 8) {
        /* find passage */
      }
      if (node) {
        const range = document.createRange();
        range.setStart(node, 0);
        range.setEnd(node, Math.min(node.length, 20));
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      }
    });
    await page.keyboard.press('a');
    await page.locator('#note-kind').selectOption('directive');
    await page.locator('#note-tag').fill('reader_check');
    await page.locator('#note-text').fill(`Scan note ${viewport.width}`);
    await page.getByRole('button', { name: 'Save note', exact: true }).click();
    await reader.locator('mark').first().waitFor();

    // Switch to Full density and verify table renders in Full
    await page.locator('#density-full').click();
    await reader.locator('table').first().waitFor();
    if (process.env.TRACEBENCH_SYNTHETIC==='1') await shot('review-full');

    // Mark seen
    if (viewport.width===1440) {
      await reader.focus();
      await page.keyboard.press('m');
      await r1.getByText('Seen',{exact:true}).waitFor();
    }
    await reader.focus();
    await page.keyboard.press('j');
    const blockId=await reader.locator('[data-review-active]').getAttribute('id');
    await page.keyboard.press('j');
    assert.notEqual(await reader.locator('[data-review-active]').getAttribute('id'),blockId);
    await page.keyboard.press('k');
    assert.equal(await reader.locator('[data-review-active]').getAttribute('id'),blockId);
    await page.keyboard.press('s');
    assert.equal(await reader.getAttribute('data-density'),'scan');
    const before=await reader.evaluate(el=>el.scrollTop);
    await page.locator('.reader-more summary').click();
    await page.locator('#open-traces').click();
    await page.getByRole('heading',{name:'Recorded runs'}).waitFor();
    await page.keyboard.press('Alt+ArrowLeft');
    await reader.waitFor();
    assert.equal(await reader.getAttribute('data-density'),'scan');
    assert.equal(await reader.locator('[data-review-active]').getAttribute('id'),blockId);
    assert.equal(await reader.evaluate(el=>el.scrollTop),before);
    if (process.env.TRACEBENCH_SYNTHETIC==='1') await shot('review-scan');
    await page.keyboard.press('/');
    await page.getByRole('searchbox').waitFor();
    await page.keyboard.type('adjk');
    assert.equal(await page.getByRole('searchbox').inputValue(),'adjk','Reader shortcuts must not intercept typing');
    await page.keyboard.press('Escape');
    await reader.waitFor();
    assert.equal(await reader.locator('[data-review-active]').getAttribute('id'),blockId);

    // Decision card P1: unselected on open, explicit selection, held on reload
    const p1=page.locator(`[data-testid="queue-item"][data-queue-id="${viewport.width===1440?'p1':'p2'}"]`);
    await p1.waitFor();
    await p1.click();

    const decisionSelect = page.locator('#review-decision');
    await decisionSelect.waitFor();
    assert.equal(await decisionSelect.inputValue(), '', 'Decision select must be blank by default on open');

    const saved=page.waitForResponse(r=>r.url().endsWith('/api/queue') && r.request().method()==='POST');
    await decisionSelect.selectOption('keep');
    assert.equal((await saved).status(),200);
    await page.reload();
    await p1.click();
    await decisionSelect.waitFor();
    assert.equal(await decisionSelect.inputValue(), 'keep', 'Selected decision must persist across reload');

    // Agent brief preview & copy panel
    await page.locator('#agent-brief').click();
    await page.locator('#agent-brief-copy').waitFor();
    await page.waitForFunction(()=>document.querySelector('#handoff-content')?.value.includes('"execution": "none"'));
    const snapshot=JSON.parse(await page.locator('#handoff-content').inputValue());
    assert.ok(snapshot.annotations.some(n=>n.kind==='directive' && n.sourceLocation && n.quote && n.note===`Scan note ${viewport.width}`));
    assert.ok(snapshot.decisions.some(d=>d.decision==='keep'));
    assert.equal(await page.evaluate(()=>window.__tracebenchIntervals),0,'No background interval timers');
    if (process.env.TRACEBENCH_SYNTHETIC==='1') await shot('review-handoff');
    const ack=page.waitForResponse(r=>r.url().endsWith('/api/handoff/checkpoint') && r.request().method()==='POST');
    await page.locator('#agent-brief-copy').click();
    assert.equal((await ack).status(),200);
    const copied=await page.evaluate(()=>navigator.clipboard.readText());
    assert.equal(JSON.parse(copied).watermark,snapshot.watermark);
    const pending=(await (await page.request.get(origin+'/api/handoff?sinceLast=1')).json());
    assert.deepEqual([pending.annotations,pending.decisions],[[],[]]);

    assert.deepEqual(
      { external, failed, consoleErrors, pageErrors, httpErrors },
      { external: 0, failed: 0, consoleErrors: 0, pageErrors: 0, httpErrors: 0 },
    );
    outcomes.push({
      viewport: `${viewport.width}×${viewport.height}`,
      external,
      failed,
      consoleErrors,
      pageErrors,
      httpErrors,
    });
    await context.close();
  }

  return { ok: true, outcomes };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const origin = new URL(process.env.TRACEBENCH_URL ?? 'http://127.0.0.1:8799').origin;
  const shots = process.env.TRACEBENCH_SHOTS ?? fileURLToPath(new URL('../data/screenshots/', import.meta.url));
  const browser = await chromium.launch({ headless: true });
  try {
    const result = await verifyReader({ browser, origin, shots });
    console.log(JSON.stringify({ ...result, screenshots: shots }));
  } finally {
    await browser.close();
  }
}
