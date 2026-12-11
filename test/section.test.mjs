import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { renderMarkdown } from '../lib/markdown.mjs';
import { serve } from '../lib/server.mjs';
import { openStore } from '../lib/store.mjs';

const docId = 'brief-r1';
const base = '## Alpha\n\nFirst body.\n\n### Beta\n\nSecond body.';
function ingestDoc(store, markdown=base, render=renderMarkdown) {
  return store.ingest({runs:[],spans:[],docs:[{id:docId,title:'Synthetic briefing',collection:'Synthetic',source:'fixture',markdown}]},render);
}
const mark = (store, sectionId) => store.markSectionSeen({docId,sectionId});

test('backfill legacy rendered HTML without changing it; reopen preserves explicit receipts', async t => {
  const dir=await mkdtemp(join(tmpdir(),'tracebench-sections-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,'legacy.sqlite');
  const old=new DatabaseSync(path);
  old.exec('CREATE TABLE docs (id TEXT PRIMARY KEY,title TEXT,collection TEXT,source TEXT,html TEXT)');
  const html=renderMarkdown(base);
  old.prepare('INSERT INTO docs VALUES (?,?,?,?,?)').run(docId,'Legacy fixture','Synthetic','fixture',html);
  old.close();

  const first=openStore(path);
  let saved;
  try {
    const {doc,sections}=first.doc(docId);
    assert.equal(doc.html,html);
    assert.equal(doc.seenAt,null);
    assert.equal(doc.seenHash,null);
    assert.deepEqual(sections.map(s=>[s.index,s.heading,s.status,s.seenAt,s.seenHash]),[
      [0,'Alpha','unread',null,null],[1,'Beta','unread',null,null],
    ]);
    first.updateQueue({id:'R1',action:'seen'});
    assert.deepEqual(first.doc(docId).sections,sections);
    mark(first,sections[0].id);
    saved=first.doc(docId);
    assert.equal(saved.doc.seenHash,doc.hash);
    assert.ok(Number.isFinite(Date.parse(saved.doc.seenAt)));
  } finally { first.close(); }

  const reopened=openStore(path);
  try { assert.deepEqual(reopened.doc(docId),saved); }
  finally { reopened.close(); }
});

test('identical ingest preserves receipt timestamps; a section edit does not affect its neighbor', () => {
  const store=openStore(':memory:');
  try {
    ingestDoc(store);
    const [alpha,beta]=store.doc(docId).sections;
    const readAlpha=mark(store,alpha.id), readBeta=mark(store,beta.id);
    store.updateQueue({id:'R1',action:'seen'});
    const seen=store.doc(docId);
    assert.ok(Number.isFinite(Date.parse(readAlpha.seenAt)));
    assert.match(readAlpha.seenHash,/^[a-f0-9]{64}$/);
    ingestDoc(store,`${base}\n\n`);
    assert.deepEqual(store.doc(docId),seen);
    ingestDoc(store,base.replace('First body.','First body revised.'));
    const changed=store.doc(docId);
    assert.deepEqual(changed.sections,[{...readAlpha,status:'changed_since_seen'},readBeta]);
    assert.equal(changed.doc.seenHash,seen.doc.hash);
    assert.equal(changed.doc.seenAt,seen.doc.seenAt);
    assert.notEqual(changed.doc.hash,seen.doc.hash);
    assert.equal(mark(store,alpha.id).status,'seen');
  } finally { store.close(); }
});

test('only direct h2/h3 divide sections; repeated headings have distinct stable keys', () => {
  const store=openStore(':memory:');
  try {
    const markdown='# Preamble\n\nBefore.\n\n## **Same** & valid\n\n> ### Nested heading\n\n```html\n<h2>Code, not a heading</h2>\n```\n\n---\n\n## Same & valid\n\nSecond.\n\n### Tail\n\nFinal.';
    ingestDoc(store,markdown);
    const original=store.doc(docId).sections;
    assert.deepEqual(original.map(s=>s.heading),['Preamble','Same & valid','Same & valid','Tail']);
    assert.equal(new Set(original.map(s=>s.id)).size,4);
    const seen=original.map(s=>mark(store,s.id));
    ingestDoc(store,markdown.replace('## **Same**','## Inserted\n\nNew.\n\n## **Same**'));
    const [opening,inserted,...rest]=store.doc(docId).sections;
    assert.deepEqual(opening,seen[0]);
    assert.equal(inserted.status,'unread');
    assert.deepEqual(rest,seen.slice(1).map(s=>({...s,index:s.index+1})));
  } finally { store.close(); }
});

test('ingest uses the passive rendering callback and keeps heading labels as text metadata', () => {
  const store=openStore(':memory:');
  try {
    const markdown='## <script>untrusted</script>\n\n![Remote](https://example.invalid/image) [External](https://example.invalid/link)';
    let calls=0;
    ingestDoc(store,markdown, input=>{
      calls++;
      assert.equal(input,markdown);
      return renderMarkdown(input);
    });
    const {doc,sections}=store.doc(docId);
    assert.equal(calls,1);
    assert.equal(sections[0].heading,'<script>untrusted</script>');
    assert.equal(doc.html,renderMarkdown(markdown));
    assert.doesNotMatch(doc.html,/<script|<img|href=|src=/i);
    assert.doesNotMatch(sections[0].id,/[<>]/);
  } finally { store.close(); }
});

test('section acknowledgments, annotation kinds and enumerated failure codes over loopback HTTP', async () => {
  const store=openStore(':memory:');
  ingestDoc(store);
  store.ingest({runs:[{id:'extract',kind:'extraction',status:'ok'},{id:'session',kind:'session',status:'recorded'}],spans:[
    {id:'review',runId:'extract',kind:'field-result',status:'review'},
    {id:'errors',runId:'extract',kind:'run-summary',text:'Fields: 2\nRecorded errors: 1 (message withheld)'},
    {id:'session-step',runId:'session',kind:'tool-call',status:'not-an-extraction-status'},
  ],docs:[]},renderMarkdown);
  const server=serve(store,tmpdir()).listen(0,'127.0.0.1');
  try {
    await once(server,'listening');
    const origin=`http://127.0.0.1:${server.address().port}`;
    const headers={Origin:origin,'Content-Type':'application/json'};
    const post=(path,input,opts=headers)=>fetch(origin+path,{method:'POST',headers:opts,body:JSON.stringify(input)});
    const read=async path=>{
      const response=await fetch(origin+path);
      assert.equal(response.status,200);
      return response.json();
    };
    const docPath=`/api/doc?id=${docId}`;
    const initial=await read(docPath);
    const input={docId,sectionId:initial.sections[0].id};
    for (const bad of [{...headers,Origin:'https://example.invalid'},{'Content-Type':'application/json'},{...headers,'Content-Type':'text/plain'}]) {
      const response=await post('/api/sections',input,bad);
      assert.equal(response.status,403);
      await response.json();
    }
    assert.deepEqual(await read(docPath),initial);
    const invalid=await post('/api/sections',{docId,sectionId:3});
    assert.equal(invalid.status,400);
    await invalid.json();
    const absent=await post('/api/sections',{...input,sectionId:'not-a-section'});
    assert.equal(absent.status,404);
    await absent.json();
    const response=await post('/api/sections',input);
    assert.equal(response.status,200);
    const {section}=await response.json();
    assert.equal(section.status,'seen');
    const result=await read(docPath);
    assert.deepEqual(result.sections,[section,initial.sections[1]]);
    assert.deepEqual(result.doc,initial.doc);

    for (const kind of ['bug','keep']) {
      const response=await post('/api/annotations',{targetType:'doc',targetId:docId,kind,note:'Synthetic note'});
      assert.equal(response.status,201);
      assert.equal((await response.json()).annotation.kind,kind);
    }
    assert.equal((await read('/api/handoff')).execution,'none');
    assert.deepEqual((await read('/api/filters')).failureCode,['error','ok','recorded','review']);
    for (const code of ['review','error']) assert.deepEqual((await read(`/api/runs?failureCode=${code}`)).items.map(r=>r.id),['extract']);
    assert.equal((await read('/api/runs?failureCode=review&kind=session')).total,0);
    const unknown=await fetch(`${origin}/api/runs?failureCode=not-an-extraction-status`);
    assert.equal(unknown.status,400);
    await unknown.json();
  } finally { await new Promise(resolve=>server.close(resolve)); store.close(); }
});
