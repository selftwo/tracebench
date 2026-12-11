import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { BenchError } from './store.mjs';

export const ELVES = Object.freeze([
  { id: 'trimmer', name: 'The Trimmer', glyph: '✂', accent: 'terracotta', role: 'Cuts bloat, repetition, and filler phrases' },
  { id: 'first_reader', name: 'The First Reader', glyph: '◎', accent: 'slate', role: 'Flags undefined terms, missing context, and abrupt jumps' },
  { id: 'devils_advocate', name: "Devil's Advocate", glyph: '⚡', accent: 'crimson', role: 'Surfaces counter-arguments and weakest assumptions' },
  { id: 'fact_checker', name: 'The Fact-Checker', glyph: '✓', accent: 'ochre', role: 'Checks claims verbatim against pinned source quotes' },
  { id: 'architect', name: 'The Architect', glyph: '◫', accent: 'sage', role: 'Reviews structure, flow, section order, and bridges' },
]);

const elfAliases = new Map();
for (const elf of ELVES) {
  elfAliases.set(elf.id, elf.id);
  elfAliases.set(elf.id.replaceAll('_', '-'), elf.id);
  elfAliases.set(elf.id.replaceAll('_', ' '), elf.id);
  elfAliases.set(elf.name.toLowerCase(), elf.id);
  elfAliases.set(elf.name.toLowerCase().replace(/^the\s+/, ''), elf.id);
  elfAliases.set(elf.name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''), elf.id);
}

export function normalizeElf(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !value.isWellFormed()) fail('USAGE', 'Invalid elf personality');
  const key = value.trim().toLowerCase();
  const normalized = elfAliases.get(key) ?? elfAliases.get(key.replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''));
  if (!normalized) fail('USAGE', 'Invalid elf personality');
  return normalized;
}

