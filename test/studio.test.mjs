import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { openStudio } from '../lib/studio.mjs';

const source = {type:'doc', id:'synthetic-doc', title:'Synthetic briefing', sectionId:'section-fictional',
  quote:'An imaginary train is late.', createdAt:'2026-01-01T12:00:00.000Z'};
const newDraft = {action:'newDraft', title:'Synthetic note', kind:'ramble', text:'🚆 is late. 🚆 is late.', sourceRef:source};
const keys = (object, set) => assert.deepEqual(Object.keys(object).sort(), set.split(' ').sort());
const code = expected => error => error.code === expected;
const save = (studio, {id, revision:baseRevision}, text, extra={}) => studio.human({action:'saveDraft', id, baseRevision, text, ...extra}).draft;
const review = (studio, {id}, decision) => studio.human({action:'review', id, decision});
const suggest = (agent, draft, overrides={}) => agent.margin({kind:'suggestion', draftId:draft.id, text:'Use “early”.',
  baseRevision:draft.revision, start:6, end:10, quote:'late', replacement:'early', ...overrides}).item;

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'tracebench-synthetic-studio-'));
  const path = join(dir, 'private', 'studio.sqlite');
  const connections = new Set();
  t.after(() => {
    try { for (const connection of connections) connection.close(); }
    finally { rmSync(dir, {recursive:true, force:true}); }
  });
  const track = connection => (connections.add(connection), connection);
  return {path, open:options => track(openStudio(path, options)), sql:() => track(new DatabaseSync(path)),
    close:connection => (connection.close(), connections.delete(connection))};
}

test('studio preserves exact synthetic draft text, source and revisions across reopen', t => {
  const f = fixture(t);
  const studio = f.open({human:true});
  assert.deepEqual(studio.snapshot(), {drafts:[], cards:[], items:[], requests:[], pins:[], prefs:{}});
  const draft = studio.human({...newDraft, sourceRef:{...source, privatePath:'/synthetic/private'}}).draft;
  keys(draft, 'id title kind text revision sourceRef updatedAt');
  assert.equal(draft.revision, 1);
  assert.equal(draft.text, newDraft.text);
  assert.deepEqual(draft.sourceRef, source);
  assert.throws(() => studio.human({action:'undoDraft', id:draft.id, baseRevision:1}), code('CONFLICT'));
  const saved = save(studio, draft, ' First revision is not overwritten.\n ', {title:'Synthetic reflection', kind:'reflection'});
  assert.equal(saved.revision, 2);
  assert.throws(() => save(studio, draft, 'stale'), code('CONFLICT'));
  const undone = studio.human({action:'undoDraft', id:draft.id, baseRevision:2}).draft;
  assert.equal(undone.revision, 3);
  assert.equal(undone.text, draft.text);
  assert.equal(undone.kind, draft.kind);
  assert.equal(undone.title, draft.title);
  assert.equal(statSync(f.path).mode & 0o777, 0o600);
  f.close(studio);
  const reopened = f.open();
  assert.deepEqual(reopened.snapshot().drafts, [undone]);
  const history = reopened.history(draft.id);
  keys(history, 'items');
  for (const revision of history.items) keys(revision, 'revision text createdAt reason');
  assert.deepEqual(history.items.map(({revision,text,reason}) => [revision,text,reason]),
    [[3,draft.text,'undoDraft'], [2,saved.text,'saveDraft'], [1,draft.text,'newDraft']]);
});

