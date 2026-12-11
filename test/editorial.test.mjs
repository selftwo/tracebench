import test from 'node:test';
import assert from 'node:assert/strict';
import { detectEditorial, editorialSegments, proposalIsCurrent, applyEditorialSuggestion } from '../ui/editorial.mjs';
import { mountWriting } from '../ui/studio.mjs';

const synthetic = '🪶 Teh plan is very very clear , in order to learn.\n(( ask: Check the synthetic cost? ))\nKeep <script>literal</script> text.';

test('local hints preserve canonical text, UTF-16 offsets and exact replacements', () => {
  const hints = detectEditorial(synthetic);
  assert.ok(hints.some(h => h.color === 'red' && h.quote === 'Teh' && h.replacement === 'The'));
  assert.ok(hints.some(h => h.rule === 'repetition' && h.quote === 'very very' && h.replacement === 'very'));
  assert.ok(hints.some(h => h.color === 'blue' && h.quote === 'in order to' && h.replacement === 'to'));
  assert.ok(hints.some(h => h.color === 'amber' && h.prompt === 'Check the synthetic cost?'));
  for (const hint of hints) assert.equal(synthetic.slice(hint.start, hint.end), hint.quote);
  assert.equal(editorialSegments(synthetic, hints).map(s => s.text).join(''), synthetic);
  assert.deepEqual(detectEditorial(synthetic), hints, 'deterministic output');
});

test('research markers take precedence over hints inside their exact passage', () => {
  const text = '(( ask: teh teh very very ,? ))';
  const hints = detectEditorial(text);
  assert.equal(hints.length, 1);
  assert.equal(hints[0].quote, text);
  assert.equal(hints[0].replacement, null);
});

test('surgical replacement changes only the selected passage and refuses stale proposals', () => {
  const text = '🪶 teh result; teh result.';
  const hint = { ...detectEditorial(text)[0], baseRevision: 4 };
  assert.equal(applyEditorialSuggestion(text, 4, hint), '🪶 the result; teh result.');
  assert.throws(() => applyEditorialSuggestion(text, 5, hint), /Stale suggestion/);
  assert.throws(() => applyEditorialSuggestion('X' + text, 4, hint), /Stale suggestion/);
  assert.equal(proposalIsCurrent(text, 4, { ...hint, start: -1 }), false);
  assert.equal(proposalIsCurrent(text, 4, { ...hint, end: 1000 }), false);
  assert.equal(proposalIsCurrent(text, 4, { ...hint, end: hint.start }), false);
  assert.equal(applyEditorialSuggestion('Synthetic.', 1, { baseRevision: 1, start: 9, end: 9, quote: '', replacement: ' note' }), 'Synthetic note.');
});

test('empty, multiline, case and literal markup remain plain text', () => {
  assert.deepEqual(detectEditorial(''), []);
  assert.deepEqual(editorialSegments(''), []);
  assert.deepEqual(detectEditorial('A carefully written synthetic sentence.'), []);
  const text = 'TEH, Teh, teh\nRepeat\nrepeat\n(( ASK: first\nsecond ))';
  assert.deepEqual(detectEditorial(text).filter(h => h.rule === 'spelling-pattern').map(h => h.replacement), ['THE', 'The', 'the']);
  assert.equal(detectEditorial(text).find(h => h.color === 'amber').prompt, 'first\nsecond');
  assert.equal(editorialSegments('<b>teh</b>\r\n\t🦉').map(s => s.text).join(''), '<b>teh</b>\r\n\t🦉');
  assert.throws(() => editorialSegments('teh', [{ start: 0, end: 3, quote: 'the' }]), /offsets/);
});

