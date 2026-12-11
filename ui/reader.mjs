const readers = new WeakMap();
const citationPattern = /\[(?:T\d+|[MC]\d+(?:[–-]\d+)?)\]/g;
const blockSelector = 'h1,h2,h3,h4,h5,h6,p,li,table,pre,blockquote,hr';

function hash(text) {
  let value = 2166136261;
  for (let i = 0; i < text.length; i++) value = Math.imul(value ^ text.charCodeAt(i), 16777619);
  return (value >>> 0).toString(36);
}

function reveal(root, element) {
  const section = element.closest('[data-reader-section]');
  if (section && root.contains(section)) {
    section.dataset.expanded = 'true';
    section.querySelector(':scope > .reader-section-toggle')?.setAttribute('aria-expanded', 'true');
  }
}

function activate(root, element, scroll = true) {
  const state = readers.get(root);
  if (!state || !element) return null;
  state.active?.removeAttribute('data-review-active');
  state.active = element;
  element.dataset.reviewActive = 'true';
  reveal(root, element);
  if (scroll) {
    element.focus({ preventScroll: true });
    const top = root.scrollTop + element.getBoundingClientRect().top - root.getBoundingClientRect().top - root.clientTop - 16;
    root.scrollTo({ top: Math.max(0, top), behavior: 'instant' });
  }
  return element;
}

function enhanceCitations(root) {
  const document = root.ownerDocument;
  const walker = document.createTreeWalker(root, 4);
  const parts = [];
  let node, offset = 0;
  while ((node = walker.nextNode())) {
    parts.push({ node, start: offset, end: offset + node.length });
    offset += node.length;
  }
  const text = root.textContent;
  for (const match of [...text.matchAll(citationPattern)].reverse()) {
    const start = match.index, end = start + match[0].length;
    const included = parts.filter(part => part.end > start && part.start < end);
    if (!included.length || included.some(part => part.node.parentElement.closest('a,button,input,textarea,select,code,pre,script,style,[contenteditable]'))) continue;
    const first = included[0], last = included.at(-1);
    const range = document.createRange();
    range.setStart(first.node, start - first.start);
    range.setEnd(last.node, end - last.start);
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'reader-evidence';
    chip.dataset.evidence = match[0];
    chip.setAttribute('aria-label', `Inspect evidence ${match[0]}`);
    chip.append(range.extractContents());
    range.insertNode(chip);
  }
}

/** Enhance passive rendered HTML without changing its textContent. Returns root.
 * Call again after replacing root contents; repeated calls on unchanged HTML are safe.
 * onEvidence receives the exact bracketed citation, not an inferred URL or ID.
 */