test('studio board orders explicit ranks and custom lanes; promotion is private and idempotent', t => {
  const f = fixture(t);
  const studio = f.open({human:true});
  const pin = input => studio.human({action:'pin', kind:'quote', title:'Synthetic card', body:'Artificial quote', ...input}).card;
  const first = pin({sourceRef:source, tags:['idea','idea',' later ']});
  const second = pin({status:'working'});
  const custom = pin({lane:'Illustrations', kind:'figure'});
  const ready = pin({lane:'Ready'});
  const developing = pin({lane:'Developing'});
  keys(first, 'id kind title body sourceRef lane rank tags status draftId x y sketch updatedAt');
  assert.deepEqual([first.lane, first.rank, first.status, first.tags, first.draftId], ['Inbox',0,'open',['idea','later'],null]);
  assert.deepEqual(studio.snapshot().cards.map(c => c.id), [first,second,developing,ready,custom].map(c => c.id));
  const moved = studio.human({action:'moveCard', id:second.id, lane:'Inbox', rank:-0.5}).card;
  assert.equal(moved.rank, -0.5);
  assert.deepEqual(studio.snapshot().cards.slice(0,2).map(c => c.id), [second.id,first.id]);
  const updated = studio.human({action:'updateCard', id:first.id, lane:'Ready', title:'Edited title', body:'Edited body', tags:[], status:'kept'}).card;
  assert.deepEqual([updated.title,updated.body,updated.lane,updated.rank,updated.tags,updated.status], ['Edited title','Edited body','Ready',1,[],'kept']);
  assert.throws(() => f.open().human({action:'promote', id:first.id}), code('FORBIDDEN'));
  assert.deepEqual(studio.snapshot().drafts, []);
  const promoted = studio.human({action:'promote', id:first.id});
  assert.deepEqual([promoted.draft.title,promoted.draft.text,promoted.draft.sourceRef,promoted.card.draftId], ['Edited title','Edited body',source,promoted.draft.id]);
  assert.deepEqual(studio.human({action:'promote', id:first.id}), promoted);
  assert.equal(studio.history(promoted.draft.id).items.length, 1);
});

test('agent margin work leaves draft/history unchanged and answers only a linked research request', t => {
  const f = fixture(t);
  const agent = f.open(); // The agent may be the first process to initialize the separate store.
  const studio = f.open({human:true});
  const {draft} = studio.human(newDraft);
  const before = studio.history(draft.id);
  const request = studio.human({action:'request', draftId:draft.id, prompt:'Check the fictional schedule', quote:'late'}).request;
  keys(request, 'id draftId prompt quote sourceRef status updatedAt');
  assert.equal(request.status, 'pending');
  assert.deepEqual(request.sourceRef, source);
  assert.throws(() => agent.human({...newDraft, human:true}), code('FORBIDDEN'));
  assert.throws(() => save(agent, draft, 'agent prose'), code('FORBIDDEN'));
  const item = suggest(agent, draft);
  keys(item, 'id kind draftId requestId text replacement baseRevision start end quote status elf color quoteRef updatedAt');
  assert.equal(item.status, 'pending');
  agent.margin({kind:'margin_comment', requestId:request.id, text:'An imaginary annotation'});
  assert.equal(studio.snapshot().requests[0].status, 'pending');
  const reply = agent.margin({kind:'research_reply', requestId:request.id, text:'The imaginary train arrived.'}).item;
  assert.deepEqual([reply.draftId,reply.requestId,reply.replacement], [draft.id,request.id,null]);
  assert.equal(studio.snapshot().requests[0].status, 'answered');
  const standalone = studio.human({action:'request', prompt:'Standalone synthetic question'}).request;
  assert.equal(standalone.draftId, null);
  const question = agent.margin({kind:'question_card', text:'An unlinked synthetic question'}).item;
  assert.equal(question.draftId, null);
  assert.equal(question.requestId, null);
  assert.deepEqual(studio.snapshot().drafts, [draft]);
  assert.deepEqual(agent.history(draft.id), before);
});

test('review applies one exact UTF-16 match and records a revision and audit; stale edits stay pending', t => {
  const f = fixture(t);
  const studio = f.open({human:true});
  const agent = f.open();
  const draft = studio.human(newDraft).draft;
  const older = suggest(agent, draft);
  const mismatch = suggest(agent, draft, {quote:'time'});
  const target = suggest(agent, draft, {start:18, end:22});
  const dismiss = agent.margin({kind:'margin_comment', draftId:draft.id, text:'Synthetic comment'}).item;
  const reject = suggest(agent, draft);
  assert.throws(() => review(studio, mismatch, 'accept'), code('CONFLICT'));
  assert.equal(review(studio, dismiss, 'dismiss').item.status, 'dismissed');
  assert.equal(review(studio, reject, 'reject').item.status, 'rejected');
  assert.equal(studio.history(draft.id).items.length, 1);
  const accepted = review(studio, target, 'accept');
  assert.equal(accepted.item.status, 'accepted');
  assert.equal(accepted.draft.text, '🚆 is late. 🚆 is early.');
  assert.equal(accepted.draft.revision, 2);
  assert.throws(() => review(studio, target, 'accept'), code('CONFLICT'));
  assert.throws(() => review(studio, older, 'accept'), code('CONFLICT'));
  assert.equal(studio.snapshot().items.find(i => i.id === older.id).status, 'pending');
  const local = studio.human({action:'applyLocal', draftId:draft.id, baseRevision:2,
    start:6, end:11, quote:'late.', replacement:''}).draft;
  assert.equal(local.text, '🚆 is  🚆 is early.');
  assert.throws(() => studio.human({action:'applyLocal', draftId:draft.id, baseRevision:3,
    start:1, end:1, quote:'', replacement:'x'}), code('USAGE'));
  assert.deepEqual(studio.history(draft.id).items.map(i => i.reason), ['applyLocal','acceptSuggestion','newDraft']);
  const sql = f.sql();
  assert.deepEqual({...sql.prepare('SELECT decision,fromRevision,toRevision FROM reviews WHERE itemId=?').get(target.id)},
    {decision:'accept', fromRevision:1, toRevision:2});
  assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM reviews').get().n, 3);
});

