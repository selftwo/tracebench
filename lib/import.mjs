import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { REDACTED, redactText, sensitiveField } from './redact.mjs';

const replaySource='verified-replay (SQLite and JSONL)';
const expected=77;
const maxBytes=8*1024*1024;
const profileURL=new URL('../data/local/sources.json',import.meta.url);
const relativePath=value=>typeof value==='string' && value.length>0 && !value.startsWith('/') && value.split('/').every(part=>part && part!=='.' && part!=='..');
export async function localProfile() {
  let settings;
  try { settings=JSON.parse(await readFile(profileURL,'utf8')); }
  catch (error) { if (error.code==='ENOENT') return null; throw error; }
  const paths=['project','reviews','hubPath','matrixDir','replayDir','career','sessionFolder','claudeFile'];
  if (!settings || !paths.every(key=>relativePath(settings[key])) || !/^\d{4}-\d{2}-\d{2}$/.test(settings.dateOfSprint) || !Array.isArray(settings.selected) || !settings.selected.every(row=>Array.isArray(row) && row.length===2 && relativePath(row[0]) && typeof row[1]==='string') || !Array.isArray(settings.briefings) || !settings.briefings.every(row=>Array.isArray(row) && /^R[5-7]$/.test(row[0]) && relativePath(row[1]) && ['html','markdown'].includes(row[2]))) throw new Error('Invalid local source profile');
  return settings;
}

const hash = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 24);
const idFor = (type, ...parts) => `${type}-${hash(...parts)}`;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const inIndia = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' });
const timestamp = (v) => typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(v) && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : null;
const number = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
const text = (s) => redactText(s).trim();
const label = (s) => text(s).replace(/\s+/g, ' ').slice(0, 240);
const atom = (s) => typeof s === 'string' && /^[a-z0-9][\w./: -]{0,100}$/i.test(s) ? label(s) : null;
const record = (v) => v && typeof v === 'object' && !Array.isArray(v);

