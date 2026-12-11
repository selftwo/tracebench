/** Local pattern hints, not a grammar judgement. Offsets use JavaScript UTF-16 indices. */
export function detectEditorial(text, { extended = false } = {}) {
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
  const typos = {
    teh: 'the', recieve: 'receive', seperate: 'separate', definately: 'definitely', occured: 'occurred',
    ...(extended ? { untill: 'until', wierd: 'weird', acheive: 'achieve', accomodate: 'accommodate', becuase: 'because', thier: 'their' } : {}),
  };
  const typoPattern = new RegExp(`\\b(?:${Object.keys(typos).join('|')})\\b`, 'gi');
  for (const m of text.matchAll(typoPattern)) {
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
  if (extended) {
    for (const m of text.matchAll(/\b(?:sort of|kind of|you know|I mean|I think maybe|just like)\b/gi)) {
      add(m, 'blue', 'ramble-hedge', 'Spoken hedge — trim if tightening for readers, or keep your voice.', '');
    }
    for (const m of text.matchAll(/[^.!?\n]+[.!?]?/g)) {
      const sentence = m[0].trim();
      const words = sentence.split(/\s+/).filter(Boolean);
      if (words.length >= 38) {
        const leading = m[0].length - m[0].trimStart().length;
        const tailMatch = /(?:\S+\s+){0,5}\S+[.!?]?$/.exec(sentence);
        const tail = tailMatch ? tailMatch[0] : sentence;
        const start = m.index + leading + (tailMatch ? tailMatch.index : 0);
        candidates.push({
          id: `run-on:${start}:${tail.slice(0, 24)}`,
          color: 'blue',
          rule: 'run-on',
          message: `Long run-on sentence (${words.length} words) — consider splitting into two beats.`,
          start,
          end: start + tail.length,
          quote: tail,
          replacement: null,
        });
      }
    }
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

/** Word-level revision diff (Initial vs. Now). Preserves exact whitespace and never mutates text. */
export function diffWords(beforeText = '', afterText = '') {
  const before = String(beforeText ?? '');
  const after = String(afterText ?? '');
  if (before === after) {
    return { ops: before ? [{ type: 'equal', text: before }] : [], addedWords: 0, removedWords: 0, changed: false };
  }
  const a = before.match(/\S+|\s+/g) ?? [];
  const b = after.match(/\S+|\s+/g) ?? [];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) { endA--; endB--; }

  const midA = a.slice(start, endA + 1);
  const midB = b.slice(start, endB + 1);
  const raw = [];
  for (let i = 0; i < start; i++) raw.push({ type: 'equal', text: a[i] });

  if (midA.length * midB.length <= 250_000) {
    const n = midA.length, m = midB.length;
    const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i][j] = midA[i] === midB[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (midA[i] === midB[j]) { raw.push({ type: 'equal', text: midA[i++] }); j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) raw.push({ type: 'del', text: midA[i++] });
      else raw.push({ type: 'ins', text: midB[j++] });
    }
    while (i < n) raw.push({ type: 'del', text: midA[i++] });
    while (j < m) raw.push({ type: 'ins', text: midB[j++] });
  } else {
    for (const token of midA) raw.push({ type: 'del', text: token });
    for (const token of midB) raw.push({ type: 'ins', text: token });
  }

  for (let i = endA + 1; i < a.length; i++) raw.push({ type: 'equal', text: a[i] });

  const ops = [];
  let addedWords = 0, removedWords = 0;
  for (const op of raw) {
    if (op.type === 'ins' && /\S/.test(op.text)) addedWords++;
    if (op.type === 'del' && /\S/.test(op.text)) removedWords++;
    if (ops.length && ops.at(-1).type === op.type) ops.at(-1).text += op.text;
    else ops.push({ ...op });
  }
  return { ops, addedWords, removedWords, changed: true };
}
