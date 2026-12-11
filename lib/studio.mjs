import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { BenchError } from './store.mjs';

const fields = {
  drafts: 'id title kind text revision sourceRef updatedAt',
  cards: 'id kind title body sourceRef lane rank tags status draftId updatedAt',
  items: 'id kind draftId requestId text replacement baseRevision start end quote status updatedAt',
  requests: 'id draftId prompt quote sourceRef status updatedAt',
  revisions: 'draftId revision title kind text createdAt reason',
  reviews: 'itemId decision fromRevision toRevision createdAt',
};
const columns = Object.fromEntries(Object.entries(fields).map(([table, keys]) => [table, keys.split(' ')]));
const schema = `
CREATE TABLE IF NOT EXISTS drafts (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL,
  revision INTEGER NOT NULL, sourceRef TEXT, updatedAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS revisions (
  draftId TEXT NOT NULL REFERENCES drafts(id), revision INTEGER NOT NULL,
  title TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL,
  createdAt TEXT NOT NULL, reason TEXT NOT NULL, PRIMARY KEY (draftId, revision)
);
CREATE TABLE IF NOT EXISTS cards (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
  sourceRef TEXT, lane TEXT NOT NULL, rank REAL NOT NULL, tags TEXT NOT NULL,
  status TEXT NOT NULL, draftId TEXT REFERENCES drafts(id), updatedAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS cards_order ON cards(lane, rank, id);
CREATE TABLE IF NOT EXISTS requests (
  id TEXT PRIMARY KEY, draftId TEXT REFERENCES drafts(id), prompt TEXT NOT NULL,
  quote TEXT, sourceRef TEXT, status TEXT NOT NULL, updatedAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, draftId TEXT REFERENCES drafts(id),
  requestId TEXT REFERENCES requests(id), text TEXT NOT NULL, replacement TEXT,
  baseRevision INTEGER, start INTEGER, end INTEGER, quote TEXT, status TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS reviews (
  itemId TEXT PRIMARY KEY REFERENCES items(id), decision TEXT NOT NULL, fromRevision INTEGER,
  toRevision INTEGER, createdAt TEXT NOT NULL
);
${Object.entries({drafts:['INSERT','UPDATE'], cards:['INSERT','UPDATE'], revisions:['INSERT'], reviews:['INSERT']})
  .flatMap(([table, ops]) => ops.map(op => `
CREATE TRIGGER IF NOT EXISTS ${table}_human_${op} BEFORE ${op} ON ${table}
WHEN studio_human_writer() IS NOT 1
BEGIN SELECT RAISE(ABORT, 'Writing interface required'); END;`)).join('')}
${Object.entries({drafts:['DELETE'], cards:['DELETE'], revisions:['UPDATE','DELETE'], reviews:['UPDATE','DELETE']})
  .flatMap(([table, ops]) => ops.map(op => `
CREATE TRIGGER IF NOT EXISTS ${table}_immutable_${op} BEFORE ${op} ON ${table}
BEGIN SELECT RAISE(ABORT, 'Record cannot be removed or rewritten'); END;`)).join('')}
`;

const fail = (code, message) => { throw new BenchError(code, message); };
const invalid = field => fail('USAGE', `Invalid ${field}`);
const conflict = message => fail('CONFLICT', message);
const label = key => ({draftId:'draft ID', requestId:'request ID', baseRevision:'base revision'}[key] ?? key);
const draftKinds = ['prose', 'ramble', 'reflection'];
const cardKinds = ['quote', 'figure', 'question', 'research_reply'];
const itemKinds = ['suggestion', 'margin_comment', 'research_reply', 'question_card'];
const laneOrder = "CASE lane WHEN 'Inbox' THEN 0 WHEN 'Developing' THEN 1 WHEN 'Ready' THEN 2 ELSE 3 END";
const now = () => new Date().toISOString();
const has = (input, key) => Object.hasOwn(input, key);
const selection = (value, allowed, key) => allowed.includes(value) ? value : invalid(key);

function object(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('input');
  return value;
}

function str(value, key, {nonblank=false}={}) {
  if (typeof value !== 'string' || !value.isWellFormed() || (nonblank && !value.trim())) invalid(label(key));
  return value;
}
const required = (input, key) => str(input[key], key, {nonblank:true});
const optional = (input, key) => input[key] == null ? null : str(input[key], key);
const laneName = value => str(value, 'lane', {nonblank:true}).trim();

