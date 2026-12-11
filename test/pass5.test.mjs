import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { openStore } from '../lib/store.mjs';
import { ELVES, normalizeElf, openStudio } from '../lib/studio.mjs';
import { serve } from '../lib/server.mjs';
import { detectEditorial, diffWords } from '../ui/editorial.mjs';
import { mountWriting } from '../ui/studio.mjs';
import { demo } from './fixtures/demo.mjs';
import { renderMarkdown } from '../lib/markdown.mjs';

const exec = promisify(execFile);

test('all 5 Maggie Appleton elves post bounded margin notes and never mutate draft prose', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tracebench-pass5-elves-'));
  const studioPath = join(dir, 'studio.db');
  const dbPath = join(dir, 'archive.db');
  const studio = openStudio(studioPath, { human: true });
  try {
    const sourceRef = {
      type: 'doc',
      id: 'brief-r1',
      title: 'Welcome to the sample archive',
      quote: 'Sample A recorded June 1; Sample B recorded July 1.',
    };
    const text = [
      'In order to prove the ZQX metric always works, we basically checked June 1 and August 9.',
      'This is really clear because the synthetic numbers never change.',
      'Done.',
    ].join('\n\n');
    const { draft } = studio.human({ action: 'newDraft', title: 'Synthetic Elf Review', kind: 'prose', text, sourceRef });
    assert.equal(ELVES.length, 5);
    assert.equal(normalizeElf('The Trimmer'), 'trimmer');
    assert.equal(normalizeElf('first-reader'), 'first_reader');
    assert.equal(normalizeElf("Devil's Advocate"), 'devils_advocate');
    assert.equal(normalizeElf('fact-checker'), 'fact_checker');
    assert.equal(normalizeElf('The Architect'), 'architect');
    assert.throws(() => normalizeElf('ghostwriter'), /Invalid elf/);

    for (const elf of ELVES) {
      const res = studio.runElf({ draftId: draft.id, elf: elf.id });
      assert.equal(res.elf.id, elf.id);
      assert.ok(res.items.length >= 1 && res.items.length <= 3, `${elf.id} must emit 1..3 bounded items`);
      for (const item of res.items) {
        assert.equal(item.elf, elf.id);
        assert.equal(item.draftId, draft.id);
      }
    }

    // Fact-Checker should verify June 1 verbatim against sourceRef and flag August 9 as unverified.
    const fcItems = studio.snapshot().items.filter((i) => i.elf === 'fact_checker');
    assert.ok(fcItems.some((i) => i.text.includes('Verbatim check passed') && i.quote === 'June 1'));
    assert.ok(fcItems.some((i) => i.text.includes('not found in pinned source quotes') && i.quote === 'August 9'));

    // Structural Authoring Boundary: draft prose & revision must be 100% untouched after all 5 elves.
    const after = studio.snapshot().drafts.find((d) => d.id === draft.id);
    assert.equal(after.text, text);
    assert.equal(after.revision, 1);
    assert.equal(studio.history(draft.id).items.length, 1);

    // CLI --elf flag tags external agent margin posts cleanly without touching draft prose.
    const cli = (...args) =>
      exec(process.execPath, ['bin/tracebench.mjs', '--json', ...args], {
        env: { ...process.env, TRACEBENCH_DB: dbPath, TRACEBENCH_STUDIO_DB: studioPath },
      }).then((r) => JSON.parse(r.stdout).data);
    const posted = await cli('comment', '--kind', 'margin_comment', '--draft', draft.id, '--elf', 'devils-advocate', '--color', 'red', '--text', 'External agent counter-argument.');
    assert.equal(posted.item.elf, 'devils_advocate');
    assert.equal(posted.item.color, 'red');
    assert.equal(studio.snapshot().drafts.find((d) => d.id === draft.id).text, text);
  } finally {
    studio.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('Spatial Canvas x/y, boardMode pref, Figure lifecycle, and Weave Selected -> New Draft persist cleanly', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tracebench-pass5-board-'));
  const studioPath = join(dir, 'studio.db');
  let studio = openStudio(studioPath, { human: true });
  try {
    const q1 = studio.human({
      action: 'pin',
      kind: 'quote',
      title: 'Renewal date conflict',
      body: 'Sample A recorded June 1; Sample B recorded July 1.',
      sourceRef: { type: 'doc', id: 'brief-r1', title: 'Sample briefing' },
      x: 42,
      y: 88,
    }).card;
    const fig = studio.human({
      action: 'pin',
      kind: 'figure',
      title: 'Boundary diagram',
      body: 'Human writes in canvas; elves stay in margin.',
      sketch: '[Draft] <-- margin only -- [5 Elves]',
      x: 380,
      y: 120,
    }).card;

    assert.equal(fig.status, 'idea');
    assert.equal(fig.sketch, '[Draft] <-- margin only -- [5 Elves]');
    assert.throws(() => studio.human({ action: 'updateCard', id: fig.id, status: 'bogus' }), /Invalid figure status/);

    const sketched = studio.human({ action: 'updateCard', id: fig.id, status: 'sketched' }).card;
    assert.equal(sketched.status, 'sketched');
    const finalized = studio.human({ action: 'updateCard', id: fig.id, status: 'final' }).card;
    assert.equal(finalized.status, 'final');

    const positioned = studio.human({ action: 'positionCard', id: q1.id, x: 145.5, y: 210.25 }).card;
    assert.deepEqual([positioned.x, positioned.y], [145.5, 210.25]);

    studio.human({ action: 'setPref', key: 'boardMode', value: 'canvas' });

    // Weave requires 2+ cards and MUST produce zero ghostwritten prose.
    assert.throws(() => studio.human({ action: 'weaveDraft', cardIds: [q1.id] }), /at least 2 cards/);
    const woven = studio.human({ action: 'weaveDraft', cardIds: [q1.id, fig.id], title: 'Woven synthesis' });
    assert.equal(woven.draft.text, '', 'Weave Selected must start with clean empty human prose');
    assert.equal(woven.draft.title, 'Woven synthesis');
    assert.equal(woven.pins.length, 2);
    assert.deepEqual(woven.pins.map((p) => p.cardId), [q1.id, fig.id]);

    studio.close();
    studio = openStudio(studioPath, { human: true });
    const snap = studio.snapshot();
    assert.equal(snap.prefs.boardMode, 'canvas');
    const reloadedQ1 = snap.cards.find((c) => c.id === q1.id);
    const reloadedFig = snap.cards.find((c) => c.id === fig.id);
    assert.deepEqual([reloadedQ1.x, reloadedQ1.y], [145.5, 210.25]);
    assert.equal(reloadedFig.status, 'final');
    assert.equal(reloadedFig.sketch, '[Draft] <-- margin only -- [5 Elves]');
    assert.equal(snap.pins.filter((p) => p.draftId === woven.draft.id).length, 2);
    assert.equal(snap.drafts.find((d) => d.id === woven.draft.id).text, '');
  } finally {
    studio.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('Ramble Focus mode, Offline Copy Check, and word-level revision diff work deterministically', async () => {
  const filler = Array.from({ length: 40 }, (_, i) => `clause${i + 1}`).join(' ');
  const ramble = `I mean, teh draft is kind of long and ${filler} without a pause.`;
  const extended = detectEditorial(ramble, { extended: true });
  assert.ok(extended.some((h) => h.rule === 'spelling-pattern' && h.quote === 'teh'));
  assert.ok(extended.some((h) => h.rule === 'ramble-hedge' && h.quote === 'I mean'));
  assert.ok(extended.some((h) => h.rule === 'ramble-hedge' && h.quote === 'kind of'));
  assert.ok(extended.some((h) => h.rule === 'run-on' && h.replacement === null));

  const diff = diffWords('The initial draft was quite rough.', 'The revised draft is clean and direct.');
  assert.equal(diff.changed, true);
  assert.ok(diff.addedWords >= 3);
  assert.ok(diff.removedWords >= 3);
  assert.ok(diff.ops.some((o) => o.type === 'del' && o.text.includes('initial')));
  assert.ok(diff.ops.some((o) => o.type === 'ins' && o.text.includes('revised')));
  assert.equal(diffWords('Same words.', 'Same words.').changed, false);

  // Verify Ramble toggle ('r') and diff drawer inside mountWriting DOM contract
  const docListeners = new Map();
  const doc = {
    documentElement: { dataset: {} },
    createElement: () => ({ dataset: {}, children: [], setAttribute() {}, append(c) { this.children.push(c); }, replaceChildren() { this.children = []; } }),
    createTextNode: (t) => ({ textContent: t }),
    addEventListener: (t, fn) => docListeners.set(t, fn),
    removeEventListener: (t) => docListeners.delete(t),
  };
  const root = {
    ownerDocument: doc,
    html: '',
    listeners: new Map(),
    classList: { add() {} },
    setAttribute() {},
    addEventListener(t, fn) { this.listeners.set(t, fn); },
    removeEventListener(t) { this.listeners.delete(t); },
    contains() { return true; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    set innerHTML(v) { this.html = v; },
    async fire(t, target) { await this.listeners.get(t)?.({ target }); },
  };
  const state = {
    drafts: [{ id: 'd1', title: 'Ramble', kind: 'ramble', text: 'Refined human words.', revision: 2, sourceRef: null }],
    cards: [], items: [], requests: [], pins: [], prefs: {},
  };
  const controller = mountWriting(root, {
    get: () => structuredClone(state),
    act: async () => ({}),
    history: async () => ({
      items: [
        { revision: 2, text: 'Refined human words.', createdAt: '2026-12-12', reason: 'saveDraft' },
        { revision: 1, text: 'Initial rough words.', createdAt: '2026-12-12', reason: 'newDraft' },
      ],
    }),
  });
  await controller.ready;
  let prevented = false;
  docListeners.get('keydown')({ key: 'r', target: { closest: () => null }, preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(doc.documentElement.dataset.ramble, 'on');
  assert.match(root.html, /studio-ramble-bar/);

  const diffBtn = { dataset: { studioAction: 'toggle-diff' }, closest: (s) => (s === 'button' ? diffBtn : null) };
  await root.fire('click', diffBtn);
  assert.match(root.html, /<del class="diff-del">Initial<\/del>/);
  assert.match(root.html, /<ins class="diff-ins">Refined<\/ins>/);
  controller.dispose();
});

test('HTTP POST /api/studio/elf enforces capability header and leaves drafts untouched', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tracebench-pass5-http-'));
  const archive = openStore(':memory:');
  const studio = openStudio(join(dir, 'studio.db'), { human: true });
  const server = serve(archive, dir, studio).listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const origin = `http://127.0.0.1:${server.address().port}`;
    const { capability } = await (await fetch(`${origin}/api/studio/session`)).json();
    const draftRes = await fetch(`${origin}/api/studio`, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Tracebench-Studio': capability },
      body: JSON.stringify({ action: 'newDraft', title: 'HTTP Elf', kind: 'prose', text: 'We basically always test.' }),
    });
    const { draft } = await draftRes.json();

    const blocked = await fetch(`${origin}/api/studio/elf`, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ draftId: draft.id, elf: 'trimmer' }),
    });
    assert.equal(blocked.status, 403);
    await blocked.text();

    const ok = await fetch(`${origin}/api/studio/elf`, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Tracebench-Studio': capability },
      body: JSON.stringify({ draftId: draft.id, elf: 'trimmer' }),
    });
    assert.equal(ok.status, 200);
    const elfBody = await ok.json();
    assert.equal(elfBody.elf.id, 'trimmer');
    assert.ok(elfBody.items.length >= 1);
    assert.equal(studio.snapshot().drafts[0].text, 'We basically always test.');
  } finally {
    await new Promise((r) => { server.close(r); server.closeAllConnections(); });
    studio.close();
    archive.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('stdio JSON-RPC 2.0 MCP server supports initialize/tools/resources and enforces zero prose-write tools', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tracebench-pass5-mcp-'));
  const dbPath = join(dir, 'tracebench.db');
  const studioPath = join(dir, 'tracebench.studio.db');
  const store = openStore(dbPath);
  store.ingest(demo, renderMarkdown);
  store.close();

  const studio = openStudio(studioPath, { human: true });
  const originalText = 'The fictional agreement says June 1, which is very important to verify.';
  const { draft } = studio.human({ action: 'newDraft', title: 'MCP Boundary Draft', kind: 'prose', text: originalText });
  const initialCardCount = studio.snapshot().cards.length;
  studio.close();

  const child = spawn(process.execPath, ['bin/tracebench-mcp.mjs'], {
    env: { ...process.env, TRACEBENCH_DB: dbPath, TRACEBENCH_STUDIO_DB: studioPath },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let stdoutBuf = '';
  const pending = [];
  child.stdout.on('data', (chunk) => {
    stdoutBuf += chunk.toString('utf8');
    let nl;
    while ((nl = stdoutBuf.indexOf('\n')) >= 0) {
      const line = stdoutBuf.slice(0, nl).trim();
      stdoutBuf = stdoutBuf.slice(nl + 1);
      if (line && pending.length) pending.shift()(JSON.parse(line));
    }
  });
  const rpc = (msg) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`MCP timeout for ${msg.method}`)), 5000);
      pending.push((reply) => { clearTimeout(timer); resolve(reply); });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);
    });

  try {
    const init = await rpc({ id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } } });
    assert.equal(init.result.serverInfo.name, 'tracebench-mcp');
    assert.ok(init.result.capabilities.tools);
    assert.ok(init.result.capabilities.resources);

    const listed = await rpc({ id: 2, method: 'tools/list', params: {} });
    const toolNames = listed.result.tools.map((t) => t.name);
    assert.equal(toolNames.length, 10);

    // HARD INVARIANT: ZERO prose-write / update-draft / edit-draft / save-draft tools may exist.
    const forbidden = /(write|update|save|overwrite|edit|mutate|delete|apply|undo|create)_?(draft|prose|body|text)/i;
    for (const tool of listed.result.tools) {
      assert.equal(forbidden.test(tool.name), false, `Forbidden prose-write tool exposed: ${tool.name}`);
      assert.equal(/mutates?\s+draft\s+prose/i.test(tool.description.replace(/never\s+mutates?\s+draft\s+prose/gi, '')), false);
    }

    // Read tools work cleanly
    const queueRes = await rpc({ id: 3, method: 'tools/call', params: { name: 'tracebench_list_queue', arguments: {} } });
    assert.equal(queueRes.result.isError, false);
    assert.ok(JSON.parse(queueRes.result.content[0].text).items.length > 0);

    const briefRes = await rpc({ id: 4, method: 'tools/call', params: { name: 'tracebench_read_briefing', arguments: { id: 'brief-r1' } } });
    assert.equal(briefRes.result.isError, false);
    assert.equal(JSON.parse(briefRes.result.content[0].text).doc.id, 'brief-r1');

    const runsRes = await rpc({ id: 5, method: 'tools/call', params: { name: 'tracebench_list_runs', arguments: { limit: 10 } } });
    const runsData = JSON.parse(runsRes.result.content[0].text);
    assert.ok(runsData.items.length > 0);

    const traceRes = await rpc({ id: 6, method: 'tools/call', params: { name: 'tracebench_read_trace', arguments: { id: runsData.items[0].id } } });
    assert.equal(traceRes.result.isError, false);

    const draftsRes = await rpc({ id: 7, method: 'tools/call', params: { name: 'tracebench_list_drafts', arguments: {} } });
    assert.equal(JSON.parse(draftsRes.result.content[0].text).drafts[0].text, undefined);

    const draftRead = await rpc({ id: 8, method: 'tools/call', params: { name: 'tracebench_read_draft', arguments: { id: draft.id } } });
    assert.equal(JSON.parse(draftRead.result.content[0].text).draft.text, originalText);

    // Margin collaboration tools work strictly in the margin
    const noteRes = await rpc({
      id: 9,
      method: 'tools/call',
      params: {
        name: 'tracebench_post_margin_note',
        arguments: { draftId: draft.id, elf: 'fact_checker', quoteRef: 'brief-r1', color: 'amber', text: 'Check Sample B July 1 too.' },
      },
    });
    assert.equal(noteRes.result.isError, false);
    assert.equal(JSON.parse(noteRes.result.content[0].text).item.elf, 'fact_checker');

    const editMark = await rpc({
      id: 10,
      method: 'tools/call',
      params: {
        name: 'tracebench_propose_edit_mark',
        arguments: { draftId: draft.id, quote: 'very ', replacement: '', color: 'blue', elf: 'trimmer', text: 'Trim filler adverb.' },
      },
    });
    assert.equal(editMark.result.isError, false);
    const suggestion = JSON.parse(editMark.result.content[0].text).item;
    assert.equal(suggestion.kind, 'suggestion');
    assert.equal(suggestion.quote, 'very ');

    const marginCard = await rpc({
      id: 11,
      method: 'tools/call',
      params: {
        name: 'tracebench_add_margin_card',
        arguments: { title: 'Open Question', text: 'Should we include Sample B quote?', elf: 'architect', quoteRef: 'span-sample-b' },
      },
    });
    assert.equal(marginCard.result.isError, false);
    assert.equal(JSON.parse(marginCard.result.content[0].text).item.kind, 'margin_card');

    const boardRes = await rpc({ id: 12, method: 'tools/call', params: { name: 'tracebench_list_board', arguments: {} } });
    const boardData = JSON.parse(boardRes.result.content[0].text);
    assert.equal(boardData.cards.length, initialCardCount, 'MCP must never insert directly into human board cards');
    assert.ok(boardData.agentMargin.some((m) => m.text.includes('Open Question')));

    // Resources list & read
    const resList = await rpc({ id: 13, method: 'resources/list', params: {} });
    assert.ok(resList.result.resources.some((r) => r.uri === `tracebench://draft/${draft.id}`));
    const resRead = await rpc({ id: 14, method: 'resources/read', params: { uri: `tracebench://draft/${draft.id}` } });
    assert.equal(JSON.parse(resRead.result.contents[0].text).draft.text, originalText);

    // Unknown/forbidden draft-mutation tool call fails gracefully
    const badCall = await rpc({ id: 15, method: 'tools/call', params: { name: 'tracebench_update_draft', arguments: { id: draft.id, text: 'hacked' } } });
    assert.equal(badCall.result.isError, true);

    // Verify in SQLite that drafts.text and revision are 100% UNMUTATED!
    const verify = openStudio(studioPath, { human: false });
    try {
      const checkDraft = verify.snapshot().drafts.find((d) => d.id === draft.id);
      assert.equal(checkDraft.text, originalText);
      assert.equal(checkDraft.revision, 1);
      assert.equal(verify.snapshot().cards.length, initialCardCount);
    } finally {
      verify.close();
    }
  } finally {
    child.stdin.end();
    await once(child, 'close');
    await rm(dir, { recursive: true, force: true });
  }
});
