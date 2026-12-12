import { detectEditorial, diffWords, editorialSegments, proposalIsCurrent } from './editorial.mjs';
import { formatDate, plural } from './format.mjs';
import { createConfirmButton } from './vendor/craft-kit/confirm-button.js';
import { createDecisionCard } from './vendor/craft-kit/decision-card.js';

export const ELF_LIST = Object.freeze([
  { id: 'trimmer', name: 'The Trimmer', glyph: '✂', accent: 'terracotta', role: 'Cuts bloat, repetition & filler' },
  { id: 'first_reader', name: 'The First Reader', glyph: '◎', accent: 'slate', role: 'Flags undefined terms & jumps' },
  { id: 'devils_advocate', name: "Devil's Advocate", glyph: '⚡', accent: 'crimson', role: 'Counter-arguments & assumptions' },
  { id: 'fact_checker', name: 'The Fact-Checker', glyph: '✓', accent: 'ochre', role: 'Verbatim check vs. pinned quotes' },
  { id: 'architect', name: 'The Architect', glyph: '◫', accent: 'sage', role: 'Structure, flow & section bridges' },
]);
const elfMap = new Map(ELF_LIST.map(e => [e.id, e]));

const sessions = new WeakMap();
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const empty = () => ({ drafts: [], cards: [], items: [], requests: [], pins: [], prefs: {} });
const button = (action, label, attrs = '') => `<button type="button" data-studio-action="${action}" ${attrs}>${label}</button>`;
const sourceButton = ref => ref ? button('source', `↗ ${esc(ref.title || 'Original source')}`, 'class="studio-source"') : '';

function diffHTML(beforeText, afterText) {
  const { ops, addedWords, removedWords, changed } = diffWords(beforeText, afterText);
  if (!changed) {
    return {
      summary: 'No word changes from selected baseline yet.',
      html: `<p class="studio-diff-text">${esc(afterText || '(empty draft)')}</p>`,
    };
  }
  const body = ops.map(op => {
    if (op.type === 'ins') return `<ins class="diff-ins">${esc(op.text)}</ins>`;
    if (op.type === 'del') return `<del class="diff-del">${esc(op.text)}</del>`;
    return esc(op.text);
  }).join('');
  return {
    summary: `+${plural(addedWords, 'word', 'words')} · −${plural(removedWords, 'word', 'words')}`,
    html: `<div class="studio-diff-text" data-testid="studio-diff-text">${body}</div>`,
  };
}

/**
 * get() returns a snapshot; act({action, ...fields}) performs one human action and refreshes it.
 * Mounts may be replaced on source navigation: unsaved buffers live in this document,
 * not in localStorage. dispose() removes listeners, never saves or discards writing.
 */