function integer(value, key, min=0) {
  if (!Number.isSafeInteger(value) || value < min) invalid(label(key));
  return value;
}

function cardRank(value) {
  if (!Number.isFinite(value) || Math.abs(value) >= Number.MAX_SAFE_INTEGER) invalid('rank');
  return value;
}

function cardTags(value) {
  if (!Array.isArray(value)) invalid('tags');
  return [...new Set(value.map(tag => str(tag, 'tag', {nonblank:true}).trim()))];
}

function sourceRef(value) {
  if (value == null) return null;
  object(value);
  const ref = {type:selection(value.type, ['doc', 'span'], 'source type'), id:required(value, 'id'), title:required(value, 'title')};
  for (const key of ['runId','sectionId','quote','createdAt']) {
    if (value[key] != null) ref[key] = str(value[key], key);
  }
  return ref;
}

function publicResult(fn) {
  try { return fn(); }
  catch (e) {
    if (e instanceof BenchError) throw e;
    throw Object.assign(new Error('Local studio storage failed'), {code:'STUDIO_STORAGE'});
  }
}

function decode(row) {
  const result = {...row};
  for (const key of ['sourceRef', 'tags']) {
    if (result[key] != null) result[key] = JSON.parse(result[key]);
  }
  return result;
}

// Offsets are zero-based UTF-16 indices, as used by the browser's text selection.
function editAnchor(input) {
  const {baseRevision, start, end, quote, replacement} = input;
  integer(baseRevision, 'baseRevision', 1);
  integer(start, 'start');
  integer(end, 'end', start);
  str(quote, 'quote');
  str(replacement, 'replacement');
  return {baseRevision, start, end, quote, replacement};
}

export function openStudio(path, {human=false}={}) {
  return publicResult(() => connect(path, human === true));
}

