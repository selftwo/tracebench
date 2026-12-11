import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { formatHandoff, openStore } from '../lib/store.mjs';
import { renderMarkdown } from '../lib/markdown.mjs';
import { serve } from '../lib/server.mjs';

const brief = (id, markdown) => ({id:`brief-${id.toLowerCase()}`,title:`${id} · Fixture`,collection:'Sprint reading hub',source:'fixture',markdown});
const ingest = (store,...docs) => store.ingest({runs:[],spans:[],docs},renderMarkdown);
const item = (store,id) => store.queue().items.find(row=>row.id===id);
const update = (store,id,action,value) => store.updateQueue({id,action,value});
const note = {targetType:'doc',targetId:'brief-r4',anchor:'old anchor',quote:'fixture quote',tag:'idea',note:'fixture note'};
const at = '2026-12-11T00:00:00.000Z';

function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'tracebench-queue-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return {dir,path:join(dir,'archive.db')};
}

test('additive migration preserves legacy notes and sets the done baseline before reingest', t=>{
  const {path}=fixture(t);
  const legacy=new DatabaseSync(path);
  legacy.exec(`CREATE TABLE docs (id TEXT PRIMARY KEY, title TEXT, collection TEXT, source TEXT, html TEXT);
    CREATE TABLE annotations (id TEXT PRIMARY KEY, targetType TEXT, targetId TEXT, anchor TEXT, quote TEXT, tag TEXT, note TEXT, createdAt TEXT);`);
  const {id,title,collection,source,markdown}=brief('R4','# Existing');
  legacy.prepare('INSERT INTO docs VALUES (?,?,?,?,?)').run(id,title,collection,source,renderMarkdown(markdown));
  legacy.prepare('INSERT INTO annotations VALUES (?,?,?,?,?,?,?,?)').run('legacy',...Object.values(note),at);
  legacy.close();

  let store=openStore(path);
  try {
    assert.equal(item(store,'R4').changed,false);
    assert.equal(item(store,'R5').changed,false);
    update(store,'R4','done');
    assert.deepEqual(store.doc('brief-r4').annotations.map(a=>({...a})),[
      {id:'legacy',...note,createdAt:at,kind:'note',sourceLocation:null}
    ]);
    ingest(store,brief('R4','# Replacement'),brief('R5','# First copy'));
    assert.equal(item(store,'R4').changed,true);
    assert.equal(item(store,'R5').changed,false);
    store.close(); store=openStore(path);
    assert.equal(item(store,'R4').changed,true);
    assert.equal(item(store,'R4').status,'done');
    assert.equal(store.doc('brief-r4').annotations[0].anchor,note.anchor);
    const first=store.handoff({sinceLast:true});
    assert.equal(first.annotations[0].id,'legacy');
    assert.equal(first.watermark,0);
    store.markHandoff(first.watermark);
    assert.deepEqual(store.handoff({sinceLast:true}).annotations,[]);
  } finally {store.close();}
});

test('attention, pin, explicit decision, and rendered source change are independent', ()=>{
  const store=openStore(':memory:');
  try {
    const initial=store.queue();
    assert.deepEqual(initial.items.map(row=>row.id),['R1','R2','R3','R4','R5','R6','R7','P1','P2','P3','P4','D5','D6','D7','D8']);
    assert.deepEqual(initial.signals,{unread:7,changed:0,openDecisions:8});
    assert.equal(item(store,'R6').pinned,false);
    assert.equal(item(store,'R7').status,'unread');
    assert.equal(item(store,'R4').status,'unread');
    update(store,'R6','seen');
    ingest(store,brief('R6','# Arrived'));
    assert.equal(item(store,'R6').changed,false);
    update(store,'R6','seen');
    ingest(store,brief('R6','# Revised'));
    assert.equal(item(store,'R6').changed,true);
    ingest(store,brief('R6','# Revised\n\n'));
    assert.equal(item(store,'R6').changed,true);
    assert.equal(update(store,'R6','unread').changed,true);
    assert.equal(update(store,'R6','pin',false).changed,true);
    assert.equal(update(store,'R6','done').changed,false);
    ingest(store,brief('R6','# Revised\n\n'));
    assert.equal(item(store,'R6').changed,false);

    ingest(store,brief('career','### P1 · Example & tradeoffs'));
    const p1=item(store,'P1');
    assert.equal(p1.title,'P1 · Example & tradeoffs');
    assert.equal(p1.focusHeading,'P1');
    assert.equal(p1.docId,'brief-career');
    assert.equal(p1.decision,null);
    assert.equal(update(store,'P1','decision','keep').status,p1.status);
    assert.equal(update(store,'P1','done').decision,'keep');
    assert.equal(update(store,'P1','pin',true).decision,'keep');
    assert.equal(store.queue().signals.openDecisions,7);
    assert.throws(()=>update(store,'R1','decision','keep'),{code:'USAGE'});
    assert.throws(()=>update(store,'P1','decision','maybe'),{code:'USAGE'});
    assert.throws(()=>update(store,'R1','pin','false'),{code:'USAGE'});
    assert.throws(()=>update(store,'does-not-exist','seen'),{code:'NOT_FOUND'});
  } finally {store.close();}
});