// Deliberately small DOM fixture: unit checks for state and event contracts, not rendering proof.
const decode = value => value.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
class ElementFixture {
  constructor(attrs = [], value = '') { this.attrs = new Set(attrs); this.value = value; this.dataset = {}; this.children = []; this.textContent = ''; }
  matches(selector) { return selector.split(',').some(s => this.attrs.has(s.trim())); }
  closest(selector) { return this.matches(selector) ? this : null; }
  setAttribute(name, value) { this[name] = value; }
  append(child) { this.children.push(child); }
  replaceChildren() { this.children = []; }
  focus() { this.focused = true; }
}
function domFixture() {
  const docListeners = new Map();
  const doc = { createElement: () => new ElementFixture(), createTextNode: text => ({ textContent: text }),
    addEventListener: (type, fn) => docListeners.set(type, fn), removeEventListener: type => docListeners.delete(type) };
  const root = { ownerDocument: doc, classList: { add() {} }, setAttribute() {}, elements: new Map(), listeners: new Map(),
    addEventListener(type, fn) { this.listeners.set(type, fn); }, removeEventListener(type) { this.listeners.delete(type); },
    contains() { return true; }, querySelector(selector) { return this.elements.get(selector) || null; }, querySelectorAll() { return []; },
    async fire(type, target) { await this.listeners.get(type)?.({ target }); },
    set innerHTML(html) {
      this.html = html;
      this.elements.clear();
      for (const name of ['editor', 'prompt']) {
        const value = html.match(new RegExp(`<textarea[^>]*data-studio-${name}[^>]*>([\\s\\S]*?)<\\/textarea>`))?.[1];
        if (value !== undefined) this.elements.set(`[data-studio-${name}]`, new ElementFixture([`[data-studio-${name}]`, 'textarea'], decode(value)));
      }
      const title = html.match(/data-studio-title value="([^"]*)"/)?.[1];
      if (title !== undefined) this.elements.set('[data-studio-title]', new ElementFixture(['[data-studio-title]'], decode(title)));
      for (const name of ['preview', 'hints', 'state', 'selection']) this.elements.set(`[data-studio-${name}]`, new ElementFixture());
    },
  };
  function control(action, extra = {}) {
    const el = new ElementFixture(['button']); el.dataset = { studioAction: action, ...extra }; return el;
  }
  return { root, doc, control, docListeners };
}
function storeFixture() {
  const calls = [];
  const state = { drafts: [{ id: 'synthetic-draft', title: 'Synthetic flight note', kind: 'ramble', text: 'Keep teh original.', revision: 1, sourceRef: { type: 'doc', id: 'synthetic-doc', title: 'Synthetic source' } }], cards: [], items: [], requests: [] };
  let reject = false;
  const get = () => structuredClone(state);
  const act = async input => {
    calls.push(input);
    if (reject) throw new Error('Synthetic write failure');
    if (input.action === 'saveDraft') {
      const draft = state.drafts[0];
      if (draft.revision !== input.baseRevision) throw new Error('Revision conflict');
      Object.assign(draft, { text: input.text, title: input.title, kind: input.kind, revision: draft.revision + 1 });
      return { draft: structuredClone(draft) };
    }
    if (input.action === 'request') { const request = { ...input, id: 'synthetic-request', status: 'pending' }; state.requests.push(request); return { request }; }
    if (input.action === 'pin') { const card = { ...input, id: 'synthetic-card', rank: 0 }; state.cards.push(card); return { card }; }
    return {};
  };
  return { calls, state, get, act, fail(value) { reject = value; } };
}

test('unsaved human text survives disposal and a source-navigation remount', async () => {
  const { root } = domFixture(), store = storeFixture();
  const first = mountWriting(root, store); await first.ready;
  const editor = root.querySelector('[data-studio-editor]');
  editor.value = 'My unsaved <thought> 🪶'; await root.fire('input', editor);
  first.dispose();
  const second = mountWriting(root, { ...store, source: { type: 'doc', id: 'another-source', title: 'Another synthetic source' } }); await second.ready;
  assert.equal(root.querySelector('[data-studio-editor]').value, 'My unsaved <thought> 🪶');
  assert.equal(store.calls.length, 0, 'neither navigation nor typing writes a draft');
  assert.match(root.html, /&lt;thought&gt;/);
  assert.equal(root.html.includes('<thought>'), false);
  second.dispose();
});

