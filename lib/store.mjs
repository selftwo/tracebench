import { DatabaseSync, backup } from 'node:sqlite';
import { mkdirSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

export class BenchError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const missing = message => { throw new BenchError('NOT_FOUND', message); };
const invalid = message => { throw new BenchError('USAGE', message); };
export const TAGS = ['context_drift','orch_miss','silent_drop','ux_blindspot','repeatable_pattern','question','idea'];

const schema = `
CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, kind TEXT, source TEXT, title TEXT, groupKey TEXT,
  provider TEXT, model TEXT, startedAt TEXT, durationMs REAL, status TEXT);
CREATE INDEX IF NOT EXISTS run_date ON runs(startedAt DESC);
CREATE TABLE IF NOT EXISTS spans (id TEXT PRIMARY KEY, runId TEXT REFERENCES runs(id), ordinal INTEGER,
  kind TEXT, label TEXT, text TEXT, startedAt TEXT, durationMs REAL, status TEXT);
CREATE INDEX IF NOT EXISTS spans_run ON spans(runId,ordinal);
CREATE TABLE IF NOT EXISTS docs (id TEXT PRIMARY KEY, title TEXT, collection TEXT, source TEXT, html TEXT);
CREATE TABLE IF NOT EXISTS doc_sections (docId TEXT NOT NULL REFERENCES docs(id), id TEXT NOT NULL, ordinal INTEGER NOT NULL,
  heading TEXT NOT NULL, hash TEXT NOT NULL, seen_at TEXT, seen_hash TEXT, PRIMARY KEY(docId,id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS annotations (id TEXT PRIMARY KEY, targetType TEXT, targetId TEXT, anchor TEXT,
  quote TEXT, tag TEXT, note TEXT, createdAt TEXT);
CREATE INDEX IF NOT EXISTS annotations_target ON annotations(targetType,targetId,createdAt);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, val TEXT);
CREATE TABLE IF NOT EXISTS review_queue (id TEXT PRIMARY KEY, docId TEXT NOT NULL, focusHeading TEXT,
  kind TEXT NOT NULL, status TEXT NOT NULL, pinned INTEGER NOT NULL, seenHash TEXT, decision TEXT,
  updatedAt TEXT NOT NULL, decisionSeq INTEGER NOT NULL DEFAULT 0, decisionAt TEXT);
CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(type UNINDEXED,id UNINDEXED,parentId UNINDEXED,title,body,tokenize='unicode61');`;
const runKeys = 'id kind source title groupKey provider model startedAt durationMs status'.split(' ');
const spanKeys = 'id runId ordinal kind label text startedAt durationMs status'.split(' ');
const docKeys = 'id title collection source html'.split(' ');
const noteKeys = 'id targetType targetId anchor quote tag note createdAt kind sourceLocation'.split(' ');
const noteFields = (prefix='') => noteKeys.map(k=>`${prefix}${k}`).join(',');
const annotationKinds = ['note','directive','freeze','question','bug','keep'];
const decisions = ['keep','simplify','defer','drop'];
const hashHtml = html => html == null ? null : createHash('sha256').update(html).digest('hex');
const queueJoin = 'FROM review_queue q LEFT JOIN docs d ON d.id=q.docId';
const queueFields = `SELECT q.*,d.html,d.title AS docTitle,d.collection AS docCollection ${queueJoin}`;
const upsert = (table, keys) => `INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')}) ON CONFLICT(id) DO UPDATE SET ${keys.slice(1).map(k => `${k}=excluded.${k}`).join(',')}`;
const values = (keys, row) => keys.map(k => row[k] ?? null);
const headingText = html => html.replace(/<[^>]*>/g,'').replace(/&(amp|lt|gt|quot|#39);/g,(_,entity)=>({amp:'&',lt:'<',gt:'>',quot:'"','#39':"'"})[entity]).trim();
const voidTags = new Set(['area','base','br','col','embed','hr','img','input','link','meta','param','source','track','wbr']);

// Slice the passive Markdown renderer's balanced HTML; tag-like text in code is escaped.
// DOM indexes follow the reader's zero-based top-level node groups, including any opening group.
function renderedSections(html) {
  if (!html) return [];
  const starts = [{offset:0,id:'section-opening',heading:null}];
  const occurrences = new Map();
  let depth=0, heading=null;
  for (const match of html.matchAll(/<(\/?)([a-z][\w-]*)(?:\s+(?:[^'">]|'[^']*'|"[^"]*")*)?\s*\/?>/gi)) {
    const [tag,close,name]=match, level=name.toLowerCase();
    if (close) {
      depth--;
      if (depth===0 && heading?.level===level) {
        const label=headingText(html.slice(heading.inner,match.index));
        if (level==='h1') {
          if (starts.at(-1).id==='section-opening') starts[0].heading ??= label;
        } else {
          const signature=hashHtml(JSON.stringify([level,label.normalize('NFC').replace(/\s+/g,' ')]));
          const occurrence=(occurrences.get(signature) ?? 0)+1;
          occurrences.set(signature,occurrence);
          const section={offset:heading.offset,id:`section-${signature}-${occurrence}`,heading:label};
          if (heading.offset===0) starts[0]=section;
          else starts.push(section);
        }
        heading=null;
      }
    } else if (!voidTags.has(level)) {
      if (depth===0 && /^h[123]$/.test(level)) heading={level,offset:match.index,inner:match.index+tag.length};
      depth++;
    }
  }
  return starts.map(({offset,id,heading},ordinal)=>({id,heading:heading || 'Opening section',ordinal,hash:hashHtml(html.slice(offset,starts[ordinal+1]?.offset))}));
}

const sectionOutput = row => ({index:row.ordinal,id:row.id,heading:row.heading,
  status:row.seen_hash===null?'unread':row.seen_hash===row.hash?'seen':'changed_since_seen',seenAt:row.seen_at,seenHash:row.seen_hash});
// The importer keeps the count but withholds opaque source messages. Only the recorded count is evidence.
const hasRecordedErrors = `(s.kind='run-summary' AND
  char(10)||s.text GLOB '*'||char(10)||'Recorded errors: [1-9]* (message withheld)')`;
const failureValues = `SELECT status AS code FROM runs
  UNION SELECT s.status FROM spans s JOIN runs r ON r.id=s.runId WHERE r.kind='extraction'
  UNION SELECT 'error' FROM spans s JOIN runs r ON r.id=s.runId WHERE r.kind='extraction' AND ${hasRecordedErrors}`;

export function openStore(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), {recursive:true,mode:0o700});
  const db = new DatabaseSync(path);
  if (path !== ':memory:') chmodSync(path,0o600);
  db.exec(`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; ${schema}`);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const byRun = id => all('SELECT * FROM spans WHERE runId=? ORDER BY ordinal,id',id);
  const runById = id => get('SELECT * FROM runs WHERE id=?',id) ?? missing('Run not found');
  const noteJoin = "FROM annotations a LEFT JOIN spans s ON a.targetType='span' AND a.targetId=s.id";
  const notes = (type,id) => type ? all(`SELECT ${noteFields()} FROM annotations WHERE targetType=? AND targetId=? ORDER BY createdAt,id`,type,id) : all(`SELECT ${noteFields('a.')},s.runId AS parentId ${noteJoin} ORDER BY a.createdAt,a.id`);
  const now = () => new Date().toISOString();
  function transaction(fn, mode='IMMEDIATE') {
    db.exec(`BEGIN ${mode}`);
    try {
      const result=fn();
      db.exec('COMMIT');
      return result;
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  const getMeta = key => get('SELECT val FROM meta WHERE key=?',key)?.val;
  const nextSequence = () => get("UPDATE meta SET val=CAST(val AS INTEGER)+1 WHERE key='handoff_sequence' RETURNING CAST(val AS INTEGER) AS seq").seq;
  function baselineDone() {
    const save = db.prepare('UPDATE review_queue SET seenHash=? WHERE id=?');
    for (const {id,html} of all(`SELECT q.id,d.html ${queueJoin} WHERE q.status='done' AND q.seenHash IS NULL AND d.html IS NOT NULL`)) {
      save.run(hashHtml(html),id);
    }
  }
  function saveSections(id, html) {
    const next=renderedSections(html);
    const remaining=new Set(all('SELECT id FROM doc_sections WHERE docId=?',id).map(row=>row.id));
    const save=db.prepare(`INSERT INTO doc_sections (docId,id,ordinal,heading,hash) VALUES (?,?,?,?,?)
      ON CONFLICT(docId,id) DO UPDATE SET ordinal=excluded.ordinal,heading=excluded.heading,hash=excluded.hash`);
    for (const section of next) {
      save.run(id,section.id,section.ordinal,section.heading,section.hash);
      remaining.delete(section.id);
    }
    const remove=db.prepare('DELETE FROM doc_sections WHERE docId=? AND id=?');
    for (const sectionId of remaining) remove.run(id,sectionId);
  }
  try {
    transaction(()=>{
      const docColumns = new Set(all('PRAGMA table_info(docs)').map(col=>col.name));
      if (!docColumns.has('seen_at')) db.exec('ALTER TABLE docs ADD COLUMN seen_at TEXT');
      if (!docColumns.has('seen_hash')) db.exec('ALTER TABLE docs ADD COLUMN seen_hash TEXT');
      if (getMeta('document_sections')===undefined) {
        for (const {id,html} of all('SELECT id,html FROM docs')) saveSections(id,html);
        db.exec("INSERT INTO meta VALUES ('document_sections','1')");
      }
      const columns = new Set(all('PRAGMA table_info(annotations)').map(col=>col.name));
      if (!columns.has('kind')) db.exec("ALTER TABLE annotations ADD COLUMN kind TEXT NOT NULL DEFAULT 'note'");
      if (!columns.has('sourceLocation')) db.exec('ALTER TABLE annotations ADD COLUMN sourceLocation TEXT');
      if (!columns.has('handoffSeq')) db.exec('ALTER TABLE annotations ADD COLUMN handoffSeq INTEGER NOT NULL DEFAULT 0');
      db.exec("INSERT OR IGNORE INTO meta VALUES ('handoff_sequence','0')");
      const seed = db.prepare('INSERT OR IGNORE INTO review_queue (id,docId,focusHeading,kind,status,pinned,updatedAt) VALUES (?,?,?,?,?,?,?)');
      const at = now();
      for (const id of ['R1','R2','R3','R4','R5','R6','R7']) {
        seed.run(id,`brief-${id.toLowerCase()}`,null,'reading','unread',0,at);
      }
      for (const id of ['P1','P2','P3','P4','D5','D6','D7','D8']) seed.run(id,'brief-career',id,'decision','unread',0,at);
      baselineDone();
    });
  } catch (e) { db.close(); throw e; }

  function ingest({runs,spans,docs,receipt}, render) {
    transaction(()=>{
      const r = db.prepare(upsert('runs', runKeys));
      const s = db.prepare(upsert('spans', spanKeys));
      const d = db.prepare(upsert('docs', docKeys));
      const f = db.prepare('INSERT INTO search (type,id,parentId,title,body) VALUES (?,?,?,?,?)');
      const remove = db.prepare('DELETE FROM search WHERE type=? AND id=?');
      const byDay = new Map(runs.map(row => [row.id,row]));
      for (const row of runs) r.run(...values(runKeys,row));
      for (const row of spans) {
        s.run(...values(spanKeys,row));
        remove.run('span',row.id);
        f.run('span',row.id,row.runId,`${byDay.get(row.runId)?.title ?? ''} · ${row.label ?? ''}`,row.text ?? '');
      }
      for (const row of docs) {
        const html=render(row.markdown ?? '');
        d.run(...values(docKeys,{...row,html}));
        saveSections(row.id,html);
        remove.run('doc',row.id);
        f.run('doc',row.id,row.id,row.title,row.markdown ?? '');
      }
      baselineDone();
      db.prepare(`INSERT INTO meta VALUES ('receipt',?) ON CONFLICT(key) DO UPDATE SET val=excluded.val`).run(JSON.stringify(receipt ?? {}));
    });
    return health();
  }
  function health() {
    const counts = Object.fromEntries(['runs','spans','docs','annotations'].map(t => [t,get(`SELECT COUNT(*) AS n FROM ${t}`).n]));
    const receipt = get("SELECT val FROM meta WHERE key='receipt'");
    return {ok:true,counts,sources:all('SELECT source, COUNT(*) AS n FROM runs GROUP BY source ORDER BY source'),receipt:receipt ? JSON.parse(receipt.val) : null};
  }
  function list(q={}) {
    const where = [], params = [];
    for (const col of ['kind','provider','model','status','groupKey']) if (q[col]) { where.push(`${col}=?`); params.push(q[col]); }
    if (q.date) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(q.date)) invalid('Date must be YYYY-MM-DD');
      where.push('substr(startedAt,1,10)=?'); params.push(q.date);
    }
    for (const [key,op] of [['minMs','>='],['maxMs','<=']]) if (q[key] != null && q[key] !== '') {
      const n = Number(q[key]); if (!Number.isFinite(n) || n < 0) invalid('Duration must be a non-negative number');
      where.push(`durationMs${op}?`); params.push(n);
    }
    const limit = Number(q.limit ?? 60), offset = Number(q.offset ?? 0);
    if (!Number.isInteger(limit) || limit<1 || limit>250 || !Number.isSafeInteger(offset) || offset<0) invalid('limit must be 1–250; offset must be a non-negative integer');
    if (q.hasRetry === 'yes') where.push("EXISTS (SELECT 1 FROM spans s WHERE s.runId=runs.id AND (s.kind='retry' OR s.status='retry'))");
    if (q.hasRetry && q.hasRetry !== 'yes') invalid('Recorded retry filter must be yes or blank');
    if (q.failureCode) {
      if (typeof q.failureCode!=='string' || !get(`SELECT code FROM (${failureValues}) WHERE code=?`,q.failureCode)) invalid('Choose a recorded failure or status code');
      where.push(`(runs.status=? OR (runs.kind='extraction' AND EXISTS (
        SELECT 1 FROM spans s WHERE s.runId=runs.id AND (s.status=? OR (?='error' AND ${hasRecordedErrors})))))`);
      params.push(q.failureCode,q.failureCode,q.failureCode);
    }
    const clause = where.length ? ` WHERE ${where.join(' AND ')}` : '';
    return { items:all(`SELECT * FROM runs${clause} ORDER BY startedAt DESC,id LIMIT ? OFFSET ?`,...params,limit,offset),total:get(`SELECT COUNT(*) AS n FROM runs${clause}`,...params).n };
  }
  function search(query) {
    const terms = String(query ?? '').normalize('NFKC').slice(0,500).match(/[\p{L}\p{N}\p{M}]+/gu)?.slice(0,12) ?? [];
    if (!terms.length) return {items:[]};
    const expr = terms.map(t => `"${t}"*`).join(' AND ');
    return {items:all(`SELECT type,id,parentId,title,snippet(search,4,'','',' … ',24) AS snippet FROM search WHERE search MATCH ? ORDER BY rank LIMIT 80`,expr)};
  }
  function annotate(input) {
    const {targetType,targetId} = input ?? {};
    const table = targetType === 'span' ? 'spans' : targetType === 'doc' ? 'docs' : invalid('Target type must be doc or span');
    if (typeof targetId !== 'string' || !targetId || targetId.length > 500) invalid('A valid target ID is required');
    if (!get(`SELECT id FROM ${table} WHERE id=?`,targetId)) missing('Annotation target not found');
    const bounded = (field,max) => {
      const s = input[field] ?? ''; if (typeof s !== 'string' || s.length>max) invalid(`${field} must be text up to ${max} characters`);
      return s.trim();
    };
    const kind = input.kind === undefined ? 'note' : input.kind;
    if (!annotationKinds.includes(kind)) invalid(`Kind must be one of: ${annotationKinds.join(', ')}`);
    if (input.sourceLocation !== undefined && typeof input.sourceLocation !== 'string') invalid('sourceLocation must be text');
    const a = {id:randomUUID(),targetType,targetId,anchor:bounded('anchor',1200),quote:bounded('quote',8000),tag:bounded('tag',80),note:bounded('note',16000),createdAt:now(),kind,sourceLocation:bounded('sourceLocation',1200) || null};
    if (!a.quote && !a.note && !a.tag && !(a.kind!=='note' && a.sourceLocation)) invalid('Add a note, quote or tag');
    transaction(()=>db.prepare(`INSERT INTO annotations (${noteFields()},handoffSeq) VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(...values(noteKeys,a),nextSequence()));
    return a;
  }
  function queue() {
    const items=all(`${queueFields} ORDER BY CASE substr(q.id,1,1) WHEN 'R' THEN 0 WHEN 'P' THEN 1 ELSE 2 END,q.id`).map(queueItem);
    return {items,signals:{
      unread:items.filter(row=>row.kind==='reading' && row.status==='unread').length,
      changed:items.filter(row=>row.changed).length,
      openDecisions:items.filter(row=>row.kind==='decision' && row.decision===null).length,
    }};
  }
  function updateQueue(input) {
    const {id,action,value} = input ?? {};
    if (typeof id!=='string' || !id || id.length>80) invalid('A valid queue ID is required');
    if (!['unread','seen','done','pin','decision'].includes(action)) invalid('Invalid queue action');
    if (action==='pin' && typeof value!=='boolean') invalid('Pin requires a boolean value');
    if (action==='decision' && value!==null && !decisions.includes(value)) invalid('Decision requires keep, simplify, defer, drop or null');
    return transaction(()=>{
      const query=`${queueFields} WHERE q.id=?`;
      const row=get(query,id) ?? missing('Queue item not found');
      const at=now();
      if (action==='decision') {
        if (row.kind!=='decision') invalid('Only decision cards accept a choice');
        if (row.decision!==value) db.prepare('UPDATE review_queue SET decision=?,decisionSeq=?,decisionAt=?,updatedAt=? WHERE id=?').run(value,nextSequence(),at,at,id);
      } else if (action==='pin') {
        db.prepare('UPDATE review_queue SET pinned=?,updatedAt=? WHERE id=?').run(Number(value),at,id);
      } else {
        const seenHash = action==='unread' ? row.seenHash : hashHtml(row.html) ?? row.seenHash;
        db.prepare('UPDATE review_queue SET status=?,seenHash=?,updatedAt=? WHERE id=?').run(action,seenHash,at,id);
        if (row.html!==null && (action==='seen' || (action==='done' && row.kind==='reading'))) {
          db.prepare('UPDATE docs SET seen_at=?,seen_hash=? WHERE id=?').run(at,seenHash,row.docId);
        }
      }
      return queueItem(get(query,id));
    });
  }
  function doc(id) {
    return transaction(()=>{
      const row=get('SELECT id,title,collection,source,html,seen_at AS seenAt,seen_hash AS seenHash FROM docs WHERE id=?',id) ?? missing('Briefing not found');
      const sections=all('SELECT * FROM doc_sections WHERE docId=? ORDER BY ordinal',id).map(sectionOutput);
      return {doc:{...row,hash:hashHtml(row.html)},sections,annotations:notes('doc',id)};
    },'DEFERRED');
  }
  function markSectionSeen(input) {
    const {docId,sectionId}=input ?? {};
    if (typeof docId!=='string' || !docId || docId.length>500) invalid('A valid document ID is required');
    if (typeof sectionId!=='string' || !sectionId || sectionId.length>100) invalid('A valid section ID is required');
    const row=get(`UPDATE doc_sections SET seen_at=?,seen_hash=hash WHERE docId=? AND id=? RETURNING *`,now(),docId,sectionId);
    return sectionOutput(row ?? missing('Section not found'));
  }
  function handoff({sinceLast=false}={}) {
    return transaction(()=>{
      const prior=getMeta('handoff_watermark');
      const since=sinceLast && prior!=null ? Number(prior) : null;
      const watermark=Number(getMeta('handoff_sequence'));
      // A contiguous write sequence avoids same-clock and concurrent-export gaps.
      const annotations=all(`SELECT ${noteFields('a.')},s.runId AS parentId ${noteJoin} WHERE a.handoffSeq>? AND a.handoffSeq<=? ORDER BY a.handoffSeq,a.createdAt,a.id`,since ?? -1,watermark).map(row=>({...row}));
      const choices=all(`${queueFields} WHERE q.decisionSeq>? AND q.decisionSeq<=? ORDER BY q.decisionSeq,q.id`,since ?? 0,watermark);
      return {schemaVersion:1,execution:'none',since,watermark,annotations,decisions:choices.map(row=>({
        id:row.id,title:queueTitle(row),collection:queueCollection(row),docId:row.docId,focusHeading:row.focusHeading,
        decision:row.decision,updatedAt:row.decisionAt,
      }))};
    },'DEFERRED');
  }
  function markHandoff(watermark) {
    if (!Number.isSafeInteger(watermark) || watermark<0) invalid('Invalid handoff watermark');
    transaction(()=>{
      if (watermark>Number(getMeta('handoff_sequence'))) invalid('Handoff watermark is ahead of local records');
      db.prepare(`INSERT INTO meta VALUES ('handoff_watermark',?) ON CONFLICT(key) DO UPDATE SET val=excluded.val WHERE CAST(meta.val AS INTEGER) < CAST(excluded.val AS INTEGER)`).run(String(watermark));
    });
  }
  return {
    db, ingest, health, list, search, annotate, notes, queue, updateQueue, doc, markSectionSeen, handoff, markHandoff, save:dest => backup(db,dest),
    filters:() => ({...Object.fromEntries(['model','provider','status','kind'].map(k=>[k,all(`SELECT DISTINCT ${k} AS n FROM runs WHERE ${k} IS NOT NULL AND ${k}<>'' ORDER BY n`).map(r=>r.n)])),
      failureCode:all(`SELECT code FROM (${failureValues}) WHERE code IS NOT NULL AND code<>'' ORDER BY code`).map(r=>r.code)}),
    docs:() => ({items:all("SELECT id,title,collection,source FROM docs ORDER BY CASE collection WHEN 'Sprint reading hub' THEN 0 ELSE 1 END,collection,id")}),
    run:id => ({run:runById(id),spans:byRun(id),annotations:all(`SELECT ${noteFields('a.')} FROM annotations a JOIN spans s ON s.id=a.targetId WHERE a.targetType='span' AND s.runId=? ORDER BY a.createdAt,a.id`,id)}),
    compare:(a,b) => {
      const left=runById(a), right=runById(b);
      if (a===b) invalid('Choose two different runs');
      if ((left.kind==='extraction' || right.kind==='extraction') && (left.kind!==right.kind || !left.groupKey || left.groupKey!==right.groupKey)) invalid('Choose two extraction runs for the same PDF');
      return {left,right,...align(byRun(a),byRun(b))};
    },
    close:() => db.close()
  };
}

const queueCollection = row => row.docCollection ?? (row.kind==='reading' ? 'Reading' : 'Decisions');
function queueTitle(row) {
  if (row.kind==='reading') return row.docTitle ?? `${row.id} · Reading`;
  for (const [,html] of (row.html ?? '').matchAll(/<h[1-6]>(.*?)<\/h[1-6]>/gs)) {
    const title=headingText(html);
    if (title.startsWith(`${row.focusHeading} · `)) return title;
  }
  return `${row.id} · Decision`;
}
function queueItem(row) {
  return {id:row.id,title:queueTitle(row),collection:queueCollection(row),docId:row.docId,focusHeading:row.focusHeading,
    kind:row.kind,status:row.status,pinned:Boolean(row.pinned),changed:row.seenHash!==null && row.html!==null && row.seenHash!==hashHtml(row.html),
    decision:row.decision,updatedAt:row.updatedAt};
}

function align(a,b) {
  const rows = [];
  const key = s => `${s.kind}\0${s.label}`;
  const push = (left,right) => rows.push({left:left ?? null,right:right ?? null,different:!left || !right || key(left)!==key(right) || left.text!==right.text || left.status!==right.status});
  // Anchor insertions/deletions by event type and label. Bound look-ahead for long sessions.
  let i=0,j=0;
  while (i<a.length || j<b.length) {
    if (!a[i]) { push(null,b[j++]); continue; }
    if (!b[j]) { push(a[i++],null); continue; }
    if (key(a[i])!==key(b[j])) {
      const ai=a.slice(i+1,i+9).findIndex(s=>key(s)===key(b[j]));
      const bj=b.slice(j+1,j+9).findIndex(s=>key(s)===key(a[i]));
      if (ai>=0 && (bj<0 || ai<bj)) { push(a[i++],null); continue; }
      if (bj>=0 && (ai<0 || bj<ai)) { push(null,b[j++]); continue; }
    }
    push(a[i++],b[j++]);
  }
  const first = rows.findIndex(row => row.different);
  return {rows,firstDifference:first<0 ? null : first};
}

// Encode markup and Markdown link delimiters in user content.
const md = s => String(s).replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'})[c]).replace(/[\\`*_{}\[\]()#+.!|~\-]/g,'\\$&');
const line = s => md(String(s).replace(/\s+/g,' ').trim());
const quote = s => md(s).split(/\r?\n/).map(l=>`> ${l}`).join('\n');

export function exportNotes(items, format) {
  if (format==='json') return `${JSON.stringify(items,null,2)}\n`;
  if (format!=='md') invalid('Format must be md or json');
  return `# Tracebench notes\n\n${items.map(a=>`## ${md(a.tag.replace(/\s+/g,' ') || 'Note')} · ${a.createdAt}\n\nTarget: ${a.targetType} · ${md(a.targetId)}${a.anchor ? ` · ${md(a.anchor)}` : ''}\n\n${a.quote ? `${quote(a.quote)}\n\n` : ''}${a.note ? `${quote(a.note)}\n\n` : ''}`).join('')}`;
}

export function formatHandoff(data, format='json') {
  if (format==='json') return `${JSON.stringify(data,null,2)}\n`;
  if (format!=='md') invalid('Format must be md or json');
  const annotations=data.annotations.map(a=>`### ${line(a.kind)} · ${line(a.id)}\n\nTarget: ${line(a.targetType)} · ${line(a.targetId)}\n\n${a.parentId ? `Parent: ${line(a.parentId)}\n\n` : ''}${a.sourceLocation ? `Source location: ${line(a.sourceLocation)}\n\n` : ''}${a.anchor ? `Anchor: ${line(a.anchor)}\n\n` : ''}${a.tag ? `Tag: ${line(a.tag)}\n\n` : ''}Recorded: ${line(a.createdAt)}\n\n${a.quote ? `Excerpt:\n\n${quote(a.quote)}\n\n` : ''}${a.note ? `Note:\n\n${quote(a.note)}\n\n` : ''}`).join('');
  const choices=data.decisions.map(d=>`- ${line(d.title)}: **${d.decision===null?'Cleared':line(d.decision)}** · ${line(d.docId)}${d.focusHeading ? ` · ${line(d.focusHeading)}` : ''} · ${line(d.updatedAt)}\n`).join('');
  return `# Tracebench handoff\n\nSchema version: ${data.schemaVersion}\n\nExecution: ${data.execution}\n\nSince: ${data.since ?? 'all'} · Watermark: ${data.watermark}\n\n## Annotations\n\n${annotations || 'None.\n\n'}## Decisions\n\n${choices || 'None.\n'}`;
}
