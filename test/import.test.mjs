import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import { test } from 'node:test';
import { collect, htmlToMarkdown, localProfile, parseOtherSession, parsePiSession, safeSessionText } from '../lib/import.mjs';
import { REDACTED, redactText, sensitiveField } from '../lib/redact.mjs';

const date = '2026-12-11';

test('redacts synthetic credentials in prose, headers, assignments, keys and encoded URLs', () => {
  const examples = [
    ['OPENAI_API_KEY=opaque-synthetic', 'opaque-synthetic'],
    ['password = `opaque secret` please use', 'opaque secret'],
    ['credentials: {\n  opaque_provider: "nested synthetic"\n}\nSafe text', 'nested synthetic'],
    ['before {"headers":{"X-Synthetic":"opaque header"}} after', 'opaque header'],
    ['password: |\n  opaque fragment\n  second synthetic fragment\nSafe line', 'second synthetic fragment'],
    ['Authorization: Bearer unrelatedSyntheticAuthorization', 'unrelatedSyntheticAuthorization'],
    ['Cookie: a=synthetic-a; other=synthetic-b', 'synthetic-b'],
    ['https://local.invalid/?api_key%3Dopaque%20secret', 'secret'],
    ['https://synthetic-user:synthetic-pass@local.invalid/', 'synthetic-pass'],
    ['token&#61;&quot;opaque secret&quot;', 'opaque secret'],
    ['sk-ant-syntheticfixture987', 'sk-ant-syntheticfixture987'],
    ['github_pat_syntheticfixture987', 'github_pat_syntheticfixture987'],
    ['eyJSynthetic.abcd1234.abcd1234', 'eyJSynthetic.abcd1234.abcd1234'],
    ['-----BEGIN PRIVATE KEY-----\nfixtureonly\n-----END PRIVATE KEY-----', 'fixtureonly'],
    ['AADHAAR: 2000 0000 0000', '0000 0000'],
    ['bank account number: 100 020 030 040', '030 040'],
    ['Synthetic local path /Users/example-name/work', 'example-name'],
  ];
  for (const [input, needle] of examples) assert.ok(!redactText(input).includes(needle), input);
  assert.equal(redactText('password = `opaque secret` please use'), `password = ${REDACTED} please use`);
  assert.equal(redactText('Auth notes without credentials and 11 observed runs.'), 'Auth notes without credentials and 11 observed runs.');
  assert.equal(redactText('Bearer fixture'), 'Bearer fixture');
  assert.equal(redactText('Bearer fixturex'), REDACTED);
  assert.equal(redactText('ab'.repeat(23)), 'ab'.repeat(23));
  assert.equal(redactText('ab'.repeat(24)), REDACTED);
  for (const field of ['authorization', 'headers', 'x-api-key', 'AWSAccessKeyId', 'environment', 'BANK_ACCOUNT_NUMBER', 'reasoning']) assert.ok(sensitiveField(field), field);
  for (const field of ['durationMs', 'accounting_date', 'extractionStatus', 'ownerName']) assert.ok(!sensitiveField(field), field);
});