test('SQLite guard blocks INSERT, UPDATE and DELETE even on the agent connection', t => {
  const f = fixture(t);
  const studio = f.open({human:true});
  const agent = f.open();
  const draft = studio.human(newDraft).draft;
  const before = studio.snapshot();
  const history = studio.history(draft.id);
  const sql = f.sql();
  const writes = [
    "INSERT INTO drafts VALUES ('synthetic-new','test','prose','test',1,NULL,'test')",
    "UPDATE drafts SET text='agent write'",
    'DELETE FROM drafts',
    "INSERT INTO revisions SELECT draftId,2,title,kind,text,createdAt,reason FROM revisions",
    "UPDATE revisions SET text='agent write'",
    'DELETE FROM revisions',
  ];
  for (const attemptedWrite of writes) {
    // Run ordinary DML inside the agent's own connection, without exporting the connection.
    sql.exec(`CREATE TRIGGER fixture_guard_probe BEFORE INSERT ON items BEGIN ${attemptedWrite}; END`);
    assert.throws(() => agent.margin({kind:'margin_comment', draftId:draft.id, text:'Synthetic probe'}), code('STUDIO_STORAGE'));
    sql.exec('DROP TRIGGER fixture_guard_probe');
    assert.deepEqual(studio.snapshot(), before);
    assert.deepEqual(studio.history(draft.id), history);
    assert.throws(() => sql.exec(attemptedWrite));
  }
  assert.equal(agent.margin({kind:'margin_comment', text:'Ordinary synthetic comment'}).item.status, 'pending');
});

test('failed audit or request update rolls back the entire action and errors omit private data', t => {
  const f = fixture(t);
  const studio = f.open({human:true});
  const agent = f.open();
  const draft = studio.human(newDraft).draft;
  const item = suggest(agent, draft);
  const request = studio.human({action:'request', draftId:draft.id, prompt:'Synthetic prompt'}).request;
  const baseline = studio.snapshot();
  const history = studio.history(draft.id);
  const sql = f.sql();
  sql.exec(`CREATE TRIGGER fixture_audit_failure BEFORE INSERT ON reviews
    BEGIN SELECT RAISE(ABORT, 'SYNTHETIC_PRIVATE_DIAGNOSTIC'); END`);
  assert.throws(() => review(studio, item, 'accept'), {code:'STUDIO_STORAGE', message:'Local studio storage failed'});
  assert.deepEqual(studio.snapshot(), baseline);
  assert.deepEqual(studio.history(draft.id), history);
  sql.exec('DROP TRIGGER fixture_audit_failure');
  sql.exec(`CREATE TRIGGER fixture_request_failure BEFORE UPDATE ON requests
    BEGIN SELECT RAISE(ABORT, 'SYNTHETIC_PRIVATE_DIAGNOSTIC'); END`);
  assert.throws(() => agent.margin({kind:'research_reply', requestId:request.id, text:'Synthetic reply'}), code('STUDIO_STORAGE'));
  assert.deepEqual(studio.snapshot(), baseline);
  sql.exec('DROP TRIGGER fixture_request_failure');
  assert.equal(review(studio, item, 'accept').draft.revision, 2);
  assert.throws(() => studio.history('SYNTHETIC_PRIVATE_ID'), {code:'NOT_FOUND', message:'Draft not found'});
  assert.throws(() => studio.human({action:'SYNTHETIC_PRIVATE_ACTION'}), {code:'USAGE', message:'Invalid studio action'});
});