async function readLocal(relative) {
  let handle;
  try {
    handle = await open(join(homedir(), relative), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await handle.stat();
    if (!stat.isFile()) return { reason: 'not a regular file' };
    if (stat.size > maxBytes) return { reason: 'file exceeds import size limit' };
    const buffer = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < stat.size) {
      const { bytesRead } = await handle.read(buffer, offset, stat.size - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    return { data: buffer.subarray(0, offset).toString('utf8') };
  } catch (e) {
    return { reason: e.code === 'ENOENT' ? 'not found' : 'cannot open local source' };
  } finally {
    await handle?.close();
  }
}

function parseJson(s) {
  try { return JSON.parse(s); } catch { return null; }
}

function span(runId, ordinal, kind, label, text, status = null, startedAt = null) {
  return { id: idFor('span', runId, kind, ordinal), runId, ordinal, kind, label, text, startedAt, durationMs: null, status };
}

function toolCall(id, ordinal, name, when) {
  const label = atom(name) || 'Tool call';
  const kind = /(?:delegate[-_]task|spawn[-_]agent|^Agent$|t3[-_]thread[-_]launch)/i.test(label) ? 'subagent-call' : 'tool-call';
  return {...span(id, ordinal, 'tool-call', label, '[tool arguments withheld]', null, when),kind};
}

function finishCall(calls, key, when, status) {
  const call = typeof key === 'string' ? calls.get(key) : null;
  if (!call) return;
  const elapsed = Date.parse(when) - Date.parse(call.startedAt);
  if (Number.isFinite(elapsed) && elapsed >= 0) call.durationMs = elapsed;
  call.status = status;
  calls.delete(key);
}

function matrixPairs(data) {
  if (!record(data?.matrix) || !Array.isArray(data?.docs) || !Array.isArray(data?.configs)) return null;
  const docs = new Map(data.docs.filter((d) => record(d) && atom(d.id)).map((d) => [d.id, d]));
  const configs = new Map(data.configs.filter((c) => record(c) && atom(c.id)).map((c) => [c.id, c]));
  if (docs.size !== data.docs.length || configs.size !== data.configs.length || Object.keys(data.matrix).length !== docs.size) return null;
  const result = new Map();
  for (const [docId, entries] of Object.entries(data.matrix)) {
    const doc = docs.get(docId);
    if (!doc || !record(entries) || Object.keys(entries).length !== configs.size) return null;
    for (const [configId, item] of Object.entries(entries)) {
      const config = configs.get(configId);
      if (!config || typeof item?.ok !== 'boolean' || !record(item.fields)) return null;
      result.set(JSON.stringify([docId, configId]), { doc, config, item });
    }
  }
  return result;
}

function metric(name, value) {
  return number(value) === null ? null : `${name}: ${value}`;
}

function fieldText(field, key) {
  if (sensitiveField(key)) return REDACTED;
  const evidence = [
    typeof field.value === 'string' ? `Value: ${text(field.value)}` : typeof field.value === 'number' && Number.isFinite(field.value) ? `Value: ${field.value}` : null,
    field.value === null ? 'Value absent' : null,
    atom(field.confidence) ? `Confidence: ${atom(field.confidence)}` : null,
    metric('Page', field.page),
    typeof field.quote === 'string' && field.quote.trim() ? `Evidence excerpt: ${text(field.quote)}` : null,
  ];
  return evidence.filter(Boolean).join('\n').slice(0, 6000);
}

async function verifiedReplay(baseline, add, replayDir) {
  let db;
  try {
    const path=join(homedir(),replayDir,'trace.sqlite');
    const info=await lstat(path);
    if (!info.isFile() || info.size > maxBytes) throw Error();
    db=new DatabaseSync(path,{readOnly:true});
    const executions=db.prepare('SELECT * FROM executions').all();
    const observations=db.prepare('SELECT * FROM observations').all();
    const pageCount=db.prepare('SELECT count(*) AS n FROM pages').get().n;
    const grades=db.prepare('SELECT count(*) AS n FROM judgments').get().n;
    const raw=await readLocal(`${replayDir}/trace.jsonl`);
    const stable=row=>JSON.stringify(Object.entries(row).sort(([a],[b])=>a.localeCompare(b)));
    const make=(table,row)=>`${table}:${stable(row)}`;
    const expected=[...executions.map(r=>make('executions',r)),...observations.map(r=>make('observations',r))].sort();
    const actual=raw.data?.trim().split('\n').map(line=>parseJson(line)).map(e=>make(e.table,e.row)).sort();
    if (executions.length!==baseline.size || pageCount!==0 || grades!==0 || JSON.stringify(actual)!==JSON.stringify(expected)) throw Error();
    const byRun=new Map();
    for (const row of observations) byRun.set(row.run_id,(byRun.get(row.run_id) ?? 0)+1);
    const byPair=new Map();
    for (const r of executions) {
      const key=JSON.stringify([r.case_id,r.config_id]);
      const match=baseline.get(key);
      if (!match || byPair.has(key) || r.outcome!==(match.item.ok?'ok':'error') || r.latency_ms!==Math.round(match.item.latencySec*1000) || r.page_coverage!=='unknown') throw Error();
      byPair.set(key,{pages:r.page_count,observed:byRun.get(r.run_id) ?? 0});
    }
    add('cover',replaySource,expected.length,'same matrix run IDs reconciled; no duplicate runs, page telemetry or accuracy grades');
    return byPair;
  } catch {
    add('skip',replaySource,0,'matching local replay missing or failed reconciliation; matrix used alone');
    return new Map();
  } finally { db?.close(); }
}

async function extraction(add, runs, spans, {project,matrixDir,replayDir}) {
  const matrixSource=`outputs/${matrixDir}/results.json`;
  const raw = await readLocal(`${project}/${matrixDir}/results.json`);
  const baseline = matrixPairs(parseJson(raw.data));
  if (baseline?.size !== expected) {
    add('skip', matrixSource, baseline?.size ?? 0, raw.reason ?? `matrix did not reconcile to ${expected} expected pairs`);
    return { expected, runs: 0, groups: 0, successful: 0, failed: 0, spans: 0, source: null };
  }
  const replay = await verifiedReplay(baseline,add,replayDir);
  const source = matrixSource;
  const count = { expected, runs: 0, groups: 0, successful: 0, failed: 0, spans: 0, source, replayRuns:replay.size };
  const groups = new Set();
  let withheld = 0;
  for (const key of [...baseline.keys()].sort()) {
    const { doc, config, item } = baseline.get(key);
    const verified = replay.get(key);
    const id = idFor('extraction', doc.id, config.id);
    const groupKey = idFor('pdf', doc.id);
    const model = atom(config.model);
    const provider = atom(config.provider) ?? (/^gpt-/i.test(model ?? '') ? 'OpenAI' : /^gemini-/i.test(model ?? '') ? 'Gemini' : null);
    const duration = number(item.latencySec);
    const status = item.ok ? 'ok' : 'error';
    runs.push({ id, kind: 'extraction', source, title: label(`${label(doc.name) || 'Saved PDF'} · ${label(config.label) || 'Saved configuration'}`),
      groupKey, provider, model, startedAt: timestamp(item.startedAt), durationMs: duration === null ? null : number(duration * 1000), status });
    count.runs++;
    count[item.ok ? 'successful' : 'failed']++;
    groups.add(groupKey);
    const order = Array.isArray(doc.fieldNames) ? new Map(doc.fieldNames.map((key, i) => [key, i])) : new Map();
    let ordinal = 0;
    for (const key of Object.keys(item.fields).sort((a, b) => (order.get(a) ?? Infinity) - (order.get(b) ?? Infinity) || a.localeCompare(b, 'en'))) {
      const field = item.fields[key];
      if (!record(field)) continue;
      if (sensitiveField(key)) withheld++;
      spans.push(span(id, ordinal++, 'field-result', label(key), fieldText(field, key), atom(field.status)));
      count.spans++;
    }
    if (Array.isArray(item.errors)) withheld += item.errors.length;
    spans.push(span(id, ordinal, 'run-summary', 'Recorded extraction summary', [
      metric('Fields', item.total), metric('Confident', item.confident), metric('Review', item.review), metric('Missing', item.missing),
      verified ? `Replay: ${verified.observed} recorded field observations, ${verified.pages} pages in the source PDF. Page processing unknown; accuracy not graded.` : null,
      metric('Values found', item.valueFound), metric('Unverified evidence downgrades', item.unverifiedQuoteDowngrades),
      metric('Input tokens', item.inputTokens), metric('Output tokens', item.outputTokens),
      Array.isArray(item.errors) && item.errors.length ? `Recorded errors: ${item.errors.length} (message withheld)` : null,
    ].filter(Boolean).join('\n'), status));
    count.spans++;
  }
  count.groups = groups.size;
  add('cover', source, count.runs, 'saved document/configuration runs; field results are not timed execution steps');
  if (withheld) add('skip', source, withheld, 'opaque error messages or sensitive field evidence withheld');
  return count;
}

const entityNames = { amp: '&', apos: "'", gt: '>', lt: '<', nbsp: ' ', quot: '"' };
function entities(s) {
  return s.replace(/&(#(?:x[\da-f]+|\d+)|[a-z]+);/gi, (whole, name) => {
    if (name[0] !== '#') return entityNames[name] ?? whole;
    const hex = name[1].toLowerCase() === 'x';
    const code = parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

const markdownLiteral = (s) => s.replace(/[\\`*_{}\[\]<>#~!|]/g, '\\$&');
const removeHtmlBlocks = (s) => s.replace(/<!--[\s\S]*?(?:-->|$)/g, '')
  .replace(/<(script|style|template|iframe|object|svg|math|textarea|noscript|head|video|audio)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '');

// Converter for the saved briefing pages: preserve headings, text, lists and tables; no attributes or links survive.
export function htmlToMarkdown(html) {
  const tagPattern = /<\/?[a-z][a-z0-9:-]*(?:\s+(?:[^'">]|'[^']*'|"[^"]*")*)?\s*\/?>|<!doctype\b[^>]*>/gi;
  const output = [];
  let row = null, table = null, cell = null, offset = 0;
  const emit = (s) => {
    if (cell !== null) cell += s;
    else if (table === null) output.push(s);
  };
  const emitText = (s) => emit(markdownLiteral(entities(s)).replace(/\s+/g, ' '));
  const src = removeHtmlBlocks(html);
  for (const m of src.matchAll(tagPattern)) {
    emitText(src.slice(offset, m.index));
    offset = m.index + m[0].length;
    const match = /^<(\/?)([\w:-]+)/.exec(m[0]);
    if (!match) continue;
    const close = match[1], tag = match[2].toLowerCase();
    if (tag === 'table') {
      if (!close) table = [];
      else if (table?.length) {
        const width = Math.max(...table.map((r) => r.length));
        const render = (r) => `| ${Array.from({ length: width }, (_, i) => r[i] ?? '').join(' | ')} |`;
        output.push(`\n\n${[render(table[0]), render(Array(width).fill('---')), ...table.slice(1).map(render)].join('\n')}\n\n`);
      }
      if (close) table = row = cell = null;
    } else if (tag === 'tr') {
      if (!close) row = [];
      else { if (row?.length) table?.push(row); row = null; }
    } else if (tag === 'td' || tag === 'th') {
      if (!close) cell = '';
      else { row?.push((cell ?? '').replace(/\s+/g, ' ').trim()); cell = null; }
    } else if (/^h[1-6]$/.test(tag)) {
      emit(close ? '\n\n' : `\n\n${'#'.repeat(Number(tag[1]))} `);
    } else if (tag === 'li') emit(close ? '\n' : '\n- ');
    else if (tag === 'br') emit(cell === null ? '\n' : '; ');
    else if (tag === 'code') emit('`');
    else if (/^(?:div|p|section|article|header|footer|pre|hr|blockquote|ul|ol)$/.test(tag)) emit('\n\n');
  }
  emitText(src.slice(offset));
  return text(output.join('').replace(/\n[ \t]+(?=\n)/g, '\n').replace(/\n{3,}/g, '\n\n'));
}

function markdownInput(s) {
  // Read local briefings without importing active HTML or fetching Markdown images.
  return text(removeHtmlBlocks(s).replace(/<[/!]?[a-z][^>]*>/gi, '').replace(/!\[([^\]]*)\]/g, '[$1]'));
}

function hubTitles(s) {
  const titles = new Map();
  // Read quoted labels from the trusted static index, without executing its JavaScript.
  for (const m of s.matchAll(/^\s*\['([RPD][1-8])',\s*'((?:\\.|[^'\\])*)'/gm)) {
    titles.set(m[1], label(m[2].replace(/\\(['\\])/g, '$1')));
  }
  return titles;
}

function docOf(key, title, collection, source, markdown) {
  return { id: `brief-${key.toLowerCase()}`, title, collection, source, markdown };
}

async function briefings(add, docs, {project,hubPath,reviews,career,briefings:localDocs}) {
  const source = `outputs/${hubPath}`;
  const raw = await readLocal(`${project}/${hubPath}`);
  const hub = raw.data ?? '';
  const titles = hubTitles(hub);
  const reader = parseJson(/<script\b[^>]*\bid=['"]reader-data['"][^>]*>([\s\S]*?)<\/script\s*>/i.exec(hub)?.[1]);
  const covered = [];
  for (const key of ['R1', 'R2', 'R3', 'R4']) {
    const src = `${source}#${key}`;
    const data = reader?.[key];
    if (typeof data?.html !== 'string' || !titles.has(key)) { add('skip', src, 0, 'embedded briefing not available'); continue; }
    const body = htmlToMarkdown(data.html);
    if (!body) { add('skip', src, 0, 'no readable content'); continue; }
    const title = label(data.title).replace(new RegExp(String.raw`^${key}\s*·\s*`), '');
    docs.push(docOf(key, `${key} · ${title || titles.get(key)}`, 'Sprint reading hub', src, body));
    add('cover', src, 1, 'embedded reading copy');
    covered.push(key);
  }
  for (const [key, rel, format] of localDocs) {
    const src = `outputs/${rel}`;
    const { data, reason } = await readLocal(`${project}/${rel}`);
    if (!data || !titles.has(key)) { add('skip', src, 0, reason ?? 'not listed in trusted hub'); continue; }
    const body = format === 'html' ? htmlToMarkdown(data) : markdownInput(data);
    if (!body) { add('skip', src, 0, 'no readable content'); continue; }
    docs.push(docOf(key, `${key} · ${titles.get(key)}`, 'Sprint reading hub', src, body));
    add('cover', src, 1, format === 'html' ? 'saved HTML converted to Markdown' : 'source Markdown');
    covered.push(key);
  }
  const careerKeys = ['P1', 'P2', 'P3', 'P4', 'D5', 'D6', 'D7', 'D8'];
  const careerSource = `reviews/${career}`;
  const readme = await readLocal(`${reviews}/${career}`);
  const decisionKeys = careerKeys.filter((k) => titles.has(k) && new RegExp(`\\b${k}\\b`).test(readme.data ?? ''));
  if (readme.data && decisionKeys.length) {
    const heading = label(/^#\s+(.+)$/m.exec(readme.data)?.[1]) || 'Career Hub';
    const cards = new Map();
    for (const m of hub.matchAll(/^\s*\['([PD]\d)',\s*'((?:\\.|[^'\\])*)',\s*'((?:\\.|[^'\\])*)',\s*'((?:\\.|[^'\\])*)',\s*'((?:\\.|[^'\\])*)'\]/gm)) cards.set(m[1], m.slice(3).map(v=>markdownLiteral(text(v.replace(/\\(['\\])/g, '$1')))));
    const index = ['## Overnight review cards', ...decisionKeys.map(k => {
      const details = cards.get(k);
      const content = details ? `\n\n**Proposal:** ${details[0]}\n\n**Sprint example:** ${details[1]}\n\n**Proposed direction:** ${details[2]}` : '';
      return `### ${k} · ${markdownLiteral(titles.get(k))}${content}`;
    })].join('\n\n');
    docs.push(docOf('career', heading, 'Career Hub', careerSource, `${markdownInput(readme.data)}\n\n${index}`));
    add('cover', careerSource, decisionKeys.length, 'decision index entries in one document');
    covered.push(...decisionKeys);
  }
  const unavailable = careerKeys.filter((k) => !decisionKeys.includes(k));
  if (unavailable.length) add('skip', careerSource, unavailable.length, readme.reason ?? 'decision entries absent from source index');
  return { docs: docs.length, covered };
}

export function safeSessionText(value) {
  if (typeof value !== 'string') return null;
  // Import visible conversation prose only. Fenced blocks and structured/attachment wrappers can carry tool results.
  const s = value.replace(/\r\n?/g, '\n');
  if (/^\s*(?:\{\s*(?:["'}\n]|[\w-]+\s*:)|\[\s*(?:[\[{"\d]|system\b|tool\b)|<[a-z!?/]|data:|(?:system|developer|tool(?:Result| output)?)\s*:)/i.test(s)) return null;
  const prose = s.replace(/^[ \t]*(?:`{3,}|~{3,})[^\n]*(?:\n|$)[\s\S]*?(?:\n[ \t]*(?:`{3,}|~{3,})[ \t]*(?:\n|$)|$)/gm, '\n[code block withheld]\n')
    .replace(/^(?:\t| {4,})[^\n]*(?:\n|$)/gm, '')
    .replace(/(?:\b(?:stdout|stderr|tool output|tool result)\s*:|<(?:tool[_-]?result|tool[_-]?output|system|developer|attachment)\b|\bdata:[^\s,]+;base64,|(?:^|\n)\s*\{\s*["']\w+["']\s*:)[\s\S]*$/i, '\n[embedded output withheld]');
  const safe = text(prose);
  return safe ? safe.slice(0, 8000) : null;
}

export function parsePiSession(raw, { date, key, title }) {
  const source = 'pi/selected-sprint-sessions';
  const lines = raw.split('\n').filter((line) => line.trim()).map(parseJson);
  const head = lines[0];
  const startedAt = timestamp(head?.timestamp);
  if (head?.type !== 'session' || !startedAt || inIndia.format(new Date(startedAt)) !== date) return null;
  const id = idFor('session', key);
  const spans = [];
  const omitted = { toolResults: 0, toolArguments: 0, nonPublicBlocks: 0, invalidRows: 0, outsideDate: 0 };
  const models = new Map();
  let lastModelChange = '';
  const calls = new Map();
  for (const row of lines.slice(1)) {
    if (!record(row)) { omitted.invalidRows++; continue; }
    const when = timestamp(row.timestamp);
    if (!when) { omitted.invalidRows++; continue; }
    if (inIndia.format(new Date(when)) !== date) { omitted.outsideDate++; continue; }
    if (row.type === 'model_change') {
      const provider = atom(row.provider), model = atom(row.modelId);
      if (provider || model) {
        const identity = JSON.stringify([provider, model]);
        models.set(identity, { provider, model });
        if (identity !== lastModelChange) spans.push(span(id, spans.length, 'model-change', 'Model selected', [provider, model].filter(Boolean).join(' · '), null, when));
        lastModelChange = identity;
      }
      continue;
    }
    if (row.type !== 'message' || !record(row.message)) { omitted.nonPublicBlocks++; continue; }
    const msg = row.message;
    if (msg.role === 'toolResult') {
      omitted.toolResults++;
      const status = typeof msg.isError === 'boolean' ? (msg.isError ? 'error' : 'ok') : null;
      spans.push(span(id, spans.length, 'tool-result', atom(msg.toolName) || 'Tool result', '[tool payload withheld]', status, when));
      finishCall(calls, msg.toolCallId, when, status);
      continue;
    }
    if (msg.role !== 'assistant' && msg.role !== 'user') { omitted.nonPublicBlocks++; continue; }
    if (msg.role === 'assistant') {
      const provider = atom(msg.provider), model = atom(msg.model);
      if (provider || model) models.set(JSON.stringify([provider, model]), { provider, model });
    }
    const blocks = Array.isArray(msg.content) ? msg.content : [{ type: 'text', text: msg.content }];
    for (const block of blocks) {
      if (msg.role === 'assistant' && block?.type === 'toolCall') {
        omitted.toolArguments++;
        const call = toolCall(id, spans.length, block.name, when);
        spans.push(call);
        if (typeof block.id === 'string') calls.set(block.id, call);
      } else if (block?.type === 'text') {
        const safe = safeSessionText(block.text);
        if (safe) spans.push(span(id, spans.length, msg.role, msg.role === 'assistant' ? 'Assistant' : 'User', safe, null, when));
        else omitted.nonPublicBlocks++;
      } else omitted.nonPublicBlocks++;
    }
  }
  if (!spans.length) return null;
  const entries = [...models.values()];
  const providers = new Set(entries.map((v) => v.provider).filter(Boolean));
  const observedModels = new Set(entries.map((v) => v.model).filter(Boolean));
  const run = { id, kind: 'session', source, title: label(title), groupKey: null,
    provider: providers.size === 1 ? [...providers][0] : null, model: observedModels.size === 1 ? [...observedModels][0] : null,
    startedAt, durationMs: null, status: 'recorded' };
  return { run, spans, omitted };
}

export function parseOtherSession(raw, {date,key,title,adapter}) {
  if (typeof raw !== 'string' || !['claude','codex'].includes(adapter)) return null;
  const source = adapter === 'claude' ? 'claude/selected-project-session' : 'codex/selected-sprint-sessions';
  const id = idFor('session', key);
  const spans = [], models = new Set(), calls = new Map();
  let startedAt = null;
  const omitted = {toolResults:0,toolArguments:0,nonPublicBlocks:0,invalidRows:0,outsideDate:0};
  const addText = (role, value, when) => {
    const safe = safeSessionText(value);
    if (safe) spans.push(span(id,spans.length,role,role==='assistant'?'Assistant':'User',safe,null,when));
    else omitted.nonPublicBlocks++;
  };
  const addCall = (key,name,when) => {
    omitted.toolArguments++;
    const call = toolCall(id,spans.length,name,when);
    spans.push(call);
    if (typeof key === 'string') calls.set(key,call);
  };
  const addResult = (key, status, when) => {
    omitted.toolResults++;
    spans.push(span(id,spans.length,'tool-result',calls.get(key)?.label ?? 'Tool result','[tool payload withheld]',status,when));
    finishCall(calls,key,when,status);
  };
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    const row = parseJson(line);
    if (!record(row)) { omitted.invalidRows++; continue; }
    const when = timestamp(row.timestamp);
    if (!when) { omitted.nonPublicBlocks++; continue; }
    if (inIndia.format(new Date(when)) !== date) { omitted.outsideDate++; continue; }
    const previous = spans.length;
    if (adapter === 'claude') {
      if (!['assistant','user'].includes(row.type) || row.isSidechain || row.isMeta || row.isCompactSummary || !record(row.message)) { omitted.nonPublicBlocks++;continue; }
      const msg = row.message;
      const model = row.type==='assistant' && atom(msg.model);
      if (model) models.add(model);
      const blocks = Array.isArray(msg.content) ? msg.content : [{type:'text',text:msg.content}];
      for (const block of blocks) {
        if (row.type==='assistant' && block?.type==='tool_use') addCall(block.id,block.name,when);
        else if (row.type==='user' && block?.type==='tool_result') addResult(block.tool_use_id,typeof block.is_error==='boolean' ? (block.is_error ? 'error' : 'ok') : null,when);
        else if (block?.type==='text') addText(row.type,block.text,when);
        else omitted.nonPublicBlocks++;
      }
    } else {
      const item = row.payload;
      if (row.type==='turn_context' && atom(item?.model)) { models.add(atom(item.model)); continue; }
      if (row.type!=='response_item' || !record(item)) { omitted.nonPublicBlocks++; continue; }
      if (item.type==='message' && ['user','assistant'].includes(item.role)) {
        for (const block of Array.isArray(item.content) ? item.content : []) {
          if (['input_text','output_text','text'].includes(block?.type)) addText(item.role,block.text,when);
          else omitted.nonPublicBlocks++;
        }
      } else if (['function_call','custom_tool_call'].includes(item.type)) addCall(item.call_id,item.name,when);
      else if (['function_call_output','custom_tool_call_output'].includes(item.type)) addResult(item.call_id,null,when);
      else omitted.nonPublicBlocks++;
    }
    if (!startedAt && spans.length > previous) startedAt=when;
  }
  if (!spans.length) return null;
  return {run:{id,kind:'session',source,title:label(title),groupKey:null,provider:adapter==='claude'?'Anthropic':'OpenAI',model:models.size===1?[...models][0]:null,startedAt,durationMs:null,status:'recorded'},spans,omitted};
}

async function selectedSessions(date, enabled, add, runs, spans, codexFile, {dateOfSprint,selected,sessionFolder,claudeFile}) {
  const sessionScope='selected local work sessions';
  const count = { enabled, selected: 0, runs: 0, spans: 0, toolResults: 0, toolArguments: 0, nonPublicBlocks: 0, invalidRows: 0, outsideDate: 0 };
  if (!enabled) { add('skip', sessionScope, 0, 'session collection disabled'); return count; }
  const sprint = date === dateOfSprint;
  count.selected = (sprint ? selected.length + 1 : 0) + Number(Boolean(codexFile));
  for (const [key, title] of sprint ? selected : []) {
    const src = `pi/selected-sprint-sessions/${key}`;
    const raw = await readLocal(`${sessionFolder}/${key}`);
    const result = raw.data && parsePiSession(raw.data, { date, key, title });
    if (!result) { add('skip', src, 0, raw.reason ?? 'invalid, empty, or out-of-date session'); continue; }
    runs.push(result.run);
    spans.push(...result.spans);
    count.runs++;
    count.spans += result.spans.length;
    for (const [kind, n] of Object.entries(result.omitted)) {
      count[kind] += n;
      if (n) add('skip', src, n, kind);
    }
    add('cover', src, result.spans.length, 'selected session spans; tool contents withheld');
  }
  if (sprint) {
    const raw = await readLocal(claudeFile);
    addSession(parseOtherSession(raw.data, {date, key:claudeFile, title:'Selected project review · Claude Code', adapter:'claude'}), 'claude/selected-project-session', raw.reason);
  }
  if (codexFile) {
    const raw = await readLocal(`.codex/sessions/${codexFile}`);
    addSession(parseOtherSession(raw.data,{date,key:`codex:${codexFile}`,title:'Selected Codex session',adapter:'codex'}),'codex/selected-sprint-sessions',raw.reason);
  } else {
    add('skip','codex/sessions',0,'no native Codex session selected; GPT through Pi is counted under Pi');
  }
  return count;

  function addSession(result, source, reason) {
    if (!result) { add('skip',source,0,reason ?? 'no eligible records on selected date'); return; }
    count.runs++; count.spans+=result.spans.length;
    runs.push(result.run); spans.push(...result.spans);
    for (const [kind,n] of Object.entries(result.omitted)) {
      count[kind]+=n;
      if (n) add('skip',source,n,kind);
    }
    add('cover',source,result.spans.length,'selected session spans; tool contents withheld');
  }
}

export function isCodexPath(path) { return typeof path === 'string' && /^\d{4}\/\d{2}\/\d{2}\/[\w-]+\.jsonl$/.test(path); }

export async function collect({ date, sessions = true, codexFile } = {}) {
  const settings=await localProfile();
  if (!settings) return {runs:[],spans:[],docs:[],receipt:null};
  date ??= settings.dateOfSprint;
  if (typeof date !== 'string' || !datePattern.test(date) || timestamp(`${date}T00:00:00Z`)?.slice(0, 10) !== date) throw new RangeError('Expected a calendar date (YYYY-MM-DD)');
  if (codexFile !== undefined && (!sessions || !isCodexPath(codexFile))) throw new RangeError('Expected YYYY/MM/DD/filename.jsonl under native Codex sessions');
  const runs = [], spans = [], docs = [], coverage = [], skips = [];
  const add = (type, source, count, detail) => (type === 'cover' ? coverage : skips).push({ source, count, detail });
  const saved = await extraction(add, runs, spans, settings);
  const documents = await briefings(add, docs, settings);
  const traced = await selectedSessions(date, Boolean(sessions), add, runs, spans, codexFile,settings);
  const receipt = { date, sessionTimeZone: 'Asia/Kolkata', counts: { runs: runs.length, spans: spans.length, docs: docs.length },
    extraction: saved, sessions: traced, documents, coverage, skips };
  return { runs, spans, docs, receipt };
}
