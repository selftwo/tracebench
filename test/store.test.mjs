import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once } from 'node:events';
import { request } from 'node:http';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { openStore, exportNotes } from '../lib/store.mjs';
import { renderMarkdown } from '../lib/markdown.mjs';
import { serve } from '../lib/server.mjs';

const rows = {
  runs:[{id:'a',groupKey:'pdf',kind:'extraction',startedAt:'2026-12-11T01:00:00Z',durationMs:400},{id:'b',groupKey:'pdf',kind:'extraction',durationMs:900}],
  spans:[{id:'s1',runId:'a',ordinal:0,kind:'step',label:'Read',text:'clause evidence'}, {id:'s2',runId:'b',ordinal:0,kind:'step',label:'Read',text:'clause evidence'}, {id:'s3',runId:'b',ordinal:1,kind:'step',label:'Check',text:'fee'}],
  docs:[{id:'d',title:'Local briefing',collection:'Sprint',source:'fixture',markdown:'# Read here\n\nContract **amount**.'}]
};

test('FTS5, idempotent import, filter, and first observed divergence', () => {
  const store=openStore(':memory:');
  try {
    store.ingest(rows,renderMarkdown); store.ingest(rows,renderMarkdown);
    assert.equal(store.health().counts.spans,3);
    assert.equal(store.search('claus "').items.length,2);
    assert.equal(store.search('amount').items[0].id,'d');
    assert.equal(store.list({date:'2026-12-11',minMs:'350',limit:'1'}).items[0].id,'a');
    assert.equal(store.list({minMs:'800'}).total,1);
    const diff=store.compare('a','b');
    assert.equal(diff.firstDifference,1);
    assert.equal(diff.rows[1].left,null);
    assert.equal(diff.rows[1].right.id,'s3');
    assert.throws(()=>store.ingest({...rows,spans:[{id:'bad',runId:'missing'}]},renderMarkdown));
    assert.equal(store.health().counts.spans,3);
  } finally {store.close();}
});

test('Markdown renders a local, passive document and exported notes are escaped', () => {
  const html=renderMarkdown('# Reading\n\n**Strong** words.\n\n<script>test</script>\n\n![asset](https://example.invalid/p) [link](https://example.invalid/q)');
  assert.match(html,/<h1>Reading<\/h1>/);
  assert.match(html,/<strong>Strong<\/strong>/);
  assert.doesNotMatch(html,/<script|<img|href=|src=/);
  const a={targetType:'doc',targetId:'d',tag:'idea',note:'<i> [x](https://example.invalid)',quote:'quote',createdAt:'2026-12-11'};
  assert.doesNotMatch(exportNotes([a],'md'),/<i>/);
  assert.deepEqual(JSON.parse(exportNotes([a],'json')),[a]);
});

test('loopback origin and export headers, actual server reopen preserves notes', async t => {
  const dir=await mkdtemp(join(tmpdir(),'tracebench-http-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,'data','tracebench.db');
  let store=openStore(path);
  store.ingest(rows,renderMarkdown);
  await writeFile(join(dir,'index.html'),'<!doctype html><h1>Tracebench</h1>');
  const server=serve(store,dir).listen(0,'127.0.0.1');
  try {
    await once(server,'listening');
    const port=server.address().port, origin=`http://127.0.0.1:${port}`;
    const res=await fetch(origin);
    assert.equal(res.status,200);
    assert.match(res.headers.get('content-security-policy'),/frame-ancestors 'none'/);
    await res.text();
    const badHost=await new Promise((resolve,reject)=>{
      const req=request({hostname:'127.0.0.1',port,path:'/api/health',headers:{Host:'example.invalid'}},r=>{r.resume();resolve(r.statusCode);});
      req.on('error',reject);req.end();
    });
    assert.equal(badHost,421);
    for (const headers of [{'Content-Type':'application/json',Origin:'https://example.invalid'},{'Content-Type':'application/json'},{'Content-Type':'text/plain',Origin:origin}]) {
      const r=await fetch(origin+'/api/annotations',{method:'POST',headers,body:'{}'});
      assert.equal(r.status,403);await r.text();
    }
    assert.equal(store.notes().length,0);
    const a=await fetch(origin+'/api/annotations',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({targetType:'doc',targetId:'d',note:'persist on restart',tag:'idea'})});
    assert.equal(a.status,201); await a.json();
    const output=await fetch(origin+'/api/export?format=md');
    assert.match(output.headers.get('content-disposition'),/^attachment/);
    assert.equal(output.headers.get('x-content-type-options'),'nosniff');
    assert.match(await output.text(),/persist on restart/);
  } finally { await new Promise(resolve=>server.close(resolve)); store.close(); }
  store=openStore(path);
  assert.equal(store.doc('d').annotations[0].note,'persist on restart');
  store.close();
  assert.equal((await stat(path)).mode & 0o077,0);
});

test('CLI JSON envelope and exit codes 0, 1, 2 and 3', async t=>{
  const dir=await mkdtemp(join(tmpdir(),'tracebench-cli-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,'db.sqlite');
  const db=openStore(path);db.ingest(rows,renderMarkdown);db.close();
  const bin=new URL('../bin/tracebench.mjs',import.meta.url);
  const cli=(args,override = path)=>{
    const r=spawnSync(process.execPath,[decodeURIComponent(bin.pathname),'--json',...args],{encoding:'utf8',env:{...process.env,TRACEBENCH_DB:override}});
    return {status:r.status,output:JSON.parse(r.stdout)};
  };
  assert.equal(cli(['health']).output.data.counts.runs,2);
  assert.equal(cli(['search','amount']).output.data.items[0].id,'d');
  const a=cli(['annotate','--type','doc','--id','d','--note','roundtrip']);
  assert.equal(a.status,0);assert.equal(a.output.ok,true);
  const out=join(dir,'notes.json');
  assert.equal(cli(['export','--format','json','--out',out]).status,0);
  assert.equal((await stat(out)).mode & 0o077,0);
  assert.equal(cli(['export','--format','json','--out',out]).status,2);
  assert.equal(cli(['export','--since-last','--out',out]).status,2);
  const initial=cli(['export','--since-last']).output.data;
  assert.equal(initial.execution,'none');
  assert.equal(initial.annotations.length,1);
  assert.equal(cli(['export','--since-last']).output.data.annotations.length,0);
  assert.equal(cli(['annotate','--type','doc','--id','d','--kind','directive','--note','note two','--source-location','fixture-block']).status,0);
  const next=cli(['export','--since-last']).output.data;
  assert.equal(next.annotations.length,1);
  assert.equal(next.annotations[0].sourceLocation,'fixture-block');
  assert.equal(next.annotations[0].kind,'directive');
  assert.equal(cli(['list','--limit','0']).status,2);
  assert.equal(cli(['search','nonexistentzipp']).status,3);
  assert.equal(cli(['health'],dir).status,1);
});
