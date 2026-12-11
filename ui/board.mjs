const DEFAULT_LANES = ['Inbox', 'Developing', 'Ready'];
const PIN_KINDS = ['quote', 'figure', 'question', 'research_reply'];
const FIGURE_STATUSES = ['idea', 'sketched', 'final'];
const QUOTE_MIME = 'application/x-tracebench-quote';
const ELF_NAMES = {
  trimmer: '✂ The Trimmer',
  first_reader: '◎ The First Reader',
  devils_advocate: "⚡ Devil's Advocate",
  fact_checker: '✓ The Fact-Checker',
  architect: '◫ The Architect',
};
const SAFE_SVG_TAGS = new Set(['svg', 'g', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'path', 'text', 'tspan']);
const SAFE_SVG_ATTRS = new Set(['viewbox', 'width', 'height', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'd', 'points', 'fill', 'stroke', 'stroke-width', 'stroke-dasharray', 'opacity', 'font-size', 'text-anchor', 'transform', 'dominant-baseline', 'font-family']);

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

function sanitizeSvg(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!/^<svg[\s>]/i.test(trimmed) || typeof DOMParser === 'undefined') return null;
  try {
    const parsed = new DOMParser().parseFromString(trimmed, 'image/svg+xml');
    const svg = parsed.documentElement;
    if (!svg || svg.tagName.toLowerCase() !== 'svg' || parsed.querySelector('parsererror')) return null;
    const cleanNode = (node) => {
      if (node.nodeType === 3) return document.createTextNode(node.textContent || '');
      if (node.nodeType !== 1) return null;
      const tag = node.tagName.toLowerCase();
      if (!SAFE_SVG_TAGS.has(tag)) return null;
      const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
      for (const attr of node.attributes) {
        const name = attr.name.toLowerCase();
        if (SAFE_SVG_ATTRS.has(name) && !/url\s*\(|javascript:/i.test(attr.value)) {
          el.setAttribute(attr.name, attr.value);
        }
      }
      for (const child of node.childNodes) {
        const cleaned = cleanNode(child);
        if (cleaned) el.appendChild(cleaned);
      }
      return el;
    };
    const safe = cleanNode(svg);
    if (!safe) return null;
    if (!safe.getAttribute('viewBox') && !safe.getAttribute('width')) safe.setAttribute('viewBox', '0 0 240 120');
    return safe.outerHTML;
  } catch {
    return null;
  }
}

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