test('handoff snapshots and monotonic checkpoint work across connections', t=>{
  const {path}=fixture(t);
  const store=openStore(path), other=openStore(path);
  try {
    ingest(store,brief('R4','# Source'));
    const a=store.annotate({...note,kind:'directive',sourceLocation:'§ 1 <review>'});
    assert.equal(a.kind,'directive');
    assert.equal(a.sourceLocation,'§ 1 <review>');
    assert.throws(()=>store.annotate({...note,kind:'execute'}),{code:'USAGE'});
    assert.throws(()=>store.annotate({...note,sourceLocation:3}),{code:'USAGE'});
    update(store,'P1','decision','keep');
    const before=store.handoff({sinceLast:true});
    assert.deepEqual(store.handoff({sinceLast:true}),before);
    assert.equal(before.schemaVersion,1);
    assert.equal(before.execution,'none');
    assert.equal(before.since,null);
    assert.equal(before.annotations[0].id,a.id);
    assert.equal(before.decisions[0].docId,'brief-career');
    assert.deepEqual(JSON.parse(formatHandoff(before)),before);
    assert.match(formatHandoff(before,'md'),/directive/i);
    assert.match(formatHandoff(before,'md'),/brief.*career/);
    assert.doesNotMatch(formatHandoff(before,'md'),/<review>/);

    const b=other.annotate({...note,kind:'freeze'});
    update(other,'P1','decision',null);
    update(other,'P2','pin',true);
    assert.throws(()=>store.markHandoff(before.watermark+10),{code:'USAGE'});
    store.markHandoff(before.watermark);
    const after=other.handoff({sinceLast:true});
    assert.equal(after.since,before.watermark);
    assert.deepEqual(after.annotations.map(row=>row.id),[b.id]);
    assert.deepEqual(after.decisions.map(row=>[row.id,row.decision]),[['P1',null]]);
    other.markHandoff(after.watermark);
    store.markHandoff(before.watermark);
    const empty=store.handoff({sinceLast:true});
    assert.equal(empty.since,after.watermark);
    assert.deepEqual(empty.annotations,[]);
    assert.deepEqual(empty.decisions,[]);
    assert.equal(store.handoff().annotations.length,2);
  } finally {other.close();store.close();}
});

test('queue and handoff HTTP contracts preserve loopback protections and legacy export', async t=>{
  const {dir}=fixture(t);
  const store=openStore(':memory:');
  ingest(store,brief('R4','# Source'));
  const server=serve(store,dir).listen(0,'127.0.0.1');
  try {
    await once(server,'listening');
    const origin=`http://127.0.0.1:${server.address().port}`;
    const post=(path,body,headers)=>fetch(origin+path,{method:'POST',headers,body:JSON.stringify(body)});
    const headers={Origin:origin,'Content-Type':'application/json'};
    const read=async path=>(await fetch(origin+path)).json();
    for (const badHeaders of [{...headers,Origin:'https://example.invalid'},{'Content-Type':'application/json'},{...headers,'Content-Type':'text/plain'}]) {
      const response=await post('/api/queue',{id:'R1',action:'done'},badHeaders);
      assert.equal(response.status,403); await response.text();
    }
    assert.equal((await read('/api/queue')).signals.unread,7);
    const queue=await post('/api/queue',{id:'R1',action:'done'},headers);
    assert.equal(queue.status,200);
    assert.equal((await queue.json()).item.status,'done');
    const annotated=await post('/api/annotations',{...note,kind:'question',sourceLocation:'§ 1'},headers);
    assert.equal(annotated.status,201);
    assert.equal((await annotated.json()).annotation.sourceLocation,'§ 1');
    const preview=await read('/api/handoff?sinceLast=1');
    assert.equal(preview.annotations[0].kind,'question');
    assert.deepEqual(await read('/api/handoff?sinceLast=1'),preview);
    assert.equal(store.handoff({sinceLast:true}).since,null);
    assert.ok(Array.isArray(await read('/api/export?format=json')));
  } finally {await new Promise(resolve=>server.close(resolve));store.close();}
});
