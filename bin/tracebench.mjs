#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { copyFile, cp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { once } from 'node:events';
import { DatabaseSync, backup } from 'node:sqlite';
import { BenchError, exportNotes, formatHandoff, openStore } from '../lib/store.mjs';
import { serve } from '../lib/server.mjs';

process.umask(0o077);
const root = fileURLToPath(new URL('..',import.meta.url));
const privateDb=join(root,'data','local','tracebench.db');
const demoDb=join(root,'data','demo','tracebench.db');
const studioPathFor=db=>process.env.TRACEBENCH_STUDIO_DB ? resolve(process.env.TRACEBENCH_STUDIO_DB) : `${db.replace(/\.db$/,'')}.studio.db`;
let dist=join(root,'dist');
async function present(path) {
  return stat(path).then(s=>s.isFile(),error=>{if(error.code==='ENOENT')return false;throw error;});
}
async function loadDemo(store) {
  if (store.health().counts.docs) return;
  const [{demo},cache]=await Promise.all([import('../examples/demo.mjs'),readFile(join(root,'examples','demo-html.json'),'utf8')]);
  const html=new Map(JSON.parse(cache));
  store.ingest(demo,markdown=>html.get(markdown) ?? '');
}
const usage = `Tracebench — offline review workbench

Usage: ./bench [--json] <command>
  start [--port N] [--demo]
  health
  ingest [--date YYYY-MM-DD] [--no-sessions | --codex YYYY/MM/DD/FILE.jsonl]
  list [--kind extraction|session] [--limit N] [--offset N]
  search <terms>
  annotate --type doc|span --id ID [--tag TAG] [--note TEXT] [--quote TEXT] [--anchor ANCHOR] [--kind KIND] [--source-location BLOCK]
  export --format md|json [--out FILE]
  export --handoff|--since-last [--format md|json] [--out FILE]
  pack --out NEW_DIRECTORY
  suggest --draft ID --revision N --start N --end N --quote TEXT --replacement TEXT [--text WHY] [--elf ELF] [--color red|blue|amber] [--quote-ref REF]
  comment --kind margin_comment|research_reply|question_card|margin_card [--draft ID] [--request ID] --text TEXT [--elf ELF] [--color red|blue|amber] [--quote TEXT] [--quote-ref REF]
  research-queue [--all]
  board [--draft ID]

Exit codes: 0 success, 1 system failure, 2 usage, 3 unavailable/no match.`;
const bad = m => { throw new BenchError('USAGE',m); };
const absent = m => { throw new BenchError('NOT_FOUND',m); };
const commands = {start:['port','demo'],health:[],ingest:['date','no-sessions','codex'],list:['kind','limit','offset','provider','model','status','date','min-ms','max-ms'],search:[],annotate:['type','id','anchor','quote','tag','note','kind','source-location'],export:['format','out','handoff','since-last'],pack:['out'],suggest:['draft','revision','start','end','quote','replacement','text','elf','color','quote-ref'],comment:['kind','draft','request','text','elf','color','quote','quote-ref'],'research-queue':['all'],board:['draft']};
const studioCommands=new Set(['suggest','comment','research-queue','board']);
const argv=process.argv.slice(2);
const jsonMode=argv.slice(0,argv.indexOf('--')<0 ? undefined : argv.indexOf('--')).includes('--json');
let store;

function print(data) {
  if (jsonMode) console.log(JSON.stringify({ok:true,data}));
  else if (typeof data==='string') process.stdout.write(data.endsWith('\n') ? data : data+'\n');
  else console.log(JSON.stringify(data,null,2));
}

async function pack(destination,studioPath) {
  const out=resolve(destination);
  await readFile(join(dist,'index.html'));
  try { await mkdir(out,{mode:0o700}); }
  catch(e) { if(e.code==='EEXIST') bad('Pack requires a new destination directory'); throw e; }
  try {
    for (const name of ['bin','lib','data','data/local']) await mkdir(join(out,name),{mode:0o700});
    for (const name of ['bench','bin/tracebench.mjs','bin/tracebench-mcp.mjs','lib/store.mjs','lib/server.mjs','lib/studio.mjs','skill.md']) await copyFile(join(root,name),join(out,name));
    await cp(join(root,'docs'),join(out,'docs'),{recursive:true});
    await cp(dist,join(out,'dist'),{recursive:true});
    await store.save(join(out,'data','local','tracebench.db'));
    if (await present(studioPath)) {
      const source=new DatabaseSync(studioPath,{readOnly:true});
      try {await backup(source,join(out,'data','local','tracebench.studio.db'));} finally {source.close();}
    }
  } catch(e) { await rm(out,{recursive:true,force:true}); throw e; }
  return {path:out,privateData:true,launch:'./bench start'};
}

