/** Local pattern hints, not a grammar judgement. Offsets use JavaScript UTF-16 indices. */
export function detectEditorial(text) {
  if (typeof text !== 'string') throw new TypeError('Editorial text must be a string.');
  const candidates = [];
  const add = (match, color, rule, message, replacement = null, extra = {}) => {
    const start = match.index, quote = match[0];
    candidates.push({ id: `${rule}:${start}:${quote}`, color, rule, message, start,
      end: start + quote.length, quote, replacement, ...extra });
  };
  for (const m of text.matchAll(/\(\(\s*ask\s*:\s*([\s\S]*?)\)\)/gi)) {
    add(m, 'amber', 'research', 'Research question — queue only when you ask.', null, { prompt: m[1].trim() });
  }
  for (const m of text.matchAll(/\b([A-Za-z]+)([ \t]+)\1\b/gi)) {
    add(m, 'red', 'repetition', 'Repeated word. Intentional repetition is fine to keep.', m[1]);
  }
  const typos = { teh: 'the', recieve: 'receive', seperate: 'separate', definately: 'definitely', occured: 'occurred' };
  for (const m of text.matchAll(/\b(?:teh|recieve|seperate|definately|occured)\b/gi)) {
    let replacement = typos[m[0].toLowerCase()];
    if (m[0] === m[0].toUpperCase()) replacement = replacement.toUpperCase();
    else if (/^[A-Z]/.test(m[0])) replacement = replacement[0].toUpperCase() + replacement.slice(1);
    add(m, 'red', 'spelling-pattern', 'Matches a common typo pattern; check names and intent.', replacement);
  }
  for (const m of text.matchAll(/[ \t]+[,;:!?]/g)) add(m, 'red', 'punctuation-space', 'Space before punctuation.', m[0].trimStart());
  for (const m of text.matchAll(/[,;]{2,}/g)) add(m, 'red', 'punctuation-repeat', 'Repeated punctuation; check intent.', m[0][0]);
  const phrases = new Map([
    ['in order to', 'to'], ['due to the fact that', 'because'], ['at this point in time', 'now'],
    ['for the purpose of', 'for'], ['it is important to note that', ''], ['basically', ''], ['actually', ''], ['very', ''],
  ]);
  for (const m of text.matchAll(/\b(?:in order to|due to the fact that|at this point in time|for the purpose of|it is important to note that|basically|actually|very)\b/gi)) {
    add(m, 'blue', 'phrasing', 'Optional shorter wording — not a correction.', phrases.get(m[0].toLowerCase()));
  }
  // Research markers take precedence. A preview never nests or drops canonical text.
  const priority = { amber: 0, red: 1, blue: 2 };
  const chosen = [];
  for (const candidate of candidates.sort((a, b) => priority[a.color] - priority[b.color] || a.start - b.start || b.end - a.end)) {
    if (!chosen.some(other => candidate.start < other.end && candidate.end > other.start)) chosen.push(candidate);
  }
  return chosen.sort((a, b) => a.start - b.start);
}

export function proposalIsCurrent(text, revision, proposal) {
  return proposal.baseRevision === revision && Number.isInteger(proposal.start) && Number.isInteger(proposal.end)
    && proposal.start >= 0 && proposal.end >= proposal.start && proposal.end <= text.length
    && typeof proposal.quote === 'string' && text.slice(proposal.start, proposal.end) === proposal.quote;
}

/** Testable mirror of the UI's preflight; the server must check these conditions again. */
export function applyEditorialSuggestion(text, revision, proposal) {
  if (!proposalIsCurrent(text, revision, proposal)) throw new Error('Stale suggestion: the draft or quoted passage changed.');
  if (typeof proposal.replacement !== 'string') throw new TypeError('An exact replacement is required.');
  return text.slice(0, proposal.start) + proposal.replacement + text.slice(proposal.end);
}

/** Partition text for a safe textContent-based preview, preserving every character. */
export function editorialSegments(text, hints = detectEditorial(text)) {
  let offset = 0;
  const segments = [];
  for (const hint of hints) {
    if (hint.start < offset || text.slice(hint.start, hint.end) !== hint.quote) throw new Error('Invalid editorial offsets.');
    if (hint.start > offset) segments.push({ text: text.slice(offset, hint.start) });
    segments.push({ text: hint.quote, hint });
    offset = hint.end;
  }
  if (offset < text.length) segments.push({ text: text.slice(offset) });
  return segments;
}
