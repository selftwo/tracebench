// Entirely fictional: no private documents, people, paths, or recorded decisions.
// Pure data module: safe to import without installing packages or writing files.
const source = 'Fictional example';
const collection = 'Sample review';
const titles = [
  'Welcome to the sample archive',
  'Compare two recorded results',
  'Check a source before deciding',
  'Keep useful review notes',
  'Read an example tool call',
  'Export a review handoff',
  'Plan a small follow-up',
  'Sample decisions',
];
const introductions = [
  'Build an evidence trail from a contested maintenance-renewal date.',
  'Two saved extraction attempts used the same invented source. Compare their reported results before deciding what to verify.',
  'A reviewer should separate the saved quote from the unsupported conclusion that one tool must be right.',
  'Practice leaving a specific question on a passage rather than an unanchored note.',
  'Follow a fictional assistant’s recorded call. The trace is a record, not a live agent.',
  'A handoff should include a quote, the open question, and the review decision without executing anything.',
  'Decide whether to rerun the experiment or defer it until the original page is available.',
  'These fictional choices are intentionally unset. Pick one only after inspecting the evidence.',
];
const cards=['P1','P2','P3','P4','D5','D6','D7','D8'].map((key,i)=>`### ${key} · ${['Keep the original quote','Simplify the evidence table','Record a freeze mark','Keep a repeatable test','Inspect the recorded disagreement','Hold the draft conclusion','Try one small comparison','Retain the trace receipt'][i]}\n\nFor this synthetic trial, make one explicit choice and explain which evidence you relied on.`).join('\n\n');
const docs = titles.map((title, i) => ({
  id: i===7 ? 'brief-career' : `brief-r${i + 1}`,
  title,
  collection,
  source,
  markdown: `# ${title}

**Synthetic example.** ${introductions[i]} No model is running.

## What the evidence shows

Two fictional extraction tools read an invented maintenance agreement and returned different renewal dates. Sample A recorded June 1; Sample B recorded July 1. The disagreement alone does not establish which date is correct.

| Recorded result | Renewal date | Evidence pointer |
| --- | --- | --- |
| Sample A | June 1 | [T2] |
| Sample B | July 1 | span-sample-b |

## What remains unknown

The original agreement is not included. Verify its wording before choosing a date.

## Suggested review

Add a question to this briefing, compare the two recorded runs, or save a note explaining what evidence you would check next. Any decision you save is a review record, not authorization to execute work.

${i===7 ? cards : ''}
`,
}));
const runs = [
  {
    id: 'sample-session', kind: 'session', title: 'Fictional archive review',
    model: 'Sample assistant', groupKey: null, startedAt: '2026-01-01T01:00:00Z',
    status: 'recorded', durationMs: 2000,
  },
  ...['a', 'b'].map(letter => ({
    id: `sample-${letter}`, kind: 'extraction', title: `Invented agreement · Sample ${letter.toUpperCase()}`,
    model: `Sample ${letter.toUpperCase()}`, groupKey: 'invented-agreement',
    startedAt: null, status: letter==='b'?'error':'ok', durationMs: 700,
  })),
].map(run => ({ ...run, source, provider: 'Fictional provider' }));
const spans = runs.map((run, i) => ({
  id: `span-${run.id}`, runId: run.id, ordinal: 0,
  kind: i ? 'field-result' : 'tool-call',
  label: i ? 'Renewal date' : 'Read sample archive',
  text: i
    ? `Fictional extraction result: renewal date ${i === 1 ? 'June' : 'July'} 1.\nEvidence excerpt: The renewal date is ${i === 1 ? 'June' : 'July'} 1.`
    : 'Fictional tool call: read the sample briefing and flag the conflicting dates for review.',
  startedAt: run.startedAt, durationMs: i ? null : 1000, status: i===2 ? 'to_review' : 'ok',
}));

export const demo = { runs, spans, docs, receipt: { kind: 'synthetic-demo', fictional: true } };