test('Save is explicit, failures retain input, and successful save uses the original base revision', async () => {
  const { root, control } = domFixture(), store = storeFixture();
  const controller = mountWriting(root, store); await controller.ready;
  const editor = root.querySelector('[data-studio-editor]');
  editor.value = 'Human revision'; await root.fire('input', editor);
  store.fail(true); await root.fire('click', control('save'));
  assert.equal(root.querySelector('[data-studio-editor]').value, 'Human revision');
  assert.match(root.html, /Synthetic write failure/);
  store.fail(false); await root.fire('click', control('save'));
  assert.equal(store.calls.at(-1).baseRevision, 1);
  assert.equal(store.state.drafts[0].text, 'Human revision');
  assert.equal(store.state.drafts[0].revision, 2);
  controller.dispose();
});

test('research queues the exact selected quote and never edits a draft', async () => {
  const { root, control } = domFixture(), store = storeFixture();
  const controller = mountWriting(root, store); await controller.ready;
  const editor = root.querySelector('[data-studio-editor]');
  editor.selectionStart = 5; editor.selectionEnd = 8;
  await root.fire('select', editor);
  const prompt = root.querySelector('[data-studio-prompt]'); prompt.value = 'Check this synthetic claim.';
  await root.fire('input', prompt); await root.fire('click', control('ask'));
  const request = store.calls.at(-1);
  assert.equal(request.action, 'request');
  assert.equal(request.quote, 'teh');
  assert.equal(request.prompt, 'Check this synthetic claim.');
  assert.equal(store.state.drafts[0].revision, 1);
  assert.match(root.html, /No agent was started/);
  controller.dispose();
});

test('pin controller preserves source reference, and listeners are removed on dispose', async () => {
  const { root, docListeners } = domFixture(), store = storeFixture();
  const controller = mountWriting(root, store); await controller.ready;
  const source = { type: 'span', id: 'synthetic-span', runId: 'synthetic-run', title: 'Synthetic evidence', quote: 'Exact synthetic quote.' };
  await controller.pin(source);
  assert.deepEqual(store.calls.at(-1), { action: 'pin', kind: 'quote', title: source.title, body: source.quote, sourceRef: source, lane: 'Inbox' });
  await controller.pin({ sourceRef: null, title: 'Scratchpad quote', quote: 'Human words without a source.' });
  assert.equal(store.calls.at(-1).sourceRef, null);
  assert.equal(store.calls.at(-1).body, 'Human words without a source.');
  controller.dispose();
  assert.equal(root.listeners.size, 0);
  assert.equal(docListeners.size, 0);
});

test('stale agent suggestion is visible and cannot be accepted even via a direct event', async () => {
  const { root, control } = domFixture(), store = storeFixture();
  store.state.items.push({ id: 'stale', kind: 'suggestion', draftId: 'synthetic-draft', text: 'Synthetic suggestion', quote: 'teh', replacement: 'the', start: 5, end: 8, baseRevision: 0, status: 'pending' });
  const controller = mountWriting(root, store); await controller.ready;
  assert.match(root.html, /Stale suggestion/);
  await root.fire('click', control('review-accept', { id: 'stale' }));
  assert.equal(store.calls.length, 0);
  assert.equal(store.state.drafts[0].text, 'Keep teh original.');
  controller.dispose();
});

