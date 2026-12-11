import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const origin = new URL(process.env.TRACEBENCH_URL ?? 'http://127.0.0.1:8799').origin;
const shots=(process.env.TRACEBENCH_SHOTS ?? fileURLToPath(new URL('../data/screenshots/',import.meta.url))).replace(/\/?$/,'/');
const synthetic=process.env.TRACEBENCH_SYNTHETIC==='1';
await mkdir(shots,{recursive:true,mode:0o700});
const browser=await chromium.launch({headless:true});
const outcomes=[];
try {
  const probe=await browser.newContext();
  async function get(path) {
    const r=await probe.request.get(origin+path);
    assert.ok(r.ok(),`${path.split('?')[0]}: HTTP ${r.status()}`);
    return r.json();
  }
  const health=await get('/api/health');
  assert.equal(health.ok,true);
  const runs=await get('/api/runs?kind=extraction&limit=250');
  assert.equal(runs.total,Number(process.env.TRACEBENCH_EXPECTED_RUNS ?? 77));
  const byPDF=Map.groupBy(runs.items,r=>r.groupKey);
  const pair=[...byPDF.values()].find(rs=>rs.length>=2)?.slice(0,2);
  assert.ok(pair,'A real same-PDF comparison pair is required');
  const delta=await get(`/api/compare?${new URLSearchParams({a:pair[0].id,b:pair[1].id})}`);
  assert.ok(delta.rows.length>0);
  assert.ok(Number.isInteger(delta.firstDifference),'Chosen pair exposes a recorded difference');
  const docs=await get('/api/docs');
  assert.ok(docs.items.length>0);
  await probe.close();

  for (const viewport of [{width:1440,height:900},{width:1280,height:720}]) {
    const context=await browser.newContext({viewport,serviceWorkers:'block',acceptDownloads:true});
    let external=0,failed=0,consoleErrors=0,pageErrors=0,httpErrors=0;
    await context.route('**/*',route=>{
      if(new URL(route.request().url()).origin!==origin){external++;return route.abort();}
      return route.continue();
    });
    const page=await context.newPage();
    page.setDefaultTimeout(3000);
    page.on('requestfailed',()=>failed++);
    page.on('response',r=>{if(r.status()>=400) httpErrors++;});
    page.on('console',m=>{if(m.type()==='error') consoleErrors++;});
    page.on('pageerror',()=>pageErrors++);
    const nav=name=>page.getByRole('button',{name,exact:true}).click();
    const shot=async (name,mask=[])=>{
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Page overflows viewport horizontally');
      await page.screenshot({path:`${shots}${name}-${viewport.width}x${viewport.height}.png`,mask,maskColor:'#344239',animations:'disabled'});
    };
    await page.goto(origin);
    await page.locator('#studio-toggle[aria-expanded="true"]').waitFor();
    await page.locator('#studio-toggle').click();
    await page.getByTestId('doc-row').first().waitFor();
    await page.getByTestId('doc-row').first().click();
    const reader=page.locator('#reader');
    await reader.waitFor();
    const rendered=await reader.evaluate(el=>{
      const root=el.tagName==='IFRAME' ? el.contentDocument?.body : el;
      return root?.querySelector('h1,h2,h3,p') != null;
    });
    assert.ok(rendered,'Briefing must render structured HTML');
    // Check visual typography with sample prose substituted only during capture.
    const sourceHtml=await reader.evaluate(el=>el.innerHTML);
    await reader.evaluate(el=>{
      el.innerHTML='<h1>Follow the recorded evidence</h1><p><strong>Sample text for visual verification.</strong> Start with the saved run and mark the earliest difference it actually records.</p><h2>What the evidence can show</h2><table><thead><tr><th scope="col">Recorded</th><th scope="col">Still unknown</th></tr></thead><tbody><tr><td>Both runs used the same sample input.</td><td>Whether the first disagreement caused the later result.</td></tr></tbody></table><blockquote>Record the finding and the open question separately.</blockquote>';
    });
    await shot('briefings',[page.getByTestId('doc-row')]);
    await reader.evaluate((el,html)=>{el.innerHTML=html;},sourceHtml);
    await reader.evaluate(el=>{
      const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);let node;
      while((node=walker.nextNode()) && node.length<8) { /* Find a passage. */ }
      const range=document.createRange();range.setStart(node,0);range.setEnd(node,Math.min(node.length,22));
      const selection=getSelection();selection.removeAllRanges();selection.addRange(range);
    });
    await page.locator('#doc-note').click();
    assert.ok(!(await page.locator('#note-quote').innerText()).startsWith('Note on this'));
    await page.locator('#note-text').fill(`Briefing rehearsal ${viewport.width}`);
    await page.getByRole('button',{name:'Save note',exact:true}).click();
    await reader.locator('mark').first().waitFor();
    if (viewport.width===1280) {
      assert.equal(await page.locator('html').getAttribute('data-theme'),'light');
      await page.getByRole('button',{name:'Toggle color theme'}).click();
      assert.equal(await page.locator('html').getAttribute('data-theme'),'dark');
      await page.reload();
      assert.equal(await page.locator('html').getAttribute('data-theme'),'dark');
      await reader.locator('mark').first().waitFor();
    }
    await page.keyboard.press('Meta+k');
    const textbox=page.getByRole('searchbox').or(page.locator('#search-query')).first();
    await textbox.waitFor();
    await textbox.fill('extraction');
    await textbox.press('Enter');
    await page.locator('[data-search-hit]').first().waitFor();

    // Query the server-selected pair by its stable IDs through the comparison UI.
    await nav('Runs');
    await page.getByTestId('run-row').first().click();
    await page.locator('.waterfall').first().waitFor();
    await page.getByRole('button',{name:'error',exact:true}).click();
    await page.getByRole('button',{name:'error',exact:true,pressed:true}).waitFor();
    await page.getByRole('button',{name:'error',exact:true,pressed:true}).click();
    await page.getByRole('button',{name:'error',exact:true,pressed:false}).waitFor();
    if (synthetic) await shot('review-runs');
    const kind=page.locator('[data-filter="kind"]');
    if (await kind.count()) { await kind.fill('extraction');await kind.press('Enter'); }
    for (const r of pair) await page.locator(`[data-compare=${JSON.stringify(r.id)}]`).check();
    await page.getByRole('button',{name:/compare selected/i}).click();
    const first=page.locator('#first-diff');
    await first.waitFor();
    assert.match(await first.innerText(),/First difference/);
    await page.evaluate(()=>window.scrollTo(0,0));
    await shot('compare',synthetic?[]:[page.locator('.compare-header'),page.locator('.compare-cell pre'),page.locator('.compare-cell h3')]);
    await page.locator('body').press('d');
    const inspect=page.locator(`#difference-${delta.firstDifference} button[data-open-span]`).first();
    await inspect.click();
    await page.locator('[data-span-note]').waitFor();
    await page.locator('[data-span-text]').evaluate(el=>{
      const range=document.createRange();range.selectNodeContents(el);
      const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);
    });
    await page.locator('[data-span-note]').click();
    assert.ok(!(await page.locator('#note-quote').innerText()).startsWith('Note on this'), 'Selected span text must be captured');
    const marker=`Flight check ${viewport.width}`;
    await page.locator('#note-tag').fill('repeatable_pattern');
    await page.locator('#note-text').fill(marker);
    await page.getByRole('button',{name:'Save note',exact:true}).click();
    await page.getByTestId('annotation-item').filter({hasText:marker}).waitFor();
    await page.locator('[data-span-text] mark').first().waitFor();
    await page.reload();
    await nav('Notes');
    await page.getByTestId('annotation-item').filter({hasText:marker}).waitFor();
    for (const format of ['md','json']) {
      const [download]=await Promise.all([page.waitForEvent('download'),page.locator(`a[href="/api/export?format=${format}"]`).first().click()]);
      assert.equal(download.suggestedFilename(),`tracebench-notes.${format}`);
      const content=await readFile(await download.path(),'utf8');
      if(format==='json') assert.ok(JSON.parse(content).some(a=>a.note===marker && a.tag==='repeatable_pattern' && a.targetType==='span'));
      else assert.ok(content.includes(marker));
    }
    await shot('notes',synthetic?[]:[page.getByTestId('annotation-item').locator('blockquote')]);
    await page.getByTestId('annotation-item').filter({hasText:marker}).getByRole('button',{name:'Open span'}).click();
    await page.locator('[data-span-text] mark').first().waitFor();
    assert.deepEqual({external,failed,consoleErrors,pageErrors,httpErrors},{external:0,failed:0,consoleErrors:0,pageErrors:0,httpErrors:0});
    outcomes.push({viewport:`${viewport.width}×${viewport.height}`,external,failed,consoleErrors,pageErrors,httpErrors});
    await context.close();
  }
  console.log(JSON.stringify({ok:true,outcomes,screenshots:shots}));
} finally {await browser.close();}