function defaultCardPos(card, lanes, allCards) {
  if (Number.isFinite(card.x) && Number.isFinite(card.y)) return { x: card.x, y: card.y };
  const lane = card.lane || 'Inbox';
  const laneIdx = Math.max(0, lanes.indexOf(lane));
  const list = cardsInLane(allCards, lane);
  const idx = Math.max(0, list.findIndex((c) => c.id === card.id));
  return { x: 28 + laneIdx * 320, y: 28 + idx * 235 };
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
      if (card.sketch) lines.push('', '```', card.sketch, '```');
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
  const selectedIds = new Set();

  let savedLocalMode = null;
  try { savedLocalMode = localStorage.getItem('tracebench.boardMode'); } catch {}
  let boardMode = snapshot.prefs?.boardMode || (savedLocalMode === 'canvas' ? 'canvas' : 'lanes');
  let panX = 0;
  let panY = 0;
  let pointerOp = null;

  const cardsWithDrafts = () => (snapshot.cards ?? []).map((card) => {
    if (!['prose', 'ramble', 'reflection'].includes(card.kind)) return card;
    const draft = (snapshot.drafts ?? []).find((d) => d.id === card.draftId);
    return draft ? { ...card, title: draft.title, kind: draft.kind, body: draft.text } : card;
  });

  const refresh = async () => {
    snapshot = await get();
    const presentIds = new Set((snapshot.cards ?? []).map((c) => c.id));
    for (const id of [...selectedIds]) if (!presentIds.has(id)) selectedIds.delete(id);
    if (snapshot.prefs?.boardMode) boardMode = snapshot.prefs.boardMode;
    render();
  };

  const runAction = async (input) => {
    try {
      const result = await act(input);
      status = 'Saved locally.';
      await refresh();
      return result;
    } catch (error) {
      status = error.message;
      render();
      return null;
    }
  };

  function renderFigureVisual(card) {
    if (card.kind !== 'figure') return '';
    const stage = FIGURE_STATUSES.includes(card.status) ? card.status : 'idea';
    const nextStage = FIGURE_STATUSES[(FIGURE_STATUSES.indexOf(stage) + 1) % FIGURE_STATUSES.length];
    const safeSvg = card.sketch ? sanitizeSvg(card.sketch) : null;
    const visual = safeSvg
      ? `<div class="board-figure-svg">${safeSvg}</div>`
      : card.sketch
        ? `<pre class="board-figure-ascii">${esc(card.sketch)}</pre>`
        : `<div class="board-figure-placeholder">Figure · ${esc(stage)} — edit to add ASCII or SVG sketch</div>`;
    return `<div class="board-figure-frame" data-figure-stage="${esc(stage)}">
      <div class="board-figure-stages" role="group" aria-label="Figure lifecycle">
        ${FIGURE_STATUSES.map((s) => `<button type="button" class="board-stage-step${s === stage ? ' is-current' : ''}" data-board-action="figure-stage" data-card-id="${esc(card.id)}" data-stage="${s}">${esc(s)}</button>`).join('<span class="board-stage-arrow" aria-hidden="true">→</span>')}
        <button type="button" class="board-stage-next" data-board-action="figure-stage" data-card-id="${esc(card.id)}" data-stage="${nextStage}" title="Advance stage">Next</button>
      </div>
      ${visual}
    </div>`;
  }

  function renderCard(card, lanes, index, laneCount, { canvasPos = null } = {}) {
    const isEditing = editingId === card.id;
    const isDraft = ['prose', 'ramble', 'reflection'].includes(card.kind);
    const isSelected = selectedIds.has(card.id);
    const agentCls = isAgentCard(card) ? ' board-card-agent' : '';
    const figureCls = card.kind === 'figure' ? ' board-card-figure' : '';
    const selectedCls = isSelected ? ' board-card-selected' : '';
    const canvasCls = canvasPos ? ' board-canvas-card' : '';
    const styleAttr = canvasPos ? ` style="left:${canvasPos.x}px;top:${canvasPos.y}px;"` : '';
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
          <label>Body / Caption<textarea name="body" rows="3">${esc(card.body)}</textarea></label>`}
          ${card.kind === 'figure' ? `<label>ASCII or SVG sketch<textarea name="sketch" rows="4" placeholder="[Reader] --> [Margin] --> [Board]">${esc(card.sketch || '')}</textarea></label>` : ''}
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

    return `<article class="board-card${agentCls}${figureCls}${selectedCls}${canvasCls}" draggable="${canvasPos ? 'false' : 'true'}" data-testid="board-card" data-card-id="${esc(card.id)}"${styleAttr}>
      <div class="board-card-head" data-canvas-handle="${canvasPos ? esc(card.id) : ''}">
        <label class="board-card-select" title="Select for Weave Selected → New Draft">
          <input type="checkbox" data-board-select="${esc(card.id)}" aria-label="Select ${esc(card.title || 'Untitled')}" ${isSelected ? 'checked' : ''}>
        </label>
        <h4 class="board-card-title">${esc(card.title || 'Untitled')}</h4>
        <div class="board-card-badges">
          <span class="board-kind-pill kind-${esc(card.kind)}">${esc(card.kind)}</span>
          ${figureStatus}
        </div>
      </div>
      ${renderFigureVisual(card)}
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
          ${canvasPos ? `<span class="board-coord-badge">${Math.round(canvasPos.x)}, ${Math.round(canvasPos.y)}</span>` : `
          <button type="button" aria-label="Move up" data-board-action="move-up" data-card-id="${esc(card.id)}" ${index <= 0 ? 'disabled' : ''}>↑</button>
          <button type="button" aria-label="Move down" data-board-action="move-down" data-card-id="${esc(card.id)}" ${index >= laneCount - 1 ? 'disabled' : ''}>↓</button>`}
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

  function renderAgentMargin() {
    const marginItems = (snapshot.items ?? []).filter((i) =>
      ['research_reply', 'question_card', 'margin_card'].includes(i.kind)
    );
    if (!marginItems.length) return '';
    return `<section class="board-lane board-agent-inbox" data-testid="board-agent-margin">
      <header class="board-lane-head">
        <h3>From the agent margin</h3>
        <span class="board-lane-count">${marginItems.length}</span>
      </header>
      <div class="board-lane-list">
        ${marginItems.map((i) => `<article class="board-card board-card-agent" data-margin-item-id="${esc(i.id)}">
          <div class="board-card-head">
            <strong>${esc(i.elf && ELF_NAMES[i.elf] ? `${ELF_NAMES[i.elf]} · ` : '')}${esc(i.kind.replaceAll('_', ' '))}</strong>
          </div>
          <p class="board-card-body">${esc(i.text)}</p>
          ${i.quoteRef ? `<small class="muted">Ref: ${esc(i.quoteRef)}</small>` : ''}
          <div class="board-card-actions">
            <button type="button" data-board-action="pin-margin" data-item-id="${esc(i.id)}">Pin copy to board</button>
          </div>
        </article>`).join('')}
      </div>
    </section>`;
  }

  function render() {
    const cards = cardsWithDrafts();
    const lanes = getLanes(cards);
    const selCount = selectedIds.size;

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
            <label>Body / Caption<textarea name="body" rows="3" placeholder="Quote, question, or figure caption"></textarea></label>
            <label>Figure Sketch (optional ASCII or SVG)<textarea name="sketch" rows="3" placeholder="[Source] -> [Quote] -> [Draft]"></textarea></label>
          </div>
          <div class="board-add-footer">
            <button type="button" data-board-action="toggle-add">Cancel</button>
            <button type="submit" class="primary">Pin Card</button>
          </div>
        </form>`
      : '';

    const mainSurface = boardMode === 'canvas'
      ? `<div class="board-canvas-wrap">
          <div class="board-canvas-bar">
            <span class="muted">Drag cards to arrange · drag background to pan · check 2+ cards to weave into a clean draft</span>
            <div class="board-canvas-controls">
              <span class="board-coord-badge" data-canvas-pan-label>Pan: ${Math.round(panX)}, ${Math.round(panY)}</span>
              <button type="button" data-board-action="reset-view" data-testid="board-reset-view">Reset View</button>
            </div>
          </div>
          <div class="board-canvas-viewport" data-testid="board-canvas" data-board-canvas>
            <div class="board-canvas-stage" data-board-stage style="transform:translate(${panX}px,${panY}px);">
              ${cards.length
                ? cards.map((c, idx) => renderCard(c, lanes, idx, cards.length, { canvasPos: defaultCardPos(c, lanes, cards) })).join('')
                : '<div class="board-canvas-empty">Pin a quote, note, or figure card to arrange it spatially here.</div>'}
            </div>
          </div>
        </div>`
      : `<div class="board-lanes">${lanes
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
          .join('')}</div>`;

    root.innerHTML = `<div class="board-shell" data-testid="studio-board" data-board-mode="${esc(boardMode)}">
      <div class="board-toolbar">
        <div class="board-toolbar-title">
          <h2>Studio Board</h2>
          <span class="badge">${cards.length} cards</span>
          <div class="board-mode-toggle" role="group" aria-label="Board view mode">
            <button type="button" data-board-action="set-mode" data-mode="lanes" data-testid="board-mode-lanes" aria-pressed="${boardMode === 'lanes'}">Lanes</button>
            <button type="button" data-board-action="set-mode" data-mode="canvas" data-testid="board-mode-canvas" aria-pressed="${boardMode === 'canvas'}">Spatial Canvas</button>
          </div>
        </div>
        <div class="board-toolbar-actions">
          <button type="button" class="${selCount >= 2 ? 'primary' : ''}" data-testid="board-weave" data-board-action="weave-draft" ${selCount < 2 ? 'disabled' : ''} title="Creates a clean draft with selected cards as pinned margin clips (zero ghostwritten prose)">
            Weave Selected → New Draft${selCount ? ` (${selCount})` : ''}
          </button>
          ${selCount ? `<button type="button" data-board-action="clear-selection">Clear (${selCount})</button>` : ''}
          <button type="button" class="primary" data-testid="board-add" data-board-action="toggle-add">
            ${showAdd ? 'Close' : '+ Pin Card'}
          </button>
          <button type="button" data-board-action="export-md">Export MD</button>
          <button type="button" data-board-action="export-json">Export JSON</button>
        </div>
      </div>
      <p class="board-status-message" role="status">${esc(status)}</p>
      ${addPanel}
      ${mainSurface}
      ${renderAgentMargin()}
    </div>`;
  }

  // Pointer drag-and-drop & canvas pan in Spatial Canvas mode
  root.addEventListener('pointerdown', (e) => {
    if (boardMode !== 'canvas' || e.button !== 0) return;
    const interactive = e.target.closest('button,input,select,textarea,label,a,form');
    if (interactive) return;
    const cardEl = e.target.closest('.board-canvas-card');
    if (cardEl) {
      const id = cardEl.dataset.cardId;
      const cards = cardsWithDrafts();
      const lanes = getLanes(cards);
      const card = cards.find((c) => c.id === id);
      if (!card) return;
      const startPos = defaultCardPos(card, lanes, cards);
      pointerOp = { type: 'card', id, cardEl, startClientX: e.clientX, startClientY: e.clientY, startX: startPos.x, startY: startPos.y, x: startPos.x, y: startPos.y, moved: false };
      cardEl.classList.add('board-card-dragging');
      cardEl.setPointerCapture?.(e.pointerId);
      return;
    }
    const viewport = e.target.closest('[data-board-canvas]');
    if (viewport) {
      pointerOp = { type: 'pan', viewport, startClientX: e.clientX, startClientY: e.clientY, startPanX: panX, startPanY: panY };
      viewport.classList.add('is-panning');
      viewport.setPointerCapture?.(e.pointerId);
    }
  });

  root.addEventListener('pointermove', (e) => {
    if (!pointerOp) return;
    const dx = e.clientX - pointerOp.startClientX;
    const dy = e.clientY - pointerOp.startClientY;
    if (pointerOp.type === 'card') {
      if (Math.abs(dx) > 2 || Math.abs(dy) > 2) pointerOp.moved = true;
      pointerOp.x = Math.max(0, Math.round(pointerOp.startX + dx));
      pointerOp.y = Math.max(0, Math.round(pointerOp.startY + dy));
      pointerOp.cardEl.style.left = `${pointerOp.x}px`;
      pointerOp.cardEl.style.top = `${pointerOp.y}px`;
    } else if (pointerOp.type === 'pan') {
      panX = Math.round(pointerOp.startPanX + dx);
      panY = Math.round(pointerOp.startPanY + dy);
      const stage = root.querySelector('[data-board-stage]');
      if (stage) stage.style.transform = `translate(${panX}px,${panY}px)`;
      const label = root.querySelector('[data-canvas-pan-label]');
      if (label) label.textContent = `Pan: ${panX}, ${panY}`;
    }
  });

  const finishPointer = async () => {
    if (!pointerOp) return;
    const op = pointerOp;
    pointerOp = null;
    if (op.type === 'card') {
      op.cardEl.classList.remove('board-card-dragging');
      if (op.moved) {
        await runAction({ action: 'positionCard', id: op.id, x: op.x, y: op.y });
      }
    } else if (op.type === 'pan') {
      op.viewport.classList.remove('is-panning');
    }
  };
  root.addEventListener('pointerup', finishPointer);
  root.addEventListener('pointercancel', finishPointer);

  root.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-board-action]');
    if (!btn) return;
    const action = btn.dataset.boardAction;
    const cardId = btn.dataset.cardId;
    const cards = snapshot?.cards ?? [];
    const card = cards.find((c) => c.id === cardId);

    if (action === 'set-mode') {
      const nextMode = btn.dataset.mode === 'canvas' ? 'canvas' : 'lanes';
      boardMode = nextMode;
      try { localStorage.setItem('tracebench.boardMode', nextMode); } catch {}
      render();
      await runAction({ action: 'setPref', key: 'boardMode', value: nextMode });
      return;
    }
    if (action === 'reset-view') {
      panX = 0;
      panY = 0;
      render();
      return;
    }
    if (action === 'clear-selection') {
      selectedIds.clear();
      render();
      return;
    }
    if (action === 'weave-draft') {
      if (selectedIds.size < 2) return;
      const res = await runAction({ action: 'weaveDraft', cardIds: [...selectedIds] });
      if (res?.draft?.id) {
        selectedIds.clear();
        status = `Woven ${res.pins?.length ?? 0} reference clips into a clean new draft.`;
        render();
        if (onDraft) onDraft(res.draft.id);
      }
      return;
    }
    if (action === 'figure-stage' && card) {
      const stage = btn.dataset.stage;
      if (FIGURE_STATUSES.includes(stage) && stage !== card.status) {
        await runAction({ action: 'updateCard', id: card.id, status: stage });
      }
      return;
    }
    if (action === 'toggle-add') {
      showAdd = !showAdd;
      render();
      return;
    }
    if (action === 'export-json') {
      downloadLocalFile(
        'studio-board.json',
        JSON.stringify({ cards: cardsWithDrafts() }, null, 2),
        'application/json'
      );
      return;
    }
    if (action === 'export-md') {
      downloadLocalFile(
        'studio-board.md',
        exportBoardMarkdown({ cards: cardsWithDrafts() }),
        'text/markdown'
      );
      return;
    }
    if (action === 'pin-margin') {
      const item = snapshot.items.find((i) => i.id === btn.dataset.itemId);
      if (item) {
        const title = item.elf && ELF_NAMES[item.elf]
          ? `${ELF_NAMES[item.elf]} · ${item.kind.replaceAll('_', ' ')}`
          : item.kind.replaceAll('_', ' ');
        await runAction({
          action: 'pin',
          kind: item.kind === 'research_reply' ? 'research_reply' : 'question',
          title,
          body: item.text,
          lane: 'Inbox',
        });
      }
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
    const box = e.target.closest('[data-board-select]');
    if (box) {
      const id = box.dataset.boardSelect;
      if (box.checked) selectedIds.add(id);
      else selectedIds.delete(id);
      render();
      return;
    }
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
      const sketch = String(fd.get('sketch') || '').trim();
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
        if (sketch) payload.sketch = sketch;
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
        ...(fd.has('title') ? { title: String(fd.get('title') || '').trim(), body: String(fd.get('body') || '') } : {}),
        tags: parseTags(fd.get('tags')),
      };
      if (card?.kind === 'figure') {
        payload.status = String(fd.get('status') || 'idea');
        if (fd.has('sketch')) payload.sketch = String(fd.get('sketch') || '');
      }
      editingId = null;
      await runAction(payload);
    }
  });

  root.addEventListener('dragstart', (e) => {
    if (boardMode === 'canvas') return;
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
      const list = cardsInLane(snapshot?.cards ?? [], lane).filter((c) => c.id !== id);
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
