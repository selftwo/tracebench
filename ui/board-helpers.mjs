const DEFAULT_LANES = ['Inbox', 'Developing', 'Ready'];
const SAFE_SVG_TAGS = new Set(['svg', 'g', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'path', 'text', 'tspan']);
const SAFE_SVG_ATTRS = new Set(['viewbox', 'width', 'height', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'd', 'points', 'fill', 'stroke', 'stroke-width', 'stroke-dasharray', 'opacity', 'font-size', 'text-anchor', 'transform', 'dominant-baseline', 'font-family']);

export function sanitizeSvg(raw) {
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

export function getLanes(cards) {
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

export function cardsInLane(cards, lane) {
  return cards
    .filter((c) => (c.lane || 'Inbox') === lane)
    .sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0));
}

export function defaultCardPos(card, lanes, allCards) {
  if (Number.isFinite(card.x) && Number.isFinite(card.y)) return { x: card.x, y: card.y };
  const lane = card.lane || 'Inbox';
  const laneIdx = Math.max(0, lanes.indexOf(lane));
  const list = cardsInLane(allCards, lane);
  const idx = Math.max(0, list.findIndex((c) => c.id === card.id));
  return { x: 28 + laneIdx * 320, y: 28 + idx * 235 };
}

export function downloadLocalFile(filename, content, mimeType) {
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

export function exportBoardMarkdown(snapshot) {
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