async function main() {
  const flags=[...new Set(Object.values(commands).flat())];
  let parsed;
  try { parsed=parseArgs({args:argv,allowPositionals:true,options:Object.fromEntries([...flags,'json','help'].map(k=>[k,{type:['json','help','no-sessions','handoff','since-last','demo','all'].includes(k)?'boolean':'string',...(k==='help'?{short:'h'}:{})}]))}); }
  catch(e) { bad(e.message); }
  const {values:v,positionals:[cmd,...args]}=parsed;
  if (v.help || (!cmd && !argv.length)) return print(usage);
  if (!Object.hasOwn(commands,cmd)) bad('Unknown command; run ./bench --help');
  if (Object.keys(v).some(k=>!['json',...commands[cmd]].includes(k))) bad(`Unexpected option for ${cmd}`);
  if (cmd!=='search' && args.length) bad(`Unexpected argument for ${cmd}`);
  if (cmd==='search' && !args.join(' ').trim()) bad('A search term is required');
  if (cmd==='list' && v.kind && !['session','extraction'].includes(v.kind)) bad('Kind must be session or extraction');
  if (cmd==='ingest' && v.date && (!/^\d{4}-\d{2}-\d{2}$/.test(v.date) || Number.isNaN(Date.parse(v.date)) || new Date(v.date).toISOString().slice(0,10)!==v.date)) bad('Date must be a valid YYYY-MM-DD');
  if ((cmd==='pack' || Object.hasOwn(v,'out')) && !v.out?.trim()) bad('A non-empty --out path is required');
  const handoff=cmd==='export' && (v.handoff || v['since-last']);
  const format=v.format ?? (handoff ? 'json':null);
  if (cmd==='export' && !['md','json'].includes(format)) bad('Export requires --format md or json');
  if (cmd==='start' || cmd==='pack') {
    if (!(await present(join(dist,'index.html')))) dist=join(root,'examples','bundle');
    if (!(await present(join(dist,'index.html')))) absent('UI missing; run npm run build before going offline');
  }
  if (v.demo && process.env.TRACEBENCH_DB) bad('--demo cannot be combined with TRACEBENCH_DB');
  const useDemo=!process.env.TRACEBENCH_DB && (v.demo || (cmd!=='ingest' && !(await present(privateDb))));
  const dbPath=process.env.TRACEBENCH_DB ? resolve(process.env.TRACEBENCH_DB) : useDemo ? demoDb : privateDb;
  const studioPath=studioPathFor(dbPath);
  if (studioCommands.has(cmd)) return runStudioCommand(cmd,v,studioPath);
  store=openStore(dbPath);
  try { if (useDemo) await loadDemo(store); }
  catch(error) {store.close();throw error;}
  if (cmd==='start') {
    const port=Number(v.port ?? process.env.TRACEBENCH_PORT ?? '8799');
    if (!Number.isInteger(port) || port<1 || port>65535) {store.close();bad('Port must be 1–65535');}
    let studio;
    try { const {openStudio}=await import('../lib/studio.mjs'); studio=openStudio(studioPath,{human:true}); }
    catch(error) {store.close();throw error;}
    const server=serve(store,dist,studio).listen(port,'127.0.0.1');
    try {await once(server,'listening');} catch(error) {studio.close();store.close();throw error;}
    print(jsonMode ? {url:`http://127.0.0.1:${port}`,demo:useDemo} : `Tracebench${useDemo?' (synthetic demo)':''} → http://127.0.0.1:${port}`);
    let closing=false;
    for (const sig of ['SIGINT','SIGTERM']) process.once(sig,()=>{
      if (closing) return;
      closing=true;
      server.close(()=>{studio.close();store.close();});
      server.closeAllConnections();
    });
    return;
  }
  try {
    if (cmd==='health') return print(store.health());
    if (cmd==='ingest') {
      const [{collect,isCodexPath},{renderMarkdown}]=await Promise.all([import('../lib/import.mjs'),import('../lib/markdown.mjs')]);
      if (v.codex !== undefined && (v['no-sessions'] || !isCodexPath(v.codex))) bad('--codex requires a native session path relative to ~/.codex/sessions, and cannot be combined with --no-sessions');
      const rows=await collect({date:v.date,sessions:!v['no-sessions'],codexFile:v.codex});
      if (v.codex && !rows.runs.some(r=>r.source==='codex/selected-sprint-sessions')) absent('No eligible Codex session on the selected date');
      if (!rows.runs.length && !rows.docs.length) absent('No eligible local sources');
      const data=store.ingest(rows,renderMarkdown);
      return print(data);
    }
    if (cmd==='list' || cmd==='search') {
      const result=cmd==='list'?store.list({...v,minMs:v['min-ms'],maxMs:v['max-ms']}):store.search(args.join(' '));
      if (!result.items.length) absent('No matches');
      return print(result);
    }
    if (cmd==='annotate') return print(store.annotate({targetType:v.type,targetId:v.id,anchor:v.anchor,quote:v.quote,tag:v.tag,note:v.note,kind:v.kind,sourceLocation:v['source-location']}));
    if (cmd==='export') {
      const snapshot=handoff ? store.handoff({sinceLast:Boolean(v['since-last'])}) : null;
      const text=snapshot ? formatHandoff(snapshot,format) : exportNotes(store.notes(),format);
      if (v.out) {
        try { await writeFile(resolve(v.out),text,{mode:0o600,flag:'wx'}); }
        catch(e) { if (e.code==='EEXIST') bad('Export requires a new file'); throw e; }
        if (snapshot) store.markHandoff(snapshot.watermark);
        return print({path:resolve(v.out),format});
      }
      if (!snapshot) return print(jsonMode && format==='json'?JSON.parse(text):text);
      const output=jsonMode ? JSON.stringify({ok:true,data:format==='json'?snapshot:text})+'\n' : text;
      await new Promise((done,fail)=>process.stdout.write(output,error=>error?fail(error):done()));
      store.markHandoff(snapshot.watermark);
      return;
    }
    if (cmd==='pack') return print(await pack(v.out,studioPath));
  } finally { store.close(); }
}