export function mountWriting(root, {
  source = null, draftId = null, get, act, runElf = null, history: readHistory,
  ramble = false, onRamble = null, onSource = () => {},
} = {}) {
  if (!root?.ownerDocument || typeof get !== 'function' || typeof act !== 'function') throw new TypeError('Writing needs a root, get and act.');
  const doc = root.ownerDocument;
  let session = sessions.get(doc);
  if (!session) {
    session = { buffers: new Map(), selected: null, highlights: true, copyCheck: false, diffOpen: false, diffBaseRev: null, prompt: '', quote: '' };
    sessions.set(doc, session);
  }
  if (draftId) session.selected = draftId;
  let snapshot = empty(), disposed = false, pending = false, notice = '', history = null, historyFor = null;
  let selectedHint = null, rambleMode = Boolean(ramble), pendingHaloElf = null;
  let mountedPrimitives = [];
  function destroyPrimitives() {
    for (const ctrl of mountedPrimitives) ctrl.destroy?.();
    mountedPrimitives = [];
  }
  root.classList.add('studio-writing');
  root.setAttribute('aria-label', 'Writing studio');
  const draft = () => snapshot.drafts.find(d => d.id === session.selected);
  const buffer = () => session.buffers.get(session.selected);
  const dirty = () => {
    const b = buffer();
    return Boolean(b && (b.text !== b.savedText || b.title !== b.savedTitle || b.kind !== b.savedKind));
  };
  function ingest(data) {
    snapshot = { ...empty(), ...data };
    for (const d of snapshot.drafts) {
      const previous = session.buffers.get(d.id);
      const changed = previous && (previous.text !== previous.savedText || previous.title !== previous.savedTitle || previous.kind !== previous.savedKind);
      if (!changed) session.buffers.set(d.id, { text: d.text, title: d.title, kind: d.kind, revision: d.revision,
        savedText: d.text, savedTitle: d.title, savedKind: d.kind, ignored: new Set() });
    }
    if (!draft()) session.selected = snapshot.drafts[0]?.id ?? null;
  }
  async function refresh() { ingest(await get()); }
  const hintList = () => buffer() ? detectEditorial(buffer().text, { extended: session.copyCheck }).filter(h => !buffer().ignored.has(h.id)) : [];
  const pendingStatus = item => !['accepted', 'rejected', 'dismissed', 'applied'].includes(item.status);
  function status() {
    const b = buffer(), d = draft();
    const stale = b && d && b.revision !== d.revision;
    return stale ? 'Source revision changed. Your unsaved writing is preserved; save may report a conflict.' : dirty() ? 'Unsaved · Save or Ctrl S' : d ? `Saved · version ${d.revision}` : 'Create a draft to begin.';
  }
  function renderDiffPane() {
    const host = root.querySelector('[data-studio-diff-live]');
    const b = buffer(), d = draft();
    if (!host || !b || !d || !session.diffOpen || !history || historyFor !== d.id) return;
    const versions = history.items ?? [];
    const oldest = versions.at(-1);
    const chosen = versions.find(v => v.revision === session.diffBaseRev) ?? oldest;
    const rendered = diffHTML(chosen?.text ?? '', b.text);
    const summaryEl = root.querySelector('[data-studio-diff-summary]');
    if (summaryEl) summaryEl.textContent = rendered.summary;
    host.innerHTML = rendered.html;
  }
  function renderHints() {
    const preview = root.querySelector('[data-studio-preview]');
    const list = root.querySelector('[data-studio-hints]');
    if (!preview || !list || !buffer()) return;
    preview.replaceChildren();
    preview.hidden = !session.highlights;
    list.hidden = !session.highlights;
    const hints = hintList();
    const counts = { red: 0, blue: 0, amber: 0 };
    for (const h of hints) if (counts[h.color] != null) counts[h.color]++;
    const countsEl = root.querySelector('[data-studio-counts]');
    if (countsEl) countsEl.textContent = `Red: ${counts.red} · Blue: ${counts.blue} · Amber: ${counts.amber}`;
    for (const segment of editorialSegments(buffer().text, session.highlights ? hints : [])) {
      if (!segment.hint) preview.append(doc.createTextNode(segment.text));
      else {
        const mark = doc.createElement('button');
        mark.type = 'button';
        mark.className = `studio-mark studio-${segment.hint.color}`;
        mark.dataset.studioHint = segment.hint.id;
        mark.textContent = segment.text;
        mark.setAttribute('aria-label', `${segment.hint.message} Passage: ${segment.text}`);
        preview.append(mark);
      }
    }
    const ordered = selectedHint ? hints.filter(h => h.id === selectedHint) : hints;
    list.innerHTML = ordered.map(h => `<article class="studio-hint studio-${h.color}" data-hint-card="${esc(h.id)}"${selectedHint === h.id ? ' data-active="true"' : ''}>
      <strong>${esc(({ red: 'Mechanical pattern', blue: 'Optional phrasing', amber: 'Research marker' })[h.color])}</strong>
      <p>${esc(h.message)}</p><blockquote>${esc(h.quote)}</blockquote>
      ${h.replacement !== null ? `<p class="studio-exact">Exact replacement: <code>${h.replacement === '' ? '(delete this passage only)' : esc(h.replacement)}</code></p>` : ''}
      <div class="studio-actions">${h.color === 'amber' ? button('hint-ask', 'Ask Agent to Research', `data-hint="${esc(h.id)}"`) : h.replacement !== null ? button('hint-accept', 'Accept exact change', `data-hint="${esc(h.id)}" ${dirty() || pending ? 'disabled' : ''}`) : ''}${button('hint-reject', 'Reject', `data-hint="${esc(h.id)}"`)}${button('hint-keep', 'Keep as written', `data-hint="${esc(h.id)}"`)}</div>
      ${dirty() && h.color !== 'amber' && h.replacement !== null ? '<small>Save first to apply against an exact version.</small>' : ''}</article>`).join('') || '<p class="studio-muted">No local patterns flagged. This is not a grammar check.</p>';
    const state = root.querySelector('[data-studio-state]');
    if (state) state.textContent = status();
    root.querySelector('[data-studio-action="highlights"]')?.setAttribute('aria-pressed', String(session.highlights));
    renderDiffPane();
  }
  function pinsHTML() {
    const d = draft();
    if (!d) return '';
    const pins = (snapshot.pins ?? []).filter(p => p.draftId === d.id);
    if (!pins.length) return '';
    return `<section class="studio-pins" data-testid="studio-pins">
      <div class="studio-pins-head"><h3>Pinned reference clips (${pins.length})</h3><small>Woven margin clips — your prose canvas stays yours.</small></div>
      <div class="studio-pins-grid">${pins.map(p => `<article class="studio-pin-card" data-pin-id="${esc(p.id)}">
        <header><strong>${esc(p.title)}</strong><span class="studio-pill">${esc(p.kind)}</span></header>
        ${p.body ? `<blockquote>${esc(p.body)}</blockquote>` : ''}
        <div class="studio-actions">${p.body ? button('insert-pin-quote', 'Insert quote callout', `data-pin-id="${esc(p.id)}"`) : ''}${sourceButton(p.sourceRef)}</div>
      </article>`).join('')}</div>
    </section>`;
  }
  function elvesBarHTML() {
    return `<div class="studio-elves" data-testid="studio-elves" role="group" aria-label="Margin reviewer elves">
      <span class="studio-eyebrow">Call a margin reviewer (offline · never edits your draft)</span>
      <div class="studio-elves-row">${ELF_LIST.map(elf => `<button type="button" class="studio-elf-btn elf-${elf.accent}" data-studio-action="run-elf" data-elf="${elf.id}" data-testid="studio-elf-${elf.id}" title="${esc(elf.role)}"${pending ? ' disabled' : ''}>
          <span class="elf-glyph" aria-hidden="true">${elf.glyph}</span>
          <span>${esc(elf.name)}</span>
        </button>`).join('')}</div>
    </div>`;
  }
  function marginHTML() {
    const b = buffer(), d = draft();
    return snapshot.items.filter(i => i.draftId === session.selected).map(i => {
      const actionable = pendingStatus(i);
      const current = b && !dirty() && proposalIsCurrent(b.text, b.revision, i);
      const suggestion = i.kind === 'suggestion' && typeof i.replacement === 'string';
      const elf = i.elf ? elfMap.get(i.elf) : null;
      const accentCls = elf ? ` elf-card-${elf.accent}` : i.color ? ` studio-margin-${i.color}` : '';
      const heading = elf
        ? `<span class="elf-badge elf-${elf.accent}">${elf.glyph} ${esc(elf.name)}</span> · ${esc(i.kind.replaceAll('_', ' '))}`
        : `Agent · ${esc(i.kind.replaceAll('_', ' '))}`;
      const revLabel = suggestion
        ? (current ? `v${esc(i.baseRevision)} · exact match` : dirty() ? `v${esc(i.baseRevision)} · unsaved draft` : `v${esc(i.baseRevision)} · stale (now v${esc(d?.revision)})`)
        : `v${esc(d?.revision ?? '—')}`;
      return `<article class="studio-margin${accentCls}" data-testid="studio-margin-item" data-margin-id="${esc(i.id)}"${i.elf ? ` data-elf="${esc(i.elf)}"` : ''}>
        <div class="studio-margin-verified" data-zone="verified">
          <header><strong>${heading}</strong><small>${esc(i.status || 'pending')}</small></header>
          <dl class="studio-margin-facts">
            <div><dt>Host check</dt><dd>${revLabel}</dd></div>
            ${i.quoteRef ? `<div><dt>Source ref</dt><dd>${esc(i.quoteRef)}</dd></div>` : `<div><dt>Scope</dt><dd>${suggestion ? 'Exact passage' : 'Margin note'}</dd></div>`}
          </dl>
          ${i.quote ? `<blockquote>${esc(i.quote)}</blockquote>` : ''}
          ${suggestion ? `<p class="studio-exact">Exact replacement: <code>${i.replacement === '' ? '(delete this passage only)' : esc(i.replacement)}</code></p>` : ''}
        </div>
        <div class="studio-margin-well ck-surface-well" data-zone="unverified">
          <div class="ck-decision-well-head"><span class="ck-unverified-tag">Unverified</span><span class="ck-decision-well-note">Agent rationale · verify facts above</span></div>
          <p class="ck-decision-rationale">${esc(i.text)}</p>
        </div>
        ${actionable ? `<div class="studio-actions" data-margin-actions="${esc(i.id)}">${suggestion ? `<div data-decision-slot="${esc(i.id)}">${button('review-accept', 'Accept exact change', `data-id="${esc(i.id)}" ${current && !pending ? '' : 'disabled'}`)}${button('review-reject', 'Reject', `data-id="${esc(i.id)}"`)}</div>` : `<span data-confirm-reject="${esc(i.id)}">${button('review-reject', 'Reject', `data-id="${esc(i.id)}"`)}</span>`}${button('review-dismiss', 'Keep draft', `data-id="${esc(i.id)}"`)}</div>${suggestion && !current ? `<p class="studio-warning">${dirty() ? 'Save your writing before reviewing this change.' : `Stale suggestion: it does not match version ${esc(d?.revision)} and its exact passage. Ask for a new suggestion; no text has changed.`}</p>` : ''}` : ''}</article>`;
    }).join('') || '<p class="studio-muted">Agent replies and elf margin cards appear here, separate from your words.</p>';
  }
  function diffDrawerHTML(d, b) {
    if (!session.diffOpen || !history || historyFor !== d.id) return '';
    const versions = history.items ?? [];
    const oldest = versions.at(-1);
    const chosen = versions.find(v => v.revision === session.diffBaseRev) ?? oldest;
    const rendered = diffHTML(chosen?.text ?? '', b.text);
    return `<section class="studio-diff-drawer" data-testid="studio-diff-drawer" aria-label="Word-level revision diff">
      <div class="studio-diff-head">
        <div>
          <h3>Initial vs. Now</h3>
          <small data-studio-diff-summary>${esc(rendered.summary)}</small>
        </div>
        <div class="studio-diff-controls">
          <label class="studio-inline-label">Baseline
            <select data-studio-diff-base aria-label="Diff baseline revision">
              ${versions.slice().reverse().map((v, idx) => `<option value="${esc(v.revision)}"${v.revision === chosen?.revision ? ' selected' : ''}>Version ${esc(v.revision)}${idx === 0 ? ' (Initial)' : ''} · ${esc(v.reason)}</option>`).join('')}
            </select>
          </label>
          ${button('toggle-diff', 'Close diff')}
        </div>
      </div>
      <div class="studio-diff-legend"><ins class="diff-ins">Added</ins> · <del class="diff-del">Removed</del></div>
      <div data-studio-diff-live>${rendered.html}</div>
    </section>`;
  }
  function boardHTML() {
    const lanes = [...new Set(['Inbox', 'Developing', 'Ready', ...snapshot.cards.map(c => c.lane || 'Inbox')])];
    return `<details class="studio-board"><summary>Notes board · ${plural(snapshot.cards.length, 'card', 'cards')}</summary>${lanes.map(lane => `<section class="studio-lane"><h4>${esc(lane)}</h4>${snapshot.cards.filter(c => (c.lane || 'Inbox') === lane).sort((a, b) => a.rank - b.rank).map(c => `<article class="studio-card" data-card-id="${esc(c.id)}"><strong>${esc(c.title)}</strong><p>${esc(c.body)}</p>${sourceButton(c.sourceRef)}<label>Move to<select data-studio-lane="${esc(c.id)}">${lanes.map(l => `<option${l === lane ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></label><div class="studio-actions">${button('card-up', 'Move up', `data-id="${esc(c.id)}"`)}${button('card-down', 'Move down', `data-id="${esc(c.id)}"`)}${button('card-promote', 'Make a draft', `data-id="${esc(c.id)}"`)}</div></article>`).join('') || '<p class="studio-muted">No cards yet.</p>'}</section>`).join('')}</details>`;
  }
  function hydratePrimitives() {
    if (typeof document === 'undefined' || !root.querySelectorAll) return;
    const b = buffer();
    const discardSlot = root.querySelector('[data-studio-discard-slot]');
    if (discardSlot && b && dirty()) {
      const ctrl = createConfirmButton({
        container: discardSlot,
        label: 'Discard edits',
        armedLabel: 'Confirm discard',
        armDurationMs: 4000,
        tone: 'danger',
        disabled: pending,
        onConfirm: () => {
          b.text = b.savedText;
          b.title = b.savedTitle;
          b.kind = b.savedKind;
          notice = 'Unsaved edits discarded.';
          render();
        },
      });
      if (ctrl.element) ctrl.element.dataset.testid = 'studio-discard-confirm';
      mountedPrimitives.push(ctrl);
    }
    for (const slot of root.querySelectorAll('[data-decision-slot]')) {
      const id = slot.dataset.decisionSlot;
      const item = snapshot.items.find(i => i.id === id);
      if (!item || !b) continue;
      const current = !dirty() && proposalIsCurrent(b.text, b.revision, item);
      slot.replaceChildren();
      const card = createDecisionCard({
        container: slot,
        title: item.elf ? `${elfMap.get(item.elf)?.name ?? 'Reviewer'} edit` : 'Proposed edit',
        verifiedTitle: 'SettleGuard · Exact Match',
        verifiedFacts: [
          { label: 'Base rev', value: `v${item.baseRevision}`, tone: current ? 'pos' : 'warn' },
          { label: 'Offsets', value: `${item.start}..${item.end}` },
        ],
        unverifiedLabel: 'Unverified',
        unverifiedRationale: item.replacement === '' ? 'Deletes the quoted passage only.' : `Replaces passage with "${item.replacement}".`,
        approveLabel: 'Accept exact change',
        rejectLabel: 'Reject',
        settleMs: 600,
        onApprove: () => {
          if (pending || dirty() || !proposalIsCurrent(buffer().text, buffer().revision, item)) {
            notice = 'Stale suggestion: your words have not been changed. Request a new suggestion.';
            render();
            return;
          }
          void run({ action: 'review', id, decision: 'accept' }, () => { history = null; });
        },
        onReject: () => {
          if (pending) return;
          void run({ action: 'review', id, decision: 'reject' }, () => { history = null; });
        },
      });
      const approveBtn = card.element?.querySelector('[data-decision-action="approve"]');
      if (approveBtn) {
        approveBtn.dataset.studioAction = 'review-accept';
        approveBtn.dataset.id = id;
        if (!current || pending) approveBtn.disabled = true;
      }
      const rejectBtn = card.element?.querySelector('[data-decision-action="reject"]');
      if (rejectBtn) {
        rejectBtn.dataset.studioAction = 'review-reject';
        rejectBtn.dataset.id = id;
        if (pending) rejectBtn.disabled = true;
      }
      mountedPrimitives.push(card);
    }
    for (const slot of root.querySelectorAll('[data-confirm-reject]')) {
      const id = slot.dataset.confirmReject;
      slot.replaceChildren();
      const ctrl = createConfirmButton({
        container: slot,
        label: 'Reject',
        armedLabel: 'Confirm reject',
        armDurationMs: 4000,
        tone: 'danger',
        disabled: pending,
        onConfirm: () => {
          if (pending) return;
          void run({ action: 'review', id, decision: 'reject' }, () => { history = null; });
        },
      });
      if (ctrl.element) ctrl.element.dataset.testid = 'studio-reject-confirm';
      mountedPrimitives.push(ctrl);
    }
  }
  function pulseHalo(elfId) {
    const halo = root.querySelector('[data-studio-halo]');
    if (!halo) return;
    halo.dataset.elfAccent = elfMap.get(elfId)?.accent ?? 'terracotta';
    const motionOff = doc.documentElement?.dataset?.motion === 'off';
    const reduced = doc.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    if (motionOff || reduced || typeof halo.animate !== 'function') return;
    halo.animate(
      [{ opacity: 0 }, { opacity: 1, offset: 0.25 }, { opacity: 0 }],
      { duration: 650, easing: 'cubic-bezier(0.23, 1, 0.32, 1)', iterations: 1 },
    );
  }
  function render() {
    if (disposed) return;
    destroyPrimitives();
    const d = draft(), b = buffer();
    const active = doc.activeElement;
    const focusSelector = active && root.contains(active) && ['[data-studio-editor]', '[data-studio-title]', '[data-studio-prompt]'].find(selector => active.matches(selector));
    const selection = focusSelector ? { start: active.selectionStart, end: active.selectionEnd, direction: active.selectionDirection, scroll: active.scrollTop } : null;
    root.innerHTML = `<header class="studio-heading"><div><span class="studio-eyebrow">Your words · agents in the margin</span><h2>Writing studio</h2></div><div class="studio-heading-actions">${button('ramble', rambleMode ? 'Exit Ramble (r)' : 'Ramble Focus (r)', `data-testid="studio-ramble-toggle" aria-pressed="${rambleMode}"`)}${button('new', '+ New', 'data-testid="studio-new"')}</div></header>
      ${rambleMode ? `<div class="studio-ramble-bar" data-testid="studio-ramble-bar"><span class="studio-pill">Ramble Focus · voice dictation surface</span><span class="studio-muted" data-studio-counts></span>${button('copy-check', session.copyCheck ? 'Copy Check: On' : 'Run Offline Copy Check', `data-testid="studio-copy-check" aria-pressed="${session.copyCheck}"`)}${button('toggle-diff', session.diffOpen ? 'Hide Diff' : 'Initial vs. Now', 'data-testid="studio-ramble-diff"')}</div>` : ''}
      <p class="studio-notice" role="status" aria-live="polite">${esc(notice)}</p>
      <label>Draft<select data-studio-draft aria-label="Choose draft"><option value=""${d ? '' : ' selected'} disabled>Choose a draft</option>${snapshot.drafts.map(item => `<option value="${esc(item.id)}"${d?.id === item.id ? ' selected' : ''}>${esc(item.title || 'Untitled')} · ${esc(item.kind)}</option>`).join('')}</select></label>
      ${d && b ? `<div class="studio-draft-fields"><label>Title<input data-studio-title value="${esc(b.title)}"></label><label>Form<select data-studio-kind>${['prose', 'ramble', 'reflection'].map(k => `<option${b.kind === k ? ' selected' : ''}>${k}</option>`).join('')}</select></label></div>
      <div class="studio-actions">${button('save', 'Save', 'class="primary" data-testid="studio-save"')}<span data-studio-discard-slot></span>${button('undo', 'Undo saved change', `data-testid="studio-undo" ${dirty() ? 'disabled' : ''}`)}${button('toggle-diff', 'Initial vs. Now', `data-testid="studio-diff-toggle" aria-pressed="${session.diffOpen}"`)}${button('history', 'Versions', 'data-testid="studio-history"')}${button('pin', 'Pin passage', 'data-testid="studio-pin"')}</div>
      <p class="studio-muted" data-studio-state>${esc(status())}</p>${sourceButton(d.sourceRef)}
      ${pinsHTML()}
      <label class="studio-editor-label">Your draft<textarea data-testid="studio-editor" data-studio-editor spellcheck="false" placeholder="Type, paste, or dictate with your usual input tool…">${esc(b.text)}</textarea></label>
      ${diffDrawerHTML(d, b)}
      <div class="studio-actions">${button('highlights', 'Local marks (h)', `aria-pressed="${session.highlights}"`)}${button('copy-check', session.copyCheck ? 'Offline Copy Check: On' : 'Run Offline Copy Check', `data-testid="studio-copy-check-inline" aria-pressed="${session.copyCheck}"`)}<span class="studio-legend"><i class="studio-red">Red: mechanics</i> · <i class="studio-blue">Blue: phrasing</i> · <i class="studio-amber">Amber: research</i></span></div>
      <p class="studio-muted">Pattern hints only. Preview below preserves your exact words; each colored passage is a button.</p><div class="studio-preview" data-studio-preview aria-label="Draft with local pattern marks"></div>
      <section class="studio-margins" data-testid="studio-margins"><span class="studio-margins-halo" data-studio-halo aria-hidden="true"></span><div class="studio-actions"><h3>Agent margin</h3>${button('refresh-margin','Refresh margin')}</div>${elvesBarHTML()}${marginHTML()}</section>
      <div data-studio-hints></div>
      <section class="studio-research"><h3>Ask, don’t rewrite</h3><p class="studio-muted">Select a passage in your draft, then ask a question. Queued locally; no agent starts automatically.</p><blockquote data-studio-selection>${esc(session.quote || 'No passage selected — the question can stand alone.')}</blockquote><label>Research question<textarea data-studio-prompt rows="2" placeholder="What should I check?">${esc(session.prompt)}</textarea></label>${button('ask', 'Ask Agent to Research', 'data-testid="studio-ask"')}
      ${snapshot.requests.filter(r => r.draftId === d.id).map(r => `<details class="studio-request"><summary>${esc(r.status)} · ${esc(r.prompt.slice(0, 90))}</summary><p>${esc(r.prompt)}</p>${r.quote ? `<blockquote>${esc(r.quote)}</blockquote>` : ''}</details>`).join('')}</section>
      ${history && historyFor === d.id ? `<section class="studio-versions"><h3>Saved versions</h3><p class="studio-muted">Newest first. Undo records another revision; your earlier words remain here.</p><details class="studio-initial-current"><summary>Initial vs. current</summary><div class="studio-versions-diff">${diffHTML(history.items.at(-1)?.text ?? '', history.items[0]?.text ?? '').html}</div><div><section><h4>Initial</h4><pre>${esc(history.items.at(-1)?.text)}</pre></section><section><h4>Current saved version</h4><pre>${esc(history.items[0]?.text)}</pre></section></div></details>${history.items.map(v => `<details><summary>Version ${esc(v.revision)} · ${esc(v.reason)} · ${esc(formatDate(v.createdAt))}</summary><pre>${esc(v.text)}</pre></details>`).join('')}</section>` : ''}` : '<p class="studio-empty">Start with a prose draft, a ramble or a reflection. Your writing stays separate from the reading archive.</p>'}
      ${boardHTML()}`;
    hydratePrimitives();
    for (const el of root.querySelectorAll('button')) if (pending) el.disabled = true;
    renderHints();
    if (pendingHaloElf) {
      const elfId = pendingHaloElf;
      pendingHaloElf = null;
      pulseHalo(elfId);
    }
    if (focusSelector) {
      const field = root.querySelector(focusSelector);
      field?.focus({ preventScroll: true });
      if (field && Number.isInteger(selection.start)) field.setSelectionRange(selection.start, selection.end, selection.direction);
      if (field) field.scrollTop = selection.scroll;
    }
  }
  async function loadHistory(requestedId) {
    let result;
    if (readHistory) result = await readHistory(requestedId);
    else {
      const response = await doc.defaultView.fetch(`/api/studio/history?id=${encodeURIComponent(requestedId)}`, { credentials: 'same-origin' });
      if (!response.ok) throw new Error(`History returned HTTP ${response.status}`);
      result = await response.json();
    }
    if (!Array.isArray(result.items)) throw new Error('History response is missing versions');
    if (!disposed && session.selected === requestedId) { history = result; historyFor = requestedId; }
    return result;
  }
  async function run(input, after) {
    if (pending) { notice = 'Another action is finishing. Your input is preserved; try again.'; render(); return null; }
    pending = true;
    render();
    try {
      const result = await act(input);
      if (result?.error) throw new Error(typeof result.error === 'string' ? result.error : result.error.message || 'Action failed.');
      if (after) after(result);
      await refresh();
      notice = 'Saved locally.';
      return result;
    } catch (error) {
      notice = `Not saved: ${error.message}. Your input is still here.`;
      return null;
    } finally { pending = false; render(); }
  }
  async function invokeElf(elfId) {
    const d = draft();
    if (!d || pending) return;
    pending = true;
    render();
    try {
      let result;
      if (runElf) result = await runElf({ draftId: d.id, elf: elfId });
      else throw new Error('Local elf endpoint is unavailable.');
      if (result?.error) throw new Error(typeof result.error === 'string' ? result.error : result.error.message || 'Elf review failed.');
      await refresh();
      pendingHaloElf = elfId;
      const elf = elfMap.get(elfId);
      const count = result?.items?.length ?? 0;
      notice = count
        ? `${elf?.name ?? 'Reviewer'} added ${plural(count, 'margin note', 'margin notes')}. Your draft prose is untouched.`
        : `${elf?.name ?? 'Reviewer'} had nothing new to add to the margin.`;
    } catch (error) {
      notice = `Margin reviewer unavailable: ${error.message}`;
    } finally { pending = false; render(); }
  }
  async function save() {
    const b = buffer(), d = draft();
    if (!b || !d || pending) return;
    const submitted = { text: b.text, title: b.title, kind: b.kind };
    return run({ action: 'saveDraft', id: d.id, baseRevision: b.revision, ...submitted }, result => {
      // Typing during a save is retained, rather than overwritten by its response.
      Object.assign(b, { savedText: submitted.text, savedTitle: submitted.title, savedKind: submitted.kind,
        revision: result.draft?.revision ?? b.revision + 1 });
      history = null;
      if (session.diffOpen) void loadHistory(d.id).then(render).catch(() => {});
    });
  }
  async function pin(ref = source) {
    const sourceRef = ref && Object.hasOwn(ref, 'sourceRef') ? ref.sourceRef : ref;
    const quote = ref?.body ?? ref?.quote ?? session.quote;
    if (!quote) { notice = 'Select a source passage or a draft passage before pinning.'; render(); return null; }
    return run({ action: 'pin', kind: 'quote', title: ref?.title || 'Pinned passage', body: quote, sourceRef, lane: 'Inbox' });
  }
  async function ask(prompt = session.prompt, quote = session.quote) {
    if (!prompt.trim()) { notice = 'Write a research question first.'; render(); return; }
    const result = await run({ action: 'request', draftId: session.selected || undefined,
      prompt,
      quote: quote || undefined, sourceRef: draft()?.sourceRef || source || undefined });
    if (result) { session.prompt = ''; notice = 'Research queued locally. No agent was started.'; render(); }
  }
  function toggleRamble() {
    rambleMode = !rambleMode;
    if (onRamble) onRamble(rambleMode);
    else if (doc.documentElement?.dataset) doc.documentElement.dataset.ramble = rambleMode ? 'on' : 'off';
    render();
  }
  async function click(event) {
    const target = event.target.closest?.('button');
    if (!target || !root.contains(target)) return;
    if (target.dataset.studioHint) {
      selectedHint = selectedHint === target.dataset.studioHint ? null : target.dataset.studioHint;
      renderHints();
      [...root.querySelectorAll('[data-hint-card]')].find(el => el.dataset.hintCard === selectedHint)?.scrollIntoView({ block: 'nearest' });
      return;
    }
    const action = target.dataset.studioAction;
    const id = target.dataset.id;
    if (action === 'highlights') { session.highlights = !session.highlights; renderHints(); return; }
    if (action === 'ramble') { toggleRamble(); return; }
    if (action === 'copy-check') {
      session.copyCheck = !session.copyCheck;
      if (session.copyCheck) session.highlights = true;
      const count = hintList().length;
      notice = session.copyCheck
        ? `Offline copy check active: ${plural(count, 'mark', 'marks')} surfaced (mechanics, hedges, run-ons). Nothing auto-rewritten.`
        : 'Offline copy check paused.';
      render();
      return;
    }
    if (pending) return;
    if (action === 'run-elf' && target.dataset.elf) {
      await invokeElf(target.dataset.elf);
    } else if (action === 'toggle-diff') {
      if (session.diffOpen) { session.diffOpen = false; render(); return; }
      const requestedId = session.selected;
      if (!requestedId) return;
      try {
        await loadHistory(requestedId);
        session.diffOpen = true;
        session.diffBaseRev = history?.items?.at(-1)?.revision ?? null;
        render();
      } catch (error) { notice = `Could not load diff: ${error.message}`; render(); }
    } else if (action === 'insert-pin-quote') {
      const clip = (snapshot.pins ?? []).find(p => p.id === target.dataset.pinId);
      const b = buffer();
      if (clip?.body && b) {
        const quoted = clip.body.split('\n').map(line => `> ${line}`).join('\n');
        const prefix = b.text && !b.text.endsWith('\n\n') ? (b.text.endsWith('\n') ? '\n' : '\n\n') : '';
        b.text = `${b.text}${prefix}${quoted}\n\n`;
        notice = 'Inserted quote callout into your unsaved draft. Save when ready.';
        render();
      }
    } else if (action === 'new') {
      const result = await run({ action: 'newDraft', title: 'Untitled thought', kind: 'ramble', text: '', sourceRef: source });
      if (result?.draft) { session.selected = result.draft.id; session.quote = ''; session.diffOpen = false; history = null; render(); root.querySelector('[data-studio-title]')?.focus(); }
    } else if (action === 'save') await save();
    else if (action === 'pin') await pin({ sourceRef: draft()?.sourceRef || source, quote: session.quote, title: draft()?.title });
    else if (action === 'ask') await ask();
    else if (action === 'refresh-margin') {
      try { await refresh(); notice = 'Margin refreshed.'; }
      catch { notice = 'Could not refresh the local margin.'; }
      render();
    }
    else if (action === 'undo') {
      if (dirty()) { notice = 'Save your input before undoing a saved change.'; render(); return; }
      await run({ action: 'undoDraft', id: session.selected, baseRevision: buffer().revision }, () => { history = null; });
    } else if (action === 'history') {
      const requestedId = session.selected;
      try {
        await loadHistory(requestedId);
        render();
      } catch (error) { notice = `Could not load versions: ${error.message}`; render(); }
    } else if (action === 'source') {
      const pinCard = target.closest('[data-pin-id]');
      const card = target.closest('[data-card-id]');
      const ref = pinCard
        ? (snapshot.pins ?? []).find(p => p.id === pinCard.dataset.pinId)?.sourceRef
        : card
          ? snapshot.cards.find(c => c.id === card.dataset.cardId)?.sourceRef
          : draft()?.sourceRef;
      if (ref) {
        try { await onSource(ref); }
        catch (error) { notice = `Could not open the source: ${error.message}`; render(); }
      }
    } else if (action?.startsWith('hint-')) {
      const h = hintList().find(item => item.id === target.dataset.hint);
      if (!h) { notice = 'This pattern changed. Review the current passage.'; render(); return; }
      if (action === 'hint-ask') await ask(h.prompt, h.quote);
      else if (action === 'hint-accept') {
        if (dirty()) { notice = 'Save first; the exact change must match a saved version.'; render(); return; }
        await run({ action: 'applyLocal', draftId: session.selected, baseRevision: buffer().revision,
          start: h.start, end: h.end, quote: h.quote, replacement: h.replacement }, () => { history = null; });
      } else { buffer().ignored.add(h.id); renderHints(); }
    } else if (action?.startsWith('review-')) {
      if (target.closest?.('.ck-decision-card')) return;
      const item = snapshot.items.find(i => i.id === id);
      if (action === 'review-accept' && (!item || dirty() || !proposalIsCurrent(buffer().text, buffer().revision, item))) {
        notice = 'Stale suggestion: your words have not been changed. Request a new suggestion.'; render(); return;
      }
      await run({ action: 'review', id, decision: action.slice(7) }, () => { history = null; });
    } else if (action === 'card-promote') {
      const result = await run({ action: 'promote', id });
      if (result?.draft) { session.selected = result.draft.id; session.quote = ''; render(); }
    } else if (action === 'card-up' || action === 'card-down') {
      const card = snapshot.cards.find(c => c.id === id);
      const cards = snapshot.cards.filter(c => c.lane === card.lane).sort((a, b) => a.rank - b.rank);
      const index = cards.indexOf(card), neighbor = cards[index + (action === 'card-up' ? -1 : 1)];
      if (neighbor) {
        const beyond = cards[index + (action === 'card-up' ? -2 : 2)];
        const rank = beyond ? (neighbor.rank + beyond.rank) / 2 : neighbor.rank + (action === 'card-up' ? -1 : 1);
        await run({ action: 'moveCard', id, lane: card.lane, rank });
      }
    }
  }
  function input(event) {
    const el = event.target, b = buffer();
    const wasDirty = dirty();
    if (el.matches('[data-studio-editor]') && b) { b.text = el.value; renderHints(); }
    if (el.matches('[data-studio-title]') && b) { b.title = el.value; renderHints(); }
    if (el.matches('[data-studio-prompt]')) session.prompt = el.value;
    const undo = root.querySelector('[data-testid="studio-undo"]');
    if (undo) undo.disabled = dirty() || pending;
    if (wasDirty !== dirty() && typeof document !== 'undefined') {
      const discardSlot = root.querySelector('[data-studio-discard-slot]');
      if (discardSlot) {
        discardSlot.replaceChildren();
        if (dirty() && b) {
          const ctrl = createConfirmButton({
            container: discardSlot,
            label: 'Discard edits',
            armedLabel: 'Confirm discard',
            armDurationMs: 4000,
            tone: 'danger',
            disabled: pending,
            onConfirm: () => {
              b.text = b.savedText;
              b.title = b.savedTitle;
              b.kind = b.savedKind;
              notice = 'Unsaved edits discarded.';
              render();
            },
          });
          if (ctrl.element) ctrl.element.dataset.testid = 'studio-discard-confirm';
          mountedPrimitives.push(ctrl);
        }
      }
    }
  }
  function select(event) {
    if (!event.target.matches?.('[data-studio-editor]')) return;
    const editor = event.target;
    session.quote = editor.value.slice(editor.selectionStart, editor.selectionEnd);
    const selection = root.querySelector('[data-studio-selection]');
    if (selection) selection.textContent = session.quote || 'No passage selected — the question can stand alone.';
  }
  async function change(event) {
    const el = event.target;
    if (el.matches('[data-studio-draft]')) { session.selected = el.value; session.quote = ''; session.diffOpen = false; history = null; render(); }
    if (el.matches('[data-studio-kind]') && buffer()) { buffer().kind = el.value; renderHints(); }
    if (el.matches('[data-studio-diff-base]')) { session.diffBaseRev = Number(el.value); renderDiffPane(); }
    if (el.matches('[data-studio-lane]')) {
      const lane = el.value;
      const ranks = snapshot.cards.filter(c => c.lane === lane).map(c => c.rank);
      await run({ action: 'moveCard', id: el.dataset.studioLane, lane, rank: Math.max(0, ...ranks) + 1 });
    }
  }
  function keydown(event) {
    if (event.defaultPrevented) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's' && root.contains(event.target)) {
      event.preventDefault(); void save();
    } else if (!event.ctrlKey && !event.metaKey && !event.altKey
      && !event.target.closest?.('input,textarea,select,[contenteditable="true"]')) {
      const k = event.key.toLowerCase();
      if (k === 'h') { event.preventDefault(); session.highlights = !session.highlights; renderHints(); }
      else if (k === 'r' && !onRamble) { event.preventDefault(); toggleRamble(); }
    }
  }
  root.addEventListener('click', click);
  root.addEventListener('input', input);
  root.addEventListener('change', change);
  root.addEventListener('select', select, true);
  root.addEventListener('keyup', select);
  root.addEventListener('mouseup', select);
  doc.addEventListener('keydown', keydown);
  const ready = refresh().then(render).catch(error => { notice = `Could not load studio: ${error.message}`; render(); });
  return { pin, focus: () => root.querySelector('[data-studio-editor]')?.focus(), ready,
    setSource(ref) { source = ref; },
    setRamble(next) { rambleMode = Boolean(next); render(); },
    async refresh() { await refresh(); render(); },
    async openDraft(id) {
      await ready;
      if (disposed) return;
      try { await refresh(); }
      catch (error) { notice = `Could not open the draft: ${error.message}`; render(); return; }
      if (!snapshot.drafts.some(d => d.id === id)) { notice = 'That draft is no longer available.'; render(); return; }
      session.selected = id; session.quote = ''; session.diffOpen = false; history = null; render();
      root.querySelector('[data-studio-editor]')?.focus();
    },
    dispose() {
      disposed = true;
      destroyPrimitives();
      root.removeEventListener('click', click); root.removeEventListener('input', input); root.removeEventListener('change', change);
      root.removeEventListener('select', select, true); root.removeEventListener('keyup', select); root.removeEventListener('mouseup', select);
      doc.removeEventListener('keydown', keydown);
    } };
}
