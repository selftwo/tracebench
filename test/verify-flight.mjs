import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { openStore } from '../lib/store.mjs';
import { serve } from '../lib/server.mjs';
import { openStudio } from '../lib/studio.mjs';
import { renderMarkdown } from '../lib/markdown.mjs';
import { demo } from './fixtures/demo.mjs';

process.umask(0o077);
function assertStudioRestart(studio) {
  const snapshot=studio.snapshot();
  if (![1280,1440].every(w=>snapshot.drafts.some(d=>d.title===`Rehearsal writing ${w}` && d.text.includes('I I') && studio.history(d.id).items.length>=4))) throw Error('Human drafts or revisions did not survive reopen');
  if (snapshot.cards.filter(c=>c.kind==='quote' && c.lane==='Developing' && c.sourceRef?.id).length<2) throw Error('Placed source cards did not survive reopen');
}
const requested=process.env.TRACEBENCH_DB ?? 'data/local/tracebench.db';
const sourcePath=resolve(requested);
const temp=await mkdtemp(join(tmpdir(),'tracebench-flight-'));
let test, server, studio;
try {
  const dbPath=join(temp,'flight.db');
  let real=false;
  if (await stat(sourcePath).catch(e=>{if(e.code!=='ENOENT')throw e;return null;})) {
    // Snapshot with a raw read-only handle: opening the live data with the newer store would migrate it.
    const {DatabaseSync,backup}=await import('node:sqlite');
    const source=new DatabaseSync(sourcePath,{readOnly:true});
    try { real=source.prepare('SELECT count(*) AS n FROM runs').get().n===77+6; if(real) await backup(source,dbPath); }
    finally {source.close();}
  }
  if (process.env.TRACEBENCH_REQUIRE_REAL==='1' && !real) throw Error('No complete real archive to verify');
  test=openStore(dbPath);
  if (!real) test.ingest(demo,renderMarkdown);
  console.log(`${real?'Real archive copy':'Synthetic fixture'} selected for offline browser verification.`);
  // The disposable copy does not contain user notes or decisions during tests.
  test.db.exec(`DELETE FROM annotations;
    UPDATE review_queue SET decision=NULL,decisionAt=NULL,decisionSeq=0,status='unread',seenHash=NULL,pinned=0;
    UPDATE doc_sections SET seen_at=NULL,seen_hash=NULL;
    DELETE FROM meta WHERE key='handoff_watermark';`);
  const studioPath=join(temp,'flight.studio.db');
  studio=openStudio(studioPath,{human:true});
  server=serve(test,resolve(process.env.TRACEBENCH_DIST ?? 'dist'),studio).listen(0,'127.0.0.1');
  await once(server,'listening');
  const env={...process.env,TRACEBENCH_URL:`http://127.0.0.1:${server.address().port}`,TRACEBENCH_EXPECTED_RUNS:real?'77':'2',TRACEBENCH_SYNTHETIC:real?'0':'1',TRACEBENCH_DB:dbPath,TRACEBENCH_STUDIO_DB:studioPath};
  for (const script of ['test/flight.mjs','test/reader-flight.mjs','test/studio-flight.mjs']) {
    const child=spawn(process.execPath,[script],{stdio:'inherit',env});
    const [status]=await once(child,'exit');
    if (status!==0) {process.exitCode=status ?? 1;break;}
  }
  if (!process.exitCode) {
    await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
    server=null;
    test.close();
    test=openStore(dbPath);
    const notes=test.notes();
    if (![1280,1440].every(w=>notes.some(n=>n.targetType==='doc' && n.note===`Briefing rehearsal ${w}`) && notes.some(n=>n.targetType==='span' && n.note===`Flight check ${w}`) && notes.some(n=>n.kind==='directive' && n.sourceLocation && n.quote && n.note===`Scan note ${w}`))) throw Error('Required anchored notes did not persist on archive reopen');
    if (test.queue().items.filter(i=>i.kind==='decision' && i.decision==='keep').length!==2) throw Error('Reader choices did not persist on archive reopen');
    studio.close();studio=openStudio(studioPath);
    assertStudioRestart(studio);
    console.log('Archives reopened: highlights, directives, choices, drafts, revision history and board placements retained.');
  }
} finally {
  if (server) await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
  studio?.close();test?.close();
  await rm(temp,{recursive:true,force:true});
}