function connect(path, canWrite) {
  if (path !== ':memory:') mkdirSync(dirname(path), {recursive:true, mode:0o700});
  const db = new DatabaseSync(path);
  let humanWriter = false;
  try {
    if (path !== ':memory:') chmodSync(path, 0o600);
    // The role and transaction flag stay in this connection's closure, not in SQL tables.
    db.function('studio_human_writer', () => canWrite && humanWriter ? 1 : 0);
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA recursive_triggers=ON');
    transaction(() => db.exec(schema));
  } catch (e) { db.close(); throw e; }

  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  function row(table, id, noun) {
    const found = get(`SELECT ${columns[table].join(',')} FROM ${table} WHERE id=?`, id);
    if (!found) fail('NOT_FOUND', `${noun} not found`);
    return decode(found);
  }
  function sqlValue(key, value) {
    return value == null ? null : key === 'sourceRef' || key === 'tags' ? JSON.stringify(value) : value;
  }
  function insert(table, value) {
    const keys = columns[table];
    run(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`,
      ...keys.map(key => sqlValue(key, value[key])));
  }
  function update(table, id, values) {
    const keys = Object.keys(values);
    run(`UPDATE ${table} SET ${keys.map(key => `${key}=?`).join(',')} WHERE id=?`,
      ...keys.map(key => sqlValue(key, values[key])), id);
  }
  function transaction(fn, {write=true, asHuman=false}={}) {
    db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
    humanWriter = asHuman;
    try {
      const value = fn();
      db.exec('COMMIT');
      return value;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    } finally { humanWriter = false; }
  }

  function draftAt(id, baseRevision) {
    const draft = row('drafts', id, 'Draft');
    if (integer(baseRevision, 'baseRevision', 1) !== draft.revision) {
      conflict('Draft has changed. Reopen the current revision before editing.');
    }
    return draft;
  }
  function recordRevision(draft, reason) {
    insert('revisions', {...draft, draftId:draft.id, createdAt:draft.updatedAt, reason});
  }
  function createDraft({title, kind, text='', sourceRef=null}, reason='newDraft') {
    const draft = {id:randomUUID(), title, kind, text, revision:1, sourceRef, updatedAt:now()};
    insert('drafts', draft);
    recordRevision(draft, reason);
    return draft;
  }
  function revise(draft, changes, reason) {
    const next = { ...changes, revision:draft.revision+1, updatedAt:now() };
    update('drafts', draft.id, next);
    const revised = {...draft, ...next};
    recordRevision(revised, reason);
    return revised;
  }
  function apply(draft, {start, end, quote, replacement}, reason) {
    if (end > draft.text.length || draft.text.slice(start, end) !== quote) {
      conflict('Quoted text no longer matches these offsets.');
    }
    const text = draft.text.slice(0, start) + replacement + draft.text.slice(end);
    // SQLite stores UTF-8; do not silently replace split surrogate pairs.
    str(text, 'replacement');
    return revise(draft, {text}, reason);
  }
  function nextRank(lane) {
    return (get('SELECT MAX(rank) AS rank FROM cards WHERE lane=?', lane).rank ?? -1) + 1;
  }
  function humanAction(input) {
    object(input);
    switch (input.action) {
      case 'newDraft': {
        const draft=createDraft({title:required(input, 'title'),kind:selection(input.kind,draftKinds,'draft kind'),text:has(input,'text')?str(input.text,'text'):'',sourceRef:sourceRef(input.sourceRef)});
        const lane='Developing';
        const card={id:randomUUID(),kind:draft.kind,title:draft.title,body:'',sourceRef:draft.sourceRef,lane,rank:nextRank(lane),tags:[],status:'open',draftId:draft.id,updatedAt:now()};
        insert('cards',card);
        return {draft,card};
      }
      case 'saveDraft': {
        const draft = draftAt(required(input, 'id'), input.baseRevision);
        const changes = {text:str(input.text, 'text')};
        if (has(input, 'title')) changes.title = required(input, 'title');
        if (has(input, 'kind')) changes.kind = selection(input.kind, draftKinds, 'draft kind');
        return {draft:revise(draft, changes, 'saveDraft')};
      }
      case 'undoDraft': {
        const draft = draftAt(required(input, 'id'), input.baseRevision);
        const prior = get('SELECT title,kind,text FROM revisions WHERE draftId=? AND revision=?', draft.id, draft.revision-1);
        if (!prior) conflict('There is no earlier revision.');
        return {draft:revise(draft, prior, 'undoDraft')};
      }
      case 'applyLocal': {
        const anchor = editAnchor(input);
        const draft = draftAt(required(input, 'draftId'), anchor.baseRevision);
        return {draft:apply(draft, anchor, 'applyLocal')};
      }
      case 'pin': {
        const lane = input.lane == null ? 'Inbox' : laneName(input.lane);
        const card = {id:randomUUID(), kind:selection(input.kind, cardKinds, 'card kind'), title:required(input, 'title'),
          body:str(input.body, 'body'), sourceRef:sourceRef(input.sourceRef), lane, rank:nextRank(lane),
          tags:input.tags == null ? [] : cardTags(input.tags), status:input.status == null ? 'open' : required(input, 'status'),
          draftId:null, updatedAt:now()};
        insert('cards', card);
        return {card};
      }
      case 'moveCard':
      case 'updateCard': {
        const card = row('cards', required(input, 'id'), 'Card');
        const changes = {updatedAt:now()};
        if (input.action === 'moveCard') {
          changes.lane = laneName(input.lane);
          if (has(input,'position')) {
            const target=all('SELECT id FROM cards WHERE lane=? AND id<>? ORDER BY rank,id',changes.lane,card.id).map(x=>x.id);
            target.splice(Math.min(target.length,integer(input.position,'position')),0,card.id);
            for (let i=0;i<target.length;i++) if(target[i]!==card.id) update('cards',target[i],{rank:i}); else changes.rank=i;
          } else changes.rank = cardRank(input.rank);
        } else {
          for (const key of ['title', 'status']) if (has(input, key)) changes[key] = required(input, key);
          if (has(input, 'body')) changes.body = str(input.body, 'body');
          if (has(input, 'tags')) changes.tags = cardTags(input.tags);
          if (has(input, 'lane')) {
            changes.lane = laneName(input.lane);
            if (changes.lane !== card.lane) changes.rank = nextRank(changes.lane);
          }
        }
        update('cards', card.id, changes);
        return {card:{...card, ...changes}};
      }
      case 'promote': {
        const card = row('cards', required(input, 'id'), 'Card');
        if (card.draftId) return {card, draft:row('drafts', card.draftId, 'Draft')};
        const draft = createDraft({title:card.title, kind:'prose', text:card.body, sourceRef:card.sourceRef}, 'promote');
        const changes = {draftId:draft.id, status:'promoted', updatedAt:now()};
        update('cards', card.id, changes);
        return {card:{...card, ...changes}, draft};
      }
      case 'request': {
        const draftId = optional(input, 'draftId');
        const draft = draftId == null ? null : row('drafts', draftId, 'Draft');
        const request = {id:randomUUID(), draftId, prompt:required(input, 'prompt'), quote:optional(input, 'quote'),
          sourceRef:has(input, 'sourceRef') ? sourceRef(input.sourceRef) : (draft?.sourceRef ?? null), status:'pending', updatedAt:now()};
        insert('requests', request);
        return {request};
      }
      case 'review': {
        const item = row('items', required(input, 'id'), 'Margin item');
        const decision = selection(input.decision, ['accept','reject','dismiss'], 'review decision');
        if (item.status !== 'pending') conflict('Margin item has already been reviewed.');
        let draft;
        if (decision === 'accept') {
          if (item.kind !== 'suggestion' || item.replacement == null) invalid('suggestion to apply');
          const anchor = editAnchor(item);
          draft = apply(draftAt(item.draftId, anchor.baseRevision), anchor, 'acceptSuggestion');
        }
        const status = {accept:'accepted', reject:'rejected', dismiss:'dismissed'}[decision];
        const updatedAt = now();
        update('items', item.id, {status, updatedAt});
        insert('reviews', {itemId:item.id, decision, fromRevision:draft ? item.baseRevision : null,
          toRevision:draft?.revision, createdAt:updatedAt});
        return {...(draft ? {draft} : {}), item:{...item, status, updatedAt}};
      }
      default: return invalid('studio action');
    }
  }
  function addMargin(input) {
    object(input);
    const kind = selection(input.kind, itemKinds, 'margin kind');
    const requestId = optional(input, 'requestId');
    const request = requestId == null ? null : row('requests', requestId, 'Request');
    const draftId = optional(input, 'draftId') ?? request?.draftId ?? null;
    if (request?.draftId != null && request.draftId !== draftId) invalid('draft for this request');
    if (draftId != null) row('drafts', draftId, 'Draft');
    const text = required(input, 'text');
    const replacement = optional(input, 'replacement');
    if (replacement !== null && (kind !== 'suggestion' || draftId == null)) invalid('replacement');
    const baseRevision = input.baseRevision == null ? null : integer(input.baseRevision, 'baseRevision', 1);
    const start = input.start == null ? null : integer(input.start, 'start');
    const end = input.end == null ? null : integer(input.end, 'end', start ?? 0);
    const quote = optional(input, 'quote');
    const item = {id:randomUUID(), kind, draftId, requestId, text, replacement, baseRevision, start, end, quote,
      status:'pending', updatedAt:now()};
    if (replacement !== null) editAnchor(item);
    insert('items', item);
    if (kind === 'research_reply' && request) update('requests', request.id, {status:'answered', updatedAt:item.updatedAt});
    return {item};
  }

  function snapshot() {
    const orders = {drafts:'updatedAt DESC,id', cards:`${laneOrder},lane,rank,id`, items:'updatedAt DESC,id', requests:'updatedAt DESC,id'};
    return Object.fromEntries(Object.entries(orders).map(([table, order]) => [table,
      all(`SELECT ${columns[table].join(',')} FROM ${table} ORDER BY ${order}`).map(decode)]));
  }

  return {
    snapshot:() => publicResult(() => transaction(snapshot, {write:false})),
    history:draftId => publicResult(() => transaction(() => {
      row('drafts', str(draftId, 'draftId', {nonblank:true}), 'Draft');
      return {items:all('SELECT revision,text,createdAt,reason FROM revisions WHERE draftId=? ORDER BY revision DESC', draftId).map(decode)};
    }, {write:false})),
    human:input => publicResult(() => {
      if (!canWrite) fail('FORBIDDEN', 'Use the writing interface to edit your draft');
      return transaction(() => humanAction(input), {asHuman:true});
    }),
    margin:input => publicResult(() => transaction(() => addMargin(input))),
    close:() => publicResult(() => db.close()),
  };
}
