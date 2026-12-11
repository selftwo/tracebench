const DEFAULT_LANES = ['Inbox', 'Developing', 'Ready'];
const PIN_KINDS = ['quote', 'figure', 'question', 'research_reply'];
const FIGURE_STATUSES = ['idea', 'sketched', 'final'];
const QUOTE_MIME = 'application/x-tracebench-quote';

const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[ch]);

const parseTags = (raw) =>
  String(raw ?? '')
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);

const isAgentCard = (card) =>
  card.kind === 'research_reply' || card.kind === 'question';

function getLanes(cards) {
  const seen = new Set(DEFAULT_LANES);
  const custom = [];
  for (const card of cards) {
    const lane = card.lane || 'Inbox';
    if (!seen.has(lane)) {
      seen.add(lane);
      custom.push(lane);
    }
  }
  return [...DEFAULT_LANES, ...custom];
}

function cardsInLane(cards, lane) {
  return cards
    .filter((c) => (c.lane || 'Inbox') === lane)
    .sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0));
}

function downloadLocalFile(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function exportBoardMarkdown(snapshot) {
  const cards = snapshot.cards ?? [];
  const lanes = getLanes(cards);
  const lines = ['# Studio Board', ''];
  for (const lane of lanes) {
    lines.push(`## ${lane}`, '');
    const list = cardsInLane(cards, lane);
    if (!list.length) {
      lines.push('_Empty_', '');
      continue;
    }
    for (const card of list) {
      const meta = [card.kind];
      if (card.kind === 'figure' && card.status) meta.push(card.status);
      if (Array.isArray(card.tags) && card.tags.length) {
        meta.push(card.tags.map((t) => `#${t}`).join(' '));
      }
      lines.push(`### ${card.title || 'Untitled'} (${meta.join(' · ')})`);
      if (card.body) lines.push('', card.body);
      if (card.sourceRef?.title || card.sourceRef?.id) {
        lines.push('', `> Source: ${card.sourceRef.title || card.sourceRef.id}`);
      }
      lines.push('');
    }
  }
  return lines.join('\n');
}

export async function mountBoard(root, { get, act, onSource, onDraft } = {}) {
  let snapshot = await get();
  let editingId = null;
  let showAdd = false;
  let dragCardId = null;
  let status = '';
  const cardsWithDrafts=()=> (snapshot.cards ?? []).map(card=>{
    if(!['prose','ramble','reflection'].includes(card.kind)) return card;
    const draft=snapshot.drafts.find(d=>d.id===card.draftId);
    return draft ? {...card,title:draft.title,kind:draft.kind,body:draft.text} : card;
  });

  const refresh = async () => {
    snapshot = await get();
    render();
  };

  const runAction = async (input) => {
    try {const result=await act(input);status='Saved locally.';await refresh();return result;}
    catch(error){status=error.message;render();return null;}
  };

  function renderCard(card, lanes, index, laneCount) {
    const isEditing = editingId === card.id;
    const isDraft=['prose','ramble','reflection'].includes(card.kind);
    const agentCls = isAgentCard(card) ? ' board-card-agent' : '';
    const tags = Array.isArray(card.tags) ? card.tags : [];
    const figureStatus =
      card.kind === 'figure'
        ? `<span class="board-status-pill status-${esc(card.status || 'idea')}">${esc(card.status || 'idea')}</span>`
        : '';

    const sourceHtml = card.sourceRef
      ? `<div class="board-card-source">
          <button type="button" class="board-source-btn" data-board-action="source" data-card-id="${esc(card.id)}">
            Source: ${esc(card.sourceRef.title || card.sourceRef.id)}
          </button>
        </div>`
      : '';

    const draftBtn = card.draftId
      ? `<button type="button" data-board-action="open-draft" data-draft-id="${esc(card.draftId)}">Open Draft</button>`
      : '';

    const editForm = isEditing
      ? `<form class="board-card-edit" data-board-edit-form="${esc(card.id)}">
          ${isDraft ? '<p>Draft text stays in the writing pane. Edit its board tags here.</p>' : `<label>Title<input name="title" value="${esc(card.title)}" required></label>
          <label>Body<textarea name="body" rows="3">${esc(card.body)}</textarea></label>`}
          <label>Tags (comma-separated)<input name="tags" value="${esc(tags.join(', '))}"></label>
          ${
            card.kind === 'figure'
              ? `<label>Figure status<select name="status">${FIGURE_STATUSES.map(
                  (s) =>
                    `<option value="${s}"${(card.status || 'idea') === s ? ' selected' : ''}>${s}</option>`
                ).join('')}</select></label>`
              : ''
          }
          <div class="board-card-actions">
            <button type="submit" class="primary">Save</button>
            <button type="button" data-board-action="cancel-edit">Cancel</button>
          </div>
        </form>`
      : '';

    return `<article class="board-card${agentCls}" draggable="true" data-testid="board-card" data-card-id="${esc(card.id)}">
      <div class="board-card-head">
        <h4 class="board-card-title">${esc(card.title || 'Untitled')}</h4>
        <div class="board-card-badges">
          <span class="board-kind-pill kind-${esc(card.kind)}">${esc(card.kind)}</span>
          ${figureStatus}
        </div>
      </div>
      ${card.body ? `<p class="board-card-body">${esc(card.body)}</p>` : ''}
      ${
        tags.length
          ? `<div class="board-card-tags">${tags
              .map((t) => `<span class="board-tag-pill">${esc(t)}</span>`)
              .join('')}</div>`
          : ''
      }
      ${sourceHtml}
      <div class="board-card-controls">
        <div class="board-card-move">
          <select aria-label="Move ${esc(card.title)} to lane" data-board-move-lane="${esc(card.id)}">
            ${lanes
              .map(
                (l) =>
                  `<option value="${esc(l)}"${(card.lane || 'Inbox') === l ? ' selected' : ''}>${esc(l)}</option>`
              )
              .join('')}
          </select>
          <button type="button" aria-label="Move up" data-board-action="move-up" data-card-id="${esc(card.id)}" ${index <= 0 ? 'disabled' : ''}>↑</button>
          <button type="button" aria-label="Move down" data-board-action="move-down" data-card-id="${esc(card.id)}" ${index >= laneCount - 1 ? 'disabled' : ''}>↓</button>
        </div>
        <div class="board-card-actions">
          <button type="button" data-board-action="edit" data-card-id="${esc(card.id)}">Edit</button>
          ${draftBtn}
          ${card.draftId ? '' : `<button type="button" class="primary" data-board-action="promote" data-card-id="${esc(card.id)}">Promote</button>`}
        </div>
      </div>
      ${editForm}
    </article>`;
  }

  function render() {
    const cards = cardsWithDrafts();
    const lanes = getLanes(cards);

    const addPanel = showAdd
      ? `<form class="board-add-panel" data-board-add-form>
          <div class="board-add-grid">
            <label>Kind
              <select name="kind" data-board-add-kind>
                ${PIN_KINDS.map((k) => `<option value="${k}">${k}</option>`).join('')}
              </select>
            </label>
            <label>Lane
              <select name="lane">
                ${lanes.map((l) => `<option value="${esc(l)}">${esc(l)}</option>`).join('')}
              </select>
            </label>
            <label>Figure Status
              <select name="status">
                ${FIGURE_STATUSES.map((s) => `<option value="${s}">${s}</option>`).join('')}
              </select>
            </label>
            <label>Tags (comma-separated)
              <input name="tags" placeholder="theme, evidence">
            </label>
          </div>
          <div class="board-add-body">
            <label>Title<input name="title" required placeholder="Card title"></label>
            <label>Body<textarea name="body" rows="3" placeholder="Quote, question, or figure note"></textarea></label>
          </div>
          <div class="board-add-footer">
            <button type="button" data-board-action="toggle-add">Cancel</button>
            <button type="submit" class="primary">Pin Card</button>
          </div>
        </form>`
      : '';

    const lanesHtml = lanes
      .map((lane) => {
        const list = cardsInLane(cards, lane);
        return `<section class="board-lane" data-testid="board-lane" data-lane="${esc(lane)}" aria-label="${esc(lane)} lane">
          <header class="board-lane-head">
            <h3>${esc(lane)}</h3>
            <span class="board-lane-count">${list.length}</span>
          </header>
          <div class="board-lane-list">
            ${
              list.length
                ? list.map((c, idx) => renderCard(c, lanes, idx, list.length)).join('')
                : '<div class="board-lane-empty">Drop a quote or pin a card here</div>'
            }
          </div>
        </section>`;
      })
      .join('');

    root.innerHTML = `<div class="board-shell" data-testid="studio-board">
      <div class="board-toolbar">
        <div class="board-toolbar-title">
          <h2>Studio Board</h2>
          <span class="badge">${cards.length} cards</span>
        </div>
        <div class="board-toolbar-actions">
          <button type="button" class="primary" data-testid="board-add" data-board-action="toggle-add">
            ${showAdd ? 'Close' : '+ Pin Card'}
          </button>
          <button type="button" data-board-action="export-md">Export MD</button>
          <button type="button" data-board-action="export-json">Export JSON</button>
        </div>
      </div>
      <p class="board-status-message" role="status">${esc(status)}</p>
      ${addPanel}
      <div class="board-lanes">${lanesHtml}</div>
      ${(snapshot.items??[]).some(i=>['research_reply','question_card'].includes(i.kind)) ? `<section class="board-lane board-agent-inbox"><h3>From the agent margin</h3>${snapshot.items.filter(i=>['research_reply','question_card'].includes(i.kind)).map(i=>`<article class="board-card board-card-agent"><strong>${esc(i.kind.replaceAll('_',' '))}</strong><p>${esc(i.text)}</p><button data-board-action="pin-margin" data-item-id="${esc(i.id)}">Pin copy to board</button></article>`).join('')}</section>` : ''}
    </div>`;
  }

  root.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-board-action]');
    if (!btn) return;
    const action = btn.dataset.boardAction;
    const cardId = btn.dataset.cardId;
    const cards = snapshot?.cards ?? [];
    const card = cards.find((c) => c.id === cardId);

    if (action === 'toggle-add') {
      showAdd = !showAdd;
      render();
      return;
    }
    if (action === 'export-json') {
      downloadLocalFile(
        'studio-board.json',
        JSON.stringify({cards:cardsWithDrafts()},null,2),
        'application/json'
      );
      return;
    }
    if (action === 'export-md') {
      downloadLocalFile(
        'studio-board.md',
        exportBoardMarkdown({cards:cardsWithDrafts()}),
        'text/markdown'
      );
      return;
    }
    if (action==='pin-margin') {
      const item=snapshot.items.find(i=>i.id===btn.dataset.itemId);
      if(item) await runAction({action:'pin',kind:item.kind==='research_reply'?'research_reply':'question',title:item.kind.replaceAll('_',' '),body:item.text,lane:'Inbox'});
      return;
    }
    if (action === 'source' && card?.sourceRef && onSource) {
      onSource(card.sourceRef);
      return;
    }
    if (action === 'open-draft' && btn.dataset.draftId && onDraft) {
      onDraft(btn.dataset.draftId);
      return;
    }
    if (action === 'edit' && card) {
      editingId = editingId === card.id ? null : card.id;
      render();
      return;
    }
    if (action === 'cancel-edit') {
      editingId = null;
      render();
      return;
    }
    if (action === 'promote' && card) {
      const res = await runAction({ action: 'promote', id: card.id });
      if (res?.draft?.id && onDraft) {
        onDraft(res.draft.id);
      }
      return;
    }
    if ((action === 'move-up' || action === 'move-down') && card) {
      const lane = card.lane || 'Inbox';
      const list = cardsInLane(cards, lane);
      const idx = list.findIndex((c) => c.id === card.id);
      const targetIdx = action === 'move-up' ? idx - 1 : idx + 1;
      if (targetIdx >= 0 && targetIdx < list.length) {
        await runAction({ action: 'moveCard', id: card.id, lane, position: targetIdx });
      }
    }
  });

  root.addEventListener('change', async (e) => {
    const select = e.target.closest('[data-board-move-lane]');
    if (!select) return;
    const id = select.dataset.boardMoveLane;
    const lane = select.value;
    const list = cardsInLane(snapshot?.cards ?? [], lane);
    await runAction({ action: 'moveCard', id, lane, position: list.length });
  });

  root.addEventListener('submit', async (e) => {
    const addForm = e.target.closest('[data-board-add-form]');
    if (addForm) {
      e.preventDefault();
      const fd = new FormData(addForm);
      const kind = String(fd.get('kind') || 'quote');
      const payload = {
        action: 'pin',
        kind,
        lane: String(fd.get('lane') || 'Inbox'),
        title: String(fd.get('title') || '').trim(),
        body: String(fd.get('body') || ''),
        tags: parseTags(fd.get('tags')),
      };
      if (kind === 'figure') {
        payload.status = String(fd.get('status') || 'idea');
      }
      showAdd = false;
      await runAction(payload);
      return;
    }

    const editForm = e.target.closest('[data-board-edit-form]');
    if (editForm) {
      e.preventDefault();
      const id = editForm.dataset.boardEditForm;
      const fd = new FormData(editForm);
      const card = (snapshot?.cards ?? []).find((c) => c.id === id);
      const payload = {
        action: 'updateCard',
        id,
        ...(fd.has('title') ? {title:String(fd.get('title') || '').trim(),body:String(fd.get('body') || '')}:{}),
        tags: parseTags(fd.get('tags')),
      };
      if (card?.kind === 'figure') {
        payload.status = String(fd.get('status') || 'idea');
      }
      editingId = null;
      await runAction(payload);
    }
  });

  root.addEventListener('dragstart', (e) => {
    const cardEl = e.target.closest('[data-testid="board-card"]');
    if (!cardEl) return;
    dragCardId = cardEl.dataset.cardId;
    cardEl.classList.add('board-card-dragging');
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', dragCardId);
    }
  });

  root.addEventListener('dragend', () => {
    dragCardId = null;
    root
      .querySelectorAll('.board-card-dragging, .board-drop-active')
      .forEach((el) => {
        el.classList.remove('board-card-dragging', 'board-drop-active');
      });
  });

  root.addEventListener('dragover', (e) => {
    const laneEl = e.target.closest('[data-testid="board-lane"]');
    if (!laneEl) return;
    const hasQuote = e.dataTransfer?.types?.includes(QUOTE_MIME);
    if (dragCardId || hasQuote) {
      e.preventDefault();
      laneEl.classList.add('board-drop-active');
    }
  });

  root.addEventListener('dragleave', (e) => {
    const laneEl = e.target.closest('[data-testid="board-lane"]');
    if (laneEl && !laneEl.contains(e.relatedTarget)) {
      laneEl.classList.remove('board-drop-active');
    }
  });

  root.addEventListener('drop', async (e) => {
    const laneEl = e.target.closest('[data-testid="board-lane"]');
    if (!laneEl) return;
    laneEl.classList.remove('board-drop-active');
    const lane = laneEl.dataset.lane || 'Inbox';

    const rawQuote = e.dataTransfer?.getData(QUOTE_MIME);
    if (rawQuote) {
      e.preventDefault();
      try {
        const sourceRef = JSON.parse(rawQuote);
        if (sourceRef && typeof sourceRef === 'object') {
          await runAction({
            action: 'pin',
            kind: 'quote',
            title: sourceRef.title || 'Pinned Quote',
            body: sourceRef.quote || '',
            sourceRef,
            lane,
          });
        }
      } catch {
        // Ignore malformed external drag payload
      }
      return;
    }

    if (dragCardId) {
      e.preventDefault();
      const id = dragCardId;
      dragCardId = null;
      const targetCard = e.target.closest('[data-testid="board-card"]');
      const list = cardsInLane(snapshot?.cards ?? [], lane).filter(c=>c.id!==id);
      let position = list.length;
      if (targetCard && targetCard.dataset.cardId !== id) {
        const idx = list.findIndex((c) => c.id === targetCard.dataset.cardId);
        if (idx >= 0) position = idx;
      }
      await runAction({ action: 'moveCard', id, lane, position });
    }
  });

  render();
  return { refresh };
}