test('local accept submits an exact saved anchor; reject and keep never write', async () => {
  const { root, control } = domFixture(), store = storeFixture();
  const controller = mountWriting(root, store); await controller.ready;
  const hint = detectEditorial(store.state.drafts[0].text)[0];
  await root.fire('click', control('hint-accept', { hint: hint.id }));
  assert.deepEqual(store.calls.at(-1), { action: 'applyLocal', draftId: 'synthetic-draft', baseRevision: 1, start: 5, end: 8, quote: 'teh', replacement: 'the' });
  const count = store.calls.length;
  await root.fire('click', control('hint-reject', { hint: hint.id }));
  assert.equal(store.calls.length, count);
  assert.equal(store.state.drafts[0].revision, 1);
  controller.dispose();
});

test('typing during an in-flight Save survives its response with the next correct base revision', async () => {
  const { root, control } = domFixture(), store = storeFixture();
  let resolve;
  const gate = new Promise(done => { resolve = done; });
  let first = true;
  const controller = mountWriting(root, { ...store, act: async input => {
    if (first) { first = false; await gate; }
    return store.act(input);
  } });
  await controller.ready;
  let editor = root.querySelector('[data-studio-editor]');
  editor.value = 'Submitted human thought'; await root.fire('input', editor);
  const saving = root.fire('click', control('save'));
  editor = root.querySelector('[data-studio-editor]');
  editor.value = 'New typing while saving'; await root.fire('input', editor);
  resolve(); await saving;
  assert.equal(store.state.drafts[0].text, 'Submitted human thought');
  assert.equal(root.querySelector('[data-studio-editor]').value, 'New typing while saving');
  await root.fire('click', control('save'));
  assert.equal(store.calls.at(-1).baseRevision, 2);
  assert.equal(store.state.drafts[0].text, 'New typing while saving');
  controller.dispose();
});

test('Versions uses the injected user-action history helper; undo supplies the saved revision', async () => {
  const { root, control } = domFixture(), store = storeFixture();
  const historyCalls = [];
  const controller = mountWriting(root, { ...store, history: async id => {
    historyCalls.push(id);
    return { items: [{ revision: 1, text: '<synthetic original>', createdAt: '2026-12-11', reason: 'newDraft' }] };
  } });
  await controller.ready;
  assert.equal(historyCalls.length, 0);
  await root.fire('click', control('history'));
  assert.deepEqual(historyCalls, ['synthetic-draft']);
  assert.match(root.html, /&lt;synthetic original&gt;/);
  await root.fire('click', control('undo'));
  assert.deepEqual(store.calls.at(-1), { action: 'undoDraft', id: 'synthetic-draft', baseRevision: 1 });
  controller.dispose();
});

test('source changes and opening another draft retain each unsaved buffer', async () => {
  const { root } = domFixture(), store = storeFixture();
  store.state.drafts.push({ ...store.state.drafts[0], id: 'second-draft', title: 'Second synthetic draft', text: 'Other words.' });
  const controller = mountWriting(root, store); await controller.ready;
  const editor = root.querySelector('[data-studio-editor]'); editor.value = 'Unsaved first draft'; await root.fire('input', editor);
  controller.setSource({ type: 'doc', id: 'new-source', title: 'New synthetic source' });
  await controller.openDraft('second-draft');
  assert.equal(root.querySelector('[data-studio-editor]').value, 'Other words.');
  await controller.openDraft('synthetic-draft');
  assert.equal(root.querySelector('[data-studio-editor]').value, 'Unsaved first draft');
  assert.equal(store.calls.length, 0);
  controller.dispose();
});

test('h is ignored inside the editor and toggles local marks outside inputs', async () => {
  const { root, docListeners } = domFixture(), store = storeFixture();
  const controller = mountWriting(root, store); await controller.ready;
  const keydown = docListeners.get('keydown');
  let prevented = false;
  keydown({ key: 'h', target: root.querySelector('[data-studio-editor]'), preventDefault() { prevented = true; } });
  assert.equal(prevented, false);
  assert.equal(root.querySelector('[data-studio-preview]').hidden, false);
  keydown({ key: 'h', target: new ElementFixture(), preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(root.querySelector('[data-studio-preview]').hidden, true);
  controller.dispose();
});