async function runStudioCommand(cmd,v,path) {
  const number=name=>{
    if (!/^\d+$/.test(v[name] ?? '') || !Number.isSafeInteger(Number(v[name]))) bad(`--${name} requires a non-negative integer`);
    return Number(v[name]);
  };
  let record;
  if (cmd==='suggest') {
    if (!v.draft || v.quote==null || v.replacement==null) bad('Suggest requires --draft, --revision, --start, --end, --quote and --replacement');
    record={kind:'suggestion',draftId:v.draft,baseRevision:number('revision'),start:number('start'),end:number('end'),quote:v.quote,replacement:v.replacement,text:v.text ?? 'Proposed edit',elf:v.elf,color:v.color,quoteRef:v['quote-ref']};
  }
  if (cmd==='comment') {
    const kind=v.kind ?? 'margin_comment';
    if (!['margin_comment','research_reply','question_card','margin_card'].includes(kind) || !v.text?.trim()) bad('Comment requires a margin kind and --text');
    if (kind==='research_reply' && !v.request) bad('A research reply requires --request');
    record={kind,draftId:v.draft,requestId:v.request,text:v.text,elf:v.elf,color:v.color,quote:v.quote,quoteRef:v['quote-ref']};
  }
  const {openStudio}=await import('../lib/studio.mjs');
  const studio=openStudio(path,{human:false});
  try {
    if (record) return print(studio.margin(record));
    const snapshot=studio.snapshot();
    if (cmd==='research-queue') return print({items:snapshot.requests.filter(r=>v.all || r.status==='pending')});
    if (v.draft) {
      const draft=snapshot.drafts.find(d=>d.id===v.draft);
      if (!draft) absent('Draft not found');
      return print({draft,items:snapshot.items.filter(item=>item.draftId===draft.id)});
    }
    return print({cards:snapshot.cards,drafts:snapshot.drafts.map(({text,...metadata})=>metadata),items:snapshot.items});
  } finally {studio.close();}
}

try { await main(); }
catch(e) {
  const code=e instanceof BenchError ? e.code : 'SYSTEM';
  const known={EADDRINUSE:'Port in use',EACCES:'Permission denied',ERR_MODULE_NOT_FOUND:'Required local build dependency is missing'};
  const message=code==='SYSTEM' ? known[e.code] ?? `Local command failed (${e.code ?? e.name})` : e.message;
  const result={ok:false,error:{code,message}};
  if (jsonMode) console.log(JSON.stringify(result)); else console.error(message);
  process.exitCode=code==='USAGE'?2:code==='NOT_FOUND'?3:1;
}