const fields = {
  drafts: 'id title kind text revision sourceRef updatedAt',
  cards: 'id kind title body sourceRef lane rank tags status draftId x y sketch updatedAt',
  items: 'id kind draftId requestId text replacement baseRevision start end quote status elf color quoteRef updatedAt',
  requests: 'id draftId prompt quote sourceRef status updatedAt',
  revisions: 'draftId revision title kind text createdAt reason',
  reviews: 'itemId decision fromRevision toRevision createdAt',
  draft_pins: 'id draftId cardId title kind body sourceRef createdAt',
  prefs: 'key val updatedAt',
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
  status TEXT NOT NULL, draftId TEXT REFERENCES drafts(id), x REAL, y REAL, sketch TEXT, updatedAt TEXT NOT NULL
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
  elf TEXT, color TEXT, quoteRef TEXT, updatedAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS reviews (
  itemId TEXT PRIMARY KEY REFERENCES items(id), decision TEXT NOT NULL, fromRevision INTEGER,
  toRevision INTEGER, createdAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS draft_pins (
  id TEXT PRIMARY KEY, draftId TEXT NOT NULL REFERENCES drafts(id), cardId TEXT REFERENCES cards(id),
  title TEXT NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL, sourceRef TEXT, createdAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS draft_pins_draft ON draft_pins(draftId, createdAt, id);
CREATE TABLE IF NOT EXISTS prefs (
  key TEXT PRIMARY KEY, val TEXT NOT NULL, updatedAt TEXT NOT NULL
);
${Object.entries({drafts:['INSERT','UPDATE'], cards:['INSERT','UPDATE'], revisions:['INSERT'], reviews:['INSERT'], draft_pins:['INSERT'], prefs:['INSERT','UPDATE']})
  .flatMap(([table, ops]) => ops.map(op => `
CREATE TRIGGER IF NOT EXISTS ${table}_human_${op} BEFORE ${op} ON ${table}
WHEN studio_human_writer() IS NOT 1
BEGIN SELECT RAISE(ABORT, 'Writing interface required'); END;`)).join('')}
${Object.entries({drafts:['DELETE'], cards:['DELETE'], revisions:['UPDATE','DELETE'], reviews:['UPDATE','DELETE'], draft_pins:['UPDATE','DELETE'], prefs:['DELETE']})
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
const figureStatuses = ['idea', 'sketched', 'final'];
const itemKinds = ['suggestion', 'margin_comment', 'research_reply', 'question_card', 'margin_card'];
const itemColors = ['red', 'blue', 'amber'];
const prefRules = { boardMode: ['lanes', 'canvas'], theme: ['light', 'dark'] };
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

function finiteNumber(value, key) {
  if (!Number.isFinite(value) || Math.abs(value) >= Number.MAX_SAFE_INTEGER) invalid(key);
  return value;
}
const cardRank = value => finiteNumber(value, 'rank');
const optionalCoord = (input, key) => input[key] == null ? null : Math.round(finiteNumber(input[key], key) * 100) / 100;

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

/** Deterministic, 100% offline bounded reviewer heuristics. Produces margin items only; never edits prose. */
export function generateElfProposals(elfId, draft, { pins = [], cards = [], existing = [] } = {}) {
  const id = normalizeElf(elfId);
  if (!id) fail('USAGE', 'Invalid elf personality');
  const text = String(draft?.text ?? '');
  const pending = existing.filter(i => i.draftId === draft.id && i.elf === id && i.status === 'pending');
  const hasSame = (candidate) => pending.some(p =>
    (candidate.start != null && p.start === candidate.start && p.end === candidate.end)
    || (p.text === candidate.text && (p.quote ?? null) === (candidate.quote ?? null))
  );
  const proposals = [];
  const push = (item) => {
    if (proposals.length >= 3) return;
    if (!hasSame(item)) proposals.push({ elf: id, draftId: draft.id, ...item });
  };

  if (!text.trim()) {
    push({ kind: 'margin_comment', color: 'amber', text: `${ELVES.find(e => e.id === id).name}: draft is empty — write a few lines first, then call me back to the margin.` });
    return proposals;
  }

  if (id === 'trimmer') {
    for (const m of text.matchAll(/\b([A-Za-z]+)([ \t]+)\1\b/gi)) {
      push({ kind: 'suggestion', color: 'red', text: 'Repeated word — trim the duplicate unless intentional for rhythm.',
        baseRevision: draft.revision, start: m.index, end: m.index + m[0].length, quote: m[0], replacement: m[1] });
    }
    const cuts = new Map([
      ['in order to', 'to'], ['due to the fact that', 'because'], ['at this point in time', 'now'],
      ['for the purpose of', 'for'], ['it is important to note that', ''], ['a large number of', 'many'],
      ['in terms of', 'for'], ['basically', ''], ['actually', ''], ['really', ''], ['very', ''], ['just', ''],
    ]);
    for (const m of text.matchAll(/\b(?:in order to|due to the fact that|at this point in time|for the purpose of|it is important to note that|a large number of|in terms of|basically|actually|really|very|just)\b/gi)) {
      const replacement = cuts.get(m[0].toLowerCase()) ?? '';
      push({ kind: 'suggestion', color: 'blue',
        text: replacement ? `Tighter wording: replace "${m[0]}" with "${replacement}".` : `Filler qualifier "${m[0]}" can likely be cut without losing meaning.`,
        baseRevision: draft.revision, start: m.index, end: m.index + m[0].length, quote: m[0], replacement });
    }
    if (!proposals.length) {
      push({ kind: 'margin_comment', color: 'blue', text: 'Trim pass: prose is already tight — no filler phrases or repeated words stood out.' });
    }
    return proposals;
  }

  if (id === 'first_reader') {
    const commonAcronyms = new Set(['PDF', 'URL', 'API', 'SQL', 'HTTP', 'JSON', 'HTML', 'CSS', 'USA', 'UTC', 'IST', 'FAQ', 'CLI']);
    const seenAcronyms = new Set();
    for (const m of text.matchAll(/\b([A-Z]{3,6})\b/g)) {
      const term = m[1];
      if (commonAcronyms.has(term) || seenAcronyms.has(term)) continue;
      if (text.includes(`(${term})`)) continue;
      seenAcronyms.add(term);
      push({ kind: 'question_card', color: 'amber', quote: term,
        text: `Undefined term "${term}": a first-time reader may not know what this stands for. Gloss it on first mention?` });
    }
    const paragraphs = text.split(/\n{2,}/).map(p => p.trim()).filter(Boolean);
    for (const p of paragraphs.slice(1)) {
      const vague = /^(This|It|They|That)\b(?:\s+(?:is|was|means|shows|proves|makes))/.exec(p);
      if (vague) {
        const snippet = p.slice(0, 80);
        push({ kind: 'margin_comment', color: 'blue', quote: snippet,
          text: `Abrupt jump: this paragraph opens with "${vague[1]}" — name the subject explicitly so the reader does not backtrack.` });
      }
    }
    for (const s of text.split(/(?<=[.!?])\s+/)) {
      const words = s.trim().split(/\s+/).filter(Boolean);
      if (words.length >= 36) {
        push({ kind: 'margin_comment', color: 'blue', quote: s.trim().slice(0, 110),
          text: `Dense sentence (${words.length} words): consider splitting into two beats for a first-time reader.` });
      }
    }
    if (!proposals.length) {
      push({ kind: 'margin_comment', color: 'blue', text: 'First-reader pass: terms and sentence lengths look approachable on a cold read.' });
    }
    return proposals;
  }

  if (id === 'devils_advocate') {
    const sentences = text.split(/(?<=[.!?])\s+|\n+/).map(s => s.trim()).filter(Boolean);
    for (const s of sentences) {
      const abs = /\b(always|never|everyone|nobody|obviously|clearly|proves|must|impossible|only way|guaranteed|best|worst)\b/i.exec(s);
      if (abs) {
        push({ kind: 'question_card', color: 'red', quote: s.slice(0, 120),
          text: `Absolute claim ("${abs[1]}"): what concrete exception or counter-example would break this argument?` });
      }
    }
    for (const s of sentences) {
      const causal = /\b(because|therefore|causes|leads to|proves that)\b/i.exec(s);
      if (causal) {
        push({ kind: 'question_card', color: 'amber', quote: s.slice(0, 120),
          text: `Causal leap ("${causal[1]}"): does the evidence establish causation here, or only a co-occurring observation?` });
      }
    }
    if (!proposals.length) {
      const lead = sentences[0]?.slice(0, 110) ?? text.slice(0, 110);
      push({ kind: 'question_card', color: 'red', quote: lead,
        text: 'Strongest counter-case: if a skeptical colleague read this opening claim, what assumption would they challenge first?' });
    }
    return proposals;
  }

  if (id === 'fact_checker') {
    const sources = [];
    if (draft.sourceRef?.quote) sources.push({ title: draft.sourceRef.title || draft.sourceRef.id, text: draft.sourceRef.quote });
    for (const pin of pins) if (pin.body) sources.push({ title: pin.sourceRef?.title || pin.title, text: pin.body });
    for (const card of cards) {
      if (card.sourceRef?.quote) sources.push({ title: card.sourceRef.title || card.title, text: card.sourceRef.quote });
      else if (card.kind === 'quote' && card.body) sources.push({ title: card.title, text: card.body });
    }
    const claims = [];
    for (const m of text.matchAll(/["“]([^"”]{4,100})["”]/g)) claims.push({ raw: m[1].trim(), kind: 'quoted phrase' });
    for (const m of text.matchAll(/\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2}(?:,\s*\d{4})?\b|\b\d+(?:\.\d+)?%\b|\b20\d{2}\b/g)) {
      claims.push({ raw: m[0], kind: 'date/figure' });
    }
    const seen = new Set();
    for (const claim of claims) {
      const key = claim.raw.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const match = sources.find(s => s.text.toLowerCase().includes(key));
      if (match) {
        push({ kind: 'margin_comment', color: 'blue', quote: claim.raw, quoteRef: match.title,
          text: `Verbatim check passed: "${claim.raw}" appears in pinned source "${match.title}".` });
      } else {
        push({ kind: 'question_card', color: 'amber', quote: claim.raw,
          text: `Verbatim check: ${claim.kind} "${claim.raw}" was not found in pinned source quotes. Pin the exact evidence passage or verify the original record.` });
      }
    }
    if (!proposals.length) {
      push({ kind: 'margin_comment', color: 'amber',
        text: sources.length
          ? `Fact-check pass: ${sources.length} pinned source quote(s) available; no specific dates, percentages, or quoted claims in the draft yet.`
          : 'Fact-check pass: no source quotes are pinned yet. Pin a quote from a briefing or trace span to verify claims verbatim.' });
    }
    return proposals;
  }

  // architect
  const paragraphs = text.split(/\n{2,}/).map(p => p.trim()).filter(Boolean);
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  const headings = paragraphs.filter(p => /^#{1,3}\s+/.test(p));
  if (paragraphs.length === 1 && words >= 60) {
    push({ kind: 'margin_comment', color: 'blue',
      text: `Single dense block (${words} words): try separating into three beats — claim, supporting evidence, and open implication.` });
  }
  if (paragraphs.length >= 3 && !headings.length) {
    push({ kind: 'margin_comment', color: 'blue',
      text: `${paragraphs.length} paragraphs with no section markers: adding short subheadings or a bridge sentence after paragraph 1 will make the arc scannable.` });
  }
  const last = paragraphs.at(-1) ?? '';
  if (paragraphs.length >= 2 && last.length < 35) {
    push({ kind: 'question_card', color: 'amber', quote: last,
      text: 'Closing beat feels abrupt — should this end with a concrete takeaway or an explicit open question?' });
  }
  if (!proposals.length) {
    push({ kind: 'margin_comment', color: 'blue',
      text: `Structure pass: ${paragraphs.length} section(s), ${words} words. Consider whether the opening sentence states your main claim directly.` });
  }
  return proposals;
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
    transaction(() => {
      db.exec(schema);
      const cardCols = new Set(db.prepare('PRAGMA table_info(cards)').all().map(r => r.name));
      if (!cardCols.has('x')) db.exec('ALTER TABLE cards ADD COLUMN x REAL');
      if (!cardCols.has('y')) db.exec('ALTER TABLE cards ADD COLUMN y REAL');
      if (!cardCols.has('sketch')) db.exec('ALTER TABLE cards ADD COLUMN sketch TEXT');
      const itemCols = new Set(db.prepare('PRAGMA table_info(items)').all().map(r => r.name));
      if (!itemCols.has('elf')) db.exec('ALTER TABLE items ADD COLUMN elf TEXT');
      if (!itemCols.has('color')) db.exec('ALTER TABLE items ADD COLUMN color TEXT');
      if (!itemCols.has('quoteRef')) db.exec('ALTER TABLE items ADD COLUMN quoteRef TEXT');
    });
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
        const card={id:randomUUID(),kind:draft.kind,title:draft.title,body:'',sourceRef:draft.sourceRef,lane,rank:nextRank(lane),tags:[],status:'open',draftId:draft.id,x:null,y:null,sketch:null,updatedAt:now()};
        insert('cards',card);
        return {draft,card};
      }
      case 'weaveDraft': {
        if (!Array.isArray(input.cardIds)) invalid('cardIds');
        const uniqueIds = [...new Set(input.cardIds.map(id => str(id, 'cardId', {nonblank:true})))];
        if (uniqueIds.length < 2) fail('USAGE', 'Select at least 2 cards to weave into a new draft');
        const selectedCards = uniqueIds.map(id => row('cards', id, 'Card'));
        const title = has(input, 'title') && input.title != null && String(input.title).trim()
          ? required(input, 'title')
          : `Woven draft · ${selectedCards[0].title}`.slice(0, 120);
        const kind = has(input, 'kind') && input.kind != null ? selection(input.kind, draftKinds, 'draft kind') : 'prose';
        const ref = selectedCards.find(c => c.sourceRef)?.sourceRef ?? null;
        // Zero ghostwritten prose: human starts with a clean writing canvas and pinned reference clips in the margin.
        const draft = createDraft({ title, kind, text: '', sourceRef: ref }, 'weaveDraft');
        const lane = 'Developing';
        const card = { id: randomUUID(), kind: draft.kind, title: draft.title, body: '', sourceRef: ref, lane, rank: nextRank(lane),
          tags: ['woven'], status: 'open', draftId: draft.id, x: null, y: null, sketch: null, updatedAt: now() };
        insert('cards', card);
        const pins = selectedCards.map(src => {
          const pinRow = {
            id: randomUUID(), draftId: draft.id, cardId: src.id, title: src.title, kind: src.kind,
            body: src.body || src.sketch || '', sourceRef: src.sourceRef, createdAt: now(),
          };
          insert('draft_pins', pinRow);
          return pinRow;
        });
        return { draft, card, pins };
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
        const kind = selection(input.kind, cardKinds, 'card kind');
        const status = kind === 'figure'
          ? (input.status == null ? 'idea' : selection(input.status, figureStatuses, 'figure status'))
          : (input.status == null ? 'open' : required(input, 'status'));
        const card = {id:randomUUID(), kind, title:required(input, 'title'),
          body:str(input.body, 'body'), sourceRef:sourceRef(input.sourceRef), lane, rank:nextRank(lane),
          tags:input.tags == null ? [] : cardTags(input.tags), status,
          draftId:null, x:optionalCoord(input, 'x'), y:optionalCoord(input, 'y'),
          sketch:optional(input, 'sketch'), updatedAt:now()};
        insert('cards', card);
        return {card};
      }
      case 'positionCard': {
        const card = row('cards', required(input, 'id'), 'Card');
        const changes = { x: Math.round(finiteNumber(input.x, 'x') * 100) / 100, y: Math.round(finiteNumber(input.y, 'y') * 100) / 100, updatedAt: now() };
        update('cards', card.id, changes);
        return { card: { ...card, ...changes } };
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
          if (has(input, 'title')) changes.title = required(input, 'title');
          if (has(input, 'status')) {
            changes.status = card.kind === 'figure' ? selection(input.status, figureStatuses, 'figure status') : required(input, 'status');
          }
          if (has(input, 'body')) changes.body = str(input.body, 'body');
          if (has(input, 'tags')) changes.tags = cardTags(input.tags);
          if (has(input, 'sketch')) changes.sketch = optional(input, 'sketch');
          if (has(input, 'x')) changes.x = optionalCoord(input, 'x');
          if (has(input, 'y')) changes.y = optionalCoord(input, 'y');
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
      case 'setPref': {
        const key = selection(input.key, Object.keys(prefRules), 'preference key');
        const val = selection(input.value, prefRules[key], 'preference value');
        const updatedAt = now();
        run('INSERT INTO prefs (key, val, updatedAt) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET val=excluded.val, updatedAt=excluded.updatedAt', key, val, updatedAt);
        return { pref: { key, value: val, updatedAt } };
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
    const elf = normalizeElf(input.elf);
    const color = input.color == null ? null : selection(input.color, itemColors, 'margin color');
    const quoteRef = optional(input, 'quoteRef');
    const item = {id:randomUUID(), kind, draftId, requestId, text, replacement, baseRevision, start, end, quote,
      status:'pending', elf, color, quoteRef, updatedAt:now()};
    if (replacement !== null) editAnchor(item);
    insert('items', item);
    if (kind === 'research_reply' && request) update('requests', request.id, {status:'answered', updatedAt:item.updatedAt});
    return {item};
  }

  function runElf(input) {
    object(input);
    const elfId = normalizeElf(input.elf);
    if (!elfId) fail('USAGE', 'Invalid elf personality');
    const draft = row('drafts', required(input, 'draftId'), 'Draft');
    const pins = all(`SELECT ${columns.draft_pins.join(',')} FROM draft_pins WHERE draftId=? ORDER BY createdAt,id`, draft.id).map(decode);
    const cards = all(`SELECT ${columns.cards.join(',')} FROM cards ORDER BY ${laneOrder},lane,rank,id`).map(decode);
    const existing = all(`SELECT ${columns.items.join(',')} FROM items WHERE draftId=? ORDER BY updatedAt DESC,id`, draft.id).map(decode);
    const proposals = generateElfProposals(elfId, draft, { pins, cards, existing });
    const items = proposals.map(p => addMargin(p).item);
    return { elf: ELVES.find(e => e.id === elfId), items };
  }

  function snapshot() {
    const orders = {drafts:'updatedAt DESC,id', cards:`${laneOrder},lane,rank,id`, items:'updatedAt DESC,id', requests:'updatedAt DESC,id'};
    const base = Object.fromEntries(Object.entries(orders).map(([table, order]) => [table,
      all(`SELECT ${columns[table].join(',')} FROM ${table} ORDER BY ${order}`).map(decode)]));
    base.pins = all(`SELECT ${columns.draft_pins.join(',')} FROM draft_pins ORDER BY createdAt,id`).map(decode);
    base.prefs = Object.fromEntries(all('SELECT key, val FROM prefs').map(r => [r.key, r.val]));
    return base;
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
    // Runs strictly inside a non-human transaction: SQLite triggers guarantee elves can never write drafts or cards.
    runElf:input => publicResult(() => transaction(() => runElf(input), {asHuman:false})),
    close:() => publicResult(() => db.close()),
  };
}