export function prepareReader(root, { density = 'full', onEvidence } = {}) {
  if (!root?.ownerDocument) throw new TypeError('A reader root element is required.');
  if (!['full', 'scan'].includes(density)) throw new RangeError('Reader density must be full or scan.');
  let state = readers.get(root);
  if (!state) {
    state = { active: null, blocks: [], onEvidence };
    readers.set(root, state);
    root.addEventListener('click', event => {
      const target = event.target.closest?.('button,[data-review-block]');
      if (!target || !root.contains(target)) return;
      if (target.matches('.section-receipt')) return;
      if (target.matches('.reader-section-toggle')) {
        const section = target.parentElement;
        const expanded = section.dataset.expanded !== 'true';
        section.dataset.expanded = String(expanded);
        target.setAttribute('aria-expanded', String(expanded));
      } else if (target.matches('.reader-evidence')) {
        state.onEvidence?.(target.dataset.evidence);
      } else if (target.hasAttribute('data-review-block')) activate(root, target, false);
    });
    root.addEventListener('focusin', event => {
      const block = event.target.closest?.('[data-review-block]');
      if (block && root.contains(block)) activate(root, block, false);
    });
  }
  state.onEvidence = onEvidence;
  root.classList.add('reader-enhanced');
  if (!root.querySelector(':scope > [data-reader-section]')) {
    const sourceKey = hash(root.textContent);
    const nodes = [...root.childNodes];
    let section;
    let index = 0;
    for (const node of nodes) {
      if (!section || node.nodeType === 1 && node.matches('h2,h3')) {
        section = root.ownerDocument.createElement('section');
        section.dataset.readerSection = String(index++);
        section.dataset.expanded = 'false';
        root.insertBefore(section, node);
      }
      section.append(node);
    }
    for (const section of root.querySelectorAll(':scope > [data-reader-section]')) {
      const heading = section.querySelector(':scope > h1,:scope > h2,:scope > h3');
      const lead = [...section.children].find(element => element.matches('p') && element.textContent.trim().length >= 24);
      if (lead) lead.classList.add('reader-lead');
      for (const table of section.querySelectorAll(':scope > table')) table.classList.add('reader-scan-evidence');
      const button = root.ownerDocument.createElement('button');
      button.type = 'button';
      button.className = 'reader-section-toggle';
      button.setAttribute('aria-label', `Toggle full text: ${heading?.textContent.trim() || 'Opening section'}`);
      button.setAttribute('aria-expanded', 'false');
      section.append(button);
    }
    const candidates = [...root.querySelectorAll(blockSelector)].filter(element => {
      const parentBlock = element.parentElement.closest(blockSelector);
      return !parentBlock || !root.contains(parentBlock) || parentBlock === root;
    });
    candidates.forEach((block, index) => {
      const key = `review-${sourceKey}-${index}-${hash(block.textContent)}`;
      block.dataset.reviewBlock = key;
      if (!block.id) {
        let id = key, suffix = 1;
        while (root.ownerDocument.getElementById(id)) id = `${key}-${suffix++}`;
        block.id = id;
      }
      if (!block.hasAttribute('tabindex')) block.tabIndex = -1;
    });
    enhanceCitations(root);
  }
  state.blocks = [...root.querySelectorAll('[data-review-block]')];
  if (!state.blocks.includes(state.active)) state.active = null;
  setDensity(root, density);
  return root;
}

/** Change visibility only; section expansion choices survive density changes. */
export function setDensity(root, density) {
  if (!['full', 'scan'].includes(density)) throw new RangeError('Reader density must be full or scan.');
  root.dataset.density = density;
  return root;
}

export function restoreBlock(root,id) {
  const state=readers.get(root);
  const block=state?.blocks.find(el=>el.id===id);
  if (!block) return null;
  activate(root,block,false);
  block.focus({preventScroll:true});
  return block;
}

/** Return the active source block, or null before a click, focus, or move. */
export function activeBlock(root) {
  const state = readers.get(root);
  return state && root.contains(state.active) ? state.active : null;
}

/** Move by a signed block count (including Scan-hidden blocks); clamp at ends. */
export function moveBlock(root, delta) {
  const state = readers.get(root);
  if (!state?.blocks.length || !Number.isFinite(delta)) return null;
  const current = state.blocks.indexOf(activeBlock(root));
  const index = current < 0 ? (delta < 0 ? state.blocks.length - 1 : 0) : Math.max(0, Math.min(state.blocks.length - 1, current + Math.trunc(delta)));
  return activate(root, state.blocks[index]);
}

/** Find a heading by case-insensitive substring, RegExp, or (heading) predicate.
 * Reveals its section, activates the heading block, and scrolls only root.
 */
export function locateHeading(root, match) {
  const heading = [...root.querySelectorAll('h1,h2,h3,h4,h5,h6')].find(element => {
    if (typeof match === 'function') return match(element);
    if (match instanceof RegExp) return new RegExp(match.source, match.flags).test(element.textContent);
    return typeof match === 'string' && element.textContent.toLowerCase().includes(match.toLowerCase());
  });
  if (!heading) return null;
  activate(root, heading.closest('[data-review-block]') || heading);
  return heading;
}