test('trusted HTML briefing conversion preserves readable Markdown and discards raw active content', () => {
  const md = htmlToMarkdown('<!DOCTYPE html><head><title>hidden title</title></head><h1>Useful heading</h1><script>hidden script</script><style>hidden style</style><p>Safe &amp; sound <a href="https://outside.invalid">reference</a></p><table><tr><th>Column</th></tr><tr><td>Cell</td></tr></table><ul><li>Bullet</li></ul><img src=https://outside.invalid><p>&lt;iframe src=x&gt;</p>');
  assert.match(md, /^# Useful heading/);
  assert.match(md, /Safe & sound reference/);
  assert.match(md, /\| Column \|\n\| --- \|\n\| Cell \|/);
  assert.match(md, /- Bullet/);
  assert.match(md, /\\<iframe src=x\\>/);
  assert.ok(!/(?<!\\)<(?:script|style|img|iframe)\b|outside\.invalid|hidden/.test(md));
});

test('session projection is IST date-bounded, deterministic and deny-by-default for payloads', () => {
  const localStart = '2026-12-10T18:30:00.000Z';
  const sameDay = '2026-12-11T18:29:59.000Z';
  const nextDay = '2026-12-11T18:30:00.000Z';
  const row = (role, content, extra = {}, timestamp = sameDay) => ({ type: 'message', timestamp, message: { role, content, ...extra } });
  const raw = [
    { type: 'session', timestamp: localStart, cwd: '/Users/synthetic-owner/private-dir' },
    { type: 'model_change', timestamp: localStart, provider: 'fixture-provider', modelId: 'fixture-model', token: 'never-expose-metadata' },
    row('user', [{ type: 'text', text: 'Review fixture; PASSWORD=fixture-password.' }, { type: 'image', data: 'never-expose-image' }]),
    row('assistant', [{ type: 'thinking', thinking: 'never-expose-thought' }, { type: 'toolCall', name: 'read-file', arguments: { arbitrary: 'never-expose-argument' } }]),
    row('toolResult', [{ type: 'text', text: 'never-expose-payload' }], { toolName: 'read-file', isError: false }),
    row('assistant', [{ type: 'text', text: 'Reviewed.\n```txt\nnever-expose-fenced\n```\nRemaining prose.' }]),
    row('assistant', '{"arbitrary":"never-expose-structured"}'),
    row('system', 'never-expose-system'),
    row('user', 'never-expose-next-day', {}, nextDay),
  ].map((line) => JSON.stringify(line)).join('\n');
  const parsed = parsePiSession(raw, { date, key: 'fixture-1', title: 'Synthetic work only' });
  assert.equal(parsed.run.startedAt, localStart);
  assert.equal(parsed.run.durationMs, null);
  assert.equal(parsed.run.model, 'fixture-model');
  assert.deepEqual(parsed.spans.map((s) => s.kind), ['model-change', 'user', 'tool-call', 'tool-result', 'assistant']);
  assert.deepEqual(parsed.spans.map((s) => s.ordinal), [0, 1, 2, 3, 4]);
  assert.ok(!/never-expose|fixture-password|private-dir/.test(JSON.stringify(parsed)));
  assert.match(parsed.spans[1].text, /\[redacted\]/);
  assert.match(parsed.spans[4].text, /Remaining prose/);
  assert.equal(safeSessionText('Safe summary.\nTool output:\nnever-expose-multiline-output'), 'Safe summary.\n\n[embedded output withheld]');
  assert.equal(parsed.omitted.toolArguments, 1);
  assert.equal(parsed.omitted.toolResults, 1);
  assert.equal(parsed.omitted.outsideDate, 1);
  assert.equal(parsePiSession(raw, { date: '2026-12-10', key: 'fixture-1', title: 'x' }), null);
  assert.equal(parsePiSession(raw, { date, key: 'fixture-1', title: 'x' }).run.id, parsed.run.id);
  assert.equal(safeSessionText('x'.repeat(71).concat(' ').repeat(120)).length, 8000);
});

test('Claude and Codex adapters keep public text and matched timing, never tool input or output', () => {
  const date='2026-12-11';
  const timestamp='2026-12-11T12:00:00.000Z', later='2026-12-11T12:00:01.500Z';
  const samples={
    claude:[
      {timestamp,type:'assistant',message:{model:'fixture',content:[{type:'tool_use',id:'call',name:'Agent',input:'withhold-fixture'},{type:'thinking',thinking:'withhold-fixture'}]}},
      {timestamp:later,type:'user',message:{content:[{type:'tool_result',tool_use_id:'call',is_error:true,content:'withhold-fixture'},{type:'text',text:'Keep this text.'}]}}
    ],
    codex:[
      {timestamp,type:'response_item',payload:{type:'function_call',name:'Agent',call_id:'call',arguments:'withhold-fixture'}},
      {timestamp:later,type:'response_item',payload:{type:'function_call_output',call_id:'call',output:'withhold-fixture'}},
      {timestamp:later,type:'response_item',payload:{type:'message',role:'user',content:[{type:'input_text',text:'Keep this text.'}]}}
    ]
  };
  for (const [adapter,lines] of Object.entries(samples)) {
    const raw=lines.map(r=>JSON.stringify(r)).join('\n');
    const result=parseOtherSession(raw,{date,adapter,key:'fixture',title:'Synthetic'});
    assert.ok(!JSON.stringify(result).includes('withhold-fixture'));
    assert.equal(result.spans[0].kind,'subagent-call');
    assert.equal(result.spans[0].durationMs,1500);
    assert.equal(result.spans[2].text,'Keep this text.');
    assert.equal(parseOtherSession(raw,{date:'2026-12-10',adapter,key:'fixture',title:'Synthetic'}),null);
  }
});

test('real saved batch reconciles to 77 runs across 7 groups and briefings cover the requested range', {skip:!(await localProfile())}, async () => {
  const result = await collect({ sessions: false });
  const { runs, spans, docs, receipt } = result;
  assert.equal(runs.length, 77);
  assert.equal(new Set(runs.map((run) => run.id)).size, 77);
  assert.equal(runs.filter((run) => run.status === 'ok').length, 68);
  assert.equal(runs.filter((run) => run.status === 'error').length, 9);
  const groups = new Map();
  for (const run of runs) groups.set(run.groupKey, (groups.get(run.groupKey) ?? 0) + 1);
  assert.equal(groups.size, 7);
  assert.ok([...groups.values()].every((n) => n === 11));
  assert.equal(receipt.extraction.runs, 77);
  assert.equal(receipt.extraction.groups, 7);
  assert.equal(receipt.extraction.replayRuns,77);
  assert.equal(receipt.coverage.find(r=>r.source.includes('verified-replay')).count,902);
  assert.equal(receipt.extraction.runs, receipt.extraction.successful + receipt.extraction.failed);
  assert.equal(receipt.extraction.spans, spans.length);
  assert.equal(spans.filter((s) => s.kind === 'field-result').length, 825);
  assert.ok(spans.every((s) => s.durationMs === null && s.startedAt === null));
  assert.equal(docs.length, 8);
  assert.deepEqual(receipt.documents.covered, ['R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'P1', 'P2', 'P3', 'P4', 'D5', 'D6', 'D7', 'D8']);
  assert.equal(receipt.sessions.runs, 0);
  assert.ok(!JSON.stringify(receipt).includes(homedir()));
  assert.ok(receipt.coverage.concat(receipt.skips).every((entry) => !entry.source.startsWith('/') && Number.isInteger(entry.count)));
});

test('real session selection imports only its explicit batch; a different day imports none', {skip:!(await localProfile())}, async () => {
  const live = await collect();
  assert.equal(live.receipt.sessions.selected, 6);
  assert.equal(live.receipt.sessions.runs, 6);
  assert.ok(live.runs.some(r=>r.source==='claude/selected-project-session'));
  assert.ok(live.spans.some(s=>s.durationMs>0 && s.kind==='tool-call'));
  assert.ok(live.receipt.sessions.toolResults > 0);
  assert.ok(live.receipt.sessions.toolArguments > 0);
  assert.ok(live.runs.filter((r) => r.kind === 'session').every((r) => r.startedAt && r.durationMs === null));
  const reserved = live.spans.filter((s) => s.kind === 'tool-result' || s.kind === 'tool-call');
  assert.ok(reserved.every((s) => /^\[tool (?:payload|arguments) withheld\]$/.test(s.text)));
  const other = await collect({ date: '2026-12-10' });
  assert.equal(other.receipt.sessions.runs, 0);
  assert.ok(other.runs.every((run) => run.kind === 'extraction'));
  assert.ok(other.runs.every((run, i) => run.id === live.runs[i].id));
  await assert.rejects(collect({ date: '2026-02-31' }), RangeError);
});
