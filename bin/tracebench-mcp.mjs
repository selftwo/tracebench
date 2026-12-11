#!/usr/bin/env node
import { fileURLToPath } from 'node:url';
import { readFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { BenchError, openStore } from '../lib/store.mjs';
import { ELVES, openStudio } from '../lib/studio.mjs';

process.umask(0o077);

const root = fileURLToPath(new URL('..', import.meta.url));
const privateDb = join(root, 'data', 'local', 'tracebench.db');
const demoDb = join(root, 'data', 'demo', 'tracebench.db');
const studioPathFor = (db) =>
  process.env.TRACEBENCH_STUDIO_DB
    ? resolve(process.env.TRACEBENCH_STUDIO_DB)
    : `${db.replace(/\.db$/, '')}.studio.db`;

const ELF_IDS = ELVES.map((e) => e.id);

async function fileExists(path) {
  return stat(path).then(
    (s) => s.isFile(),
    (err) => {
      if (err.code === 'ENOENT') return false;
      throw err;
    }
  );
}

async function resolvePaths() {
  const useDemo = !process.env.TRACEBENCH_DB && !(await fileExists(privateDb));
  const dbPath = process.env.TRACEBENCH_DB ? resolve(process.env.TRACEBENCH_DB) : useDemo ? demoDb : privateDb;
  const studioPath = studioPathFor(dbPath);
  return { dbPath, studioPath, useDemo };
}

async function loadDemoIfEmpty(store) {
  if (store.health().counts.docs) return;
  const [{ demo }, cache] = await Promise.all([
    import('../examples/demo.mjs'),
    readFile(join(root, 'examples', 'demo-html.json'), 'utf8'),
  ]);
  const html = new Map(JSON.parse(cache));
  store.ingest(demo, (md) => html.get(md) ?? '');
}

/**
 * Strictly read-only & margin-collaboration tool catalog.
 * Structural Authoring Boundary: ZERO tools can create, update, overwrite, apply, or undo human prose.
 */
export const MCP_TOOLS = Object.freeze([
  {
    name: 'tracebench_list_queue',
    description: 'List local review queue items, decisions, and attention signals (read-only).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        filter: {
          type: 'string',
          enum: ['all', 'unread', 'read', 'pinned', 'changed', 'decisions'],
          description: 'Optional queue filter.',
        },
      },
    },
  },
  {
    name: 'tracebench_read_briefing',
    description: 'Read a local briefing by document ID, including sections and anchored notes (read-only).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['id'],
      properties: {
        id: { type: 'string', description: 'Briefing document ID (e.g. brief-r1).' },
      },
    },
  },
  {
    name: 'tracebench_list_runs',
    description: 'List recorded trace runs in the local archive with optional filters (read-only).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        kind: { type: 'string', enum: ['extraction', 'session'] },
        status: { type: 'string' },
        model: { type: 'string' },
        provider: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
        offset: { type: 'integer', minimum: 0 },
      },
    },
  },
  {
    name: 'tracebench_read_trace',
    description: 'Read a recorded trace run, its spans, and anchored annotations by run ID (read-only).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['id'],
      properties: {
        id: { type: 'string', description: 'Run ID.' },
      },
    },
  },
  {
    name: 'tracebench_list_drafts',
    description: 'List human writing drafts metadata (title, kind, revision, sourceRef) without mutating them (read-only).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {},
    },
  },
  {
    name: 'tracebench_read_draft',
    description: 'Read a human draft, its current revision, pinned reference clips, and agent margin items (read-only).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['id'],
      properties: {
        id: { type: 'string', description: 'Draft ID.' },
      },
    },
  },
  {
    name: 'tracebench_list_board',
    description: 'List spatial board cards, lanes, and pending agent margin items (read-only).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {},
    },
  },
  {
    name: 'tracebench_post_margin_note',
    description: 'Post a bounded margin note, question card, or research reply in the agent margin. Never edits human draft prose.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['text'],
      properties: {
        text: { type: 'string', description: 'Margin note body.' },
        kind: {
          type: 'string',
          enum: ['margin_comment', 'research_reply', 'question_card'],
          description: 'Margin item kind (default: margin_comment).',
        },
        draftId: { type: 'string', description: 'Optional draft ID to attach the margin note to.' },
        requestId: { type: 'string', description: 'Research request ID (required when kind is research_reply).' },
        elf: { type: 'string', enum: ELF_IDS, description: 'Optional Maggie Appleton elf reviewer personality.' },
        color: { type: 'string', enum: ['red', 'blue', 'amber'], description: 'Optional red/blue/amber highlight tone.' },
        quote: { type: 'string', description: 'Optional quoted passage from the draft.' },
        quoteRef: { type: 'string', description: 'Optional source reference or verbatim anchor.' },
      },
    },
  },
  {
    name: 'tracebench_propose_edit_mark',
    description: 'Propose a surgical red/blue/amber edit suggestion anchored to an exact substring and revision. Stored in the margin only — never mutates draft prose.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['draftId', 'quote', 'replacement'],
      properties: {
        draftId: { type: 'string', description: 'Target draft ID.' },
        baseRevision: { type: 'integer', minimum: 1, description: 'Draft revision to anchor against (defaults to current saved revision).' },
        quote: { type: 'string', description: 'Exact verbatim substring in the draft.' },
        replacement: { type: 'string', description: 'Proposed exact replacement string (empty string proposes deletion of quote).' },
        start: { type: 'integer', minimum: 0, description: 'Optional zero-based UTF-16 start offset; inferred if quote occurs uniquely.' },
        end: { type: 'integer', minimum: 0, description: 'Optional zero-based UTF-16 end offset.' },
        text: { type: 'string', description: 'Brief rationale shown in the margin.' },
        color: { type: 'string', enum: ['red', 'blue', 'amber'], description: 'Mark color (default: blue).' },
        elf: { type: 'string', enum: ELF_IDS, description: 'Optional elf reviewer personality.' },
        quoteRef: { type: 'string', description: 'Optional supporting source reference.' },
      },
    },
  },
  {
    name: 'tracebench_add_margin_card',
    description: 'Add a card strictly to "From the agent margin" on the Board. Humans choose whether to pin a copy onto their own board.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['text'],
      properties: {
        text: { type: 'string', description: 'Card body shown in From the agent margin.' },
        title: { type: 'string', description: 'Optional short heading prefixed onto the margin card.' },
        kind: { type: 'string', enum: ['margin_card', 'question_card', 'research_reply'], description: 'Margin card kind (default: margin_card).' },
        draftId: { type: 'string', description: 'Optional draft ID.' },
        requestId: { type: 'string', description: 'Optional research request ID.' },
        elf: { type: 'string', enum: ELF_IDS, description: 'Optional elf reviewer personality.' },
        color: { type: 'string', enum: ['red', 'blue', 'amber'] },
        quoteRef: { type: 'string', description: 'Optional source reference.' },
      },
    },
  },
]);

function filterQueue(items, filter) {
  if (!filter || filter === 'all') return items;
  if (filter === 'unread') return items.filter((i) => i.status === 'unread');
  if (filter === 'read') return items.filter((i) => i.status === 'seen' || i.status === 'done');
  if (filter === 'pinned') return items.filter((i) => i.pinned);
  if (filter === 'changed') return items.filter((i) => i.changed);
  if (filter === 'decisions') return items.filter((i) => i.kind === 'decision');
  return items;
}

function resolveAnchor(draftText, quote, start, end) {
  if (start != null && end != null) return { start, end };
  if (typeof quote !== 'string' || !quote.length) {
    throw new BenchError('USAGE', 'A non-empty quote is required to locate edit offsets');
  }
  const first = draftText.indexOf(quote);
  if (first < 0) throw new BenchError('CONFLICT', 'Quoted passage was not found verbatim in the saved draft');
  if (draftText.indexOf(quote, first + 1) >= 0) {
    throw new BenchError('USAGE', 'Quoted passage appears multiple times; supply explicit start and end UTF-16 offsets');
  }
  return { start: first, end: first + quote.length };
}

export function createMcpHandler({ store, studio }) {
  function callTool(name, args = {}) {
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      throw new BenchError('USAGE', 'Tool arguments must be an object');
    }
    switch (name) {
      case 'tracebench_list_queue': {
        const q = store.queue();
        return { signals: q.signals, items: filterQueue(q.items, args.filter) };
      }
      case 'tracebench_read_briefing':
        return store.doc(String(args.id ?? ''));
      case 'tracebench_list_runs':
        return store.list({
          kind: args.kind,
          status: args.status,
          model: args.model,
          provider: args.provider,
          limit: args.limit ?? 40,
          offset: args.offset ?? 0,
        });
      case 'tracebench_read_trace':
        return store.run(String(args.id ?? ''));
      case 'tracebench_list_drafts': {
        const snap = studio.snapshot();
        return { drafts: snap.drafts.map(({ text: _omit, ...meta }) => meta) };
      }
      case 'tracebench_read_draft': {
        const id = String(args.id ?? '');
        const snap = studio.snapshot();
        const draft = snap.drafts.find((d) => d.id === id);
        if (!draft) throw new BenchError('NOT_FOUND', 'Draft not found');
        return {
          draft,
          pins: snap.pins.filter((p) => p.draftId === id),
          marginItems: snap.items.filter((i) => i.draftId === id),
          requests: snap.requests.filter((r) => r.draftId === id),
        };
      }
      case 'tracebench_list_board': {
        const snap = studio.snapshot();
        return {
          boardMode: snap.prefs?.boardMode ?? 'lanes',
          cards: snap.cards,
          agentMargin: snap.items.filter((i) => ['margin_card', 'question_card', 'research_reply'].includes(i.kind)),
        };
      }
      case 'tracebench_post_margin_note': {
        const kind = args.kind ?? 'margin_comment';
        if (!['margin_comment', 'research_reply', 'question_card'].includes(kind)) {
          throw new BenchError('USAGE', 'Invalid margin note kind');
        }
        if (kind === 'research_reply' && !args.requestId) {
          throw new BenchError('USAGE', 'research_reply requires requestId');
        }
        return studio.margin({
          kind,
          draftId: args.draftId ?? null,
          requestId: args.requestId ?? null,
          text: args.text,
          elf: args.elf ?? null,
          color: args.color ?? null,
          quote: args.quote ?? null,
          quoteRef: args.quoteRef ?? null,
        });
      }
      case 'tracebench_propose_edit_mark': {
        const draftId = String(args.draftId ?? '');
        const snap = studio.snapshot();
        const draft = snap.drafts.find((d) => d.id === draftId);
        if (!draft) throw new BenchError('NOT_FOUND', 'Draft not found');
        const baseRevision = args.baseRevision ?? draft.revision;
        if (baseRevision !== draft.revision) {
          throw new BenchError('CONFLICT', `Draft is at revision ${draft.revision}, not ${baseRevision}`);
        }
        const { start, end } = resolveAnchor(draft.text, args.quote, args.start, args.end);
        if (draft.text.slice(start, end) !== args.quote) {
          throw new BenchError('CONFLICT', 'Quoted passage does not match the specified offsets');
        }
        return studio.margin({
          kind: 'suggestion',
          draftId: draft.id,
          baseRevision,
          start,
          end,
          quote: args.quote,
          replacement: args.replacement,
          text: args.text ?? 'Proposed edit mark',
          color: args.color ?? 'blue',
          elf: args.elf ?? null,
          quoteRef: args.quoteRef ?? null,
        });
      }
      case 'tracebench_add_margin_card': {
        const kind = args.kind ?? 'margin_card';
        if (!['margin_card', 'question_card', 'research_reply'].includes(kind)) {
          throw new BenchError('USAGE', 'Invalid margin card kind');
        }
        const text = args.title ? `${String(args.title).trim()}\n\n${args.text}` : args.text;
        return studio.margin({
          kind,
          draftId: args.draftId ?? null,
          requestId: args.requestId ?? null,
          text,
          elf: args.elf ?? null,
          color: args.color ?? 'amber',
          quoteRef: args.quoteRef ?? null,
        });
      }
      default:
        throw new BenchError('NOT_FOUND', `Unknown tool: ${name}`);
    }
  }

  function listResources() {
    const resources = [
      { uri: 'tracebench://queue', name: 'Review Queue', mimeType: 'application/json', description: 'Local review queue and signals' },
      { uri: 'tracebench://board', name: 'Studio Board', mimeType: 'application/json', description: 'Spatial board cards and agent margin' },
      { uri: 'tracebench://drafts', name: 'Drafts Index', mimeType: 'application/json', description: 'Human drafts metadata' },
    ];
    for (const d of store.docs().items) {
      resources.push({ uri: `tracebench://briefing/${d.id}`, name: d.title, mimeType: 'application/json', description: `Briefing (${d.collection})` });
    }
    for (const d of studio.snapshot().drafts) {
      resources.push({ uri: `tracebench://draft/${d.id}`, name: d.title, mimeType: 'application/json', description: `Human draft (${d.kind}, v${d.revision})` });
    }
    return { resources };
  }

  function readResource(uri) {
    if (typeof uri !== 'string') throw new BenchError('USAGE', 'Resource URI is required');
    let data;
    if (uri === 'tracebench://queue') data = store.queue();
    else if (uri === 'tracebench://board') data = callTool('tracebench_list_board', {});
    else if (uri === 'tracebench://drafts') data = callTool('tracebench_list_drafts', {});
    else if (uri.startsWith('tracebench://briefing/')) data = store.doc(uri.slice('tracebench://briefing/'.length));
    else if (uri.startsWith('tracebench://draft/')) data = callTool('tracebench_read_draft', { id: uri.slice('tracebench://draft/'.length) });
    else throw new BenchError('NOT_FOUND', `Unknown resource: ${uri}`);
    return { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(data, null, 2) }] };
  }

  function handleMessage(msg) {
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      return { jsonrpc: '2.0', id: msg?.id ?? null, error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request' } };
    }
    const isNotification = !Object.hasOwn(msg, 'id');
    try {
      let result;
      switch (msg.method) {
        case 'initialize':
          result = {
            protocolVersion: typeof msg.params?.protocolVersion === 'string' ? msg.params.protocolVersion : '2024-11-05',
            capabilities: { tools: {}, resources: {} },
            serverInfo: { name: 'tracebench-mcp', version: '0.1.0' },
          };
          break;
        case 'notifications/initialized':
        case 'notifications/cancelled':
          return null;
        case 'ping':
          result = {};
          break;
        case 'tools/list':
          result = { tools: MCP_TOOLS };
          break;
        case 'tools/call': {
          const toolName = msg.params?.name;
          const toolArgs = msg.params?.arguments ?? {};
          try {
            const payload = callTool(toolName, toolArgs);
            result = { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }], isError: false };
          } catch (err) {
            const message = err instanceof BenchError ? err.message : 'Local tool call failed';
            result = { content: [{ type: 'text', text: JSON.stringify({ error: message }) }], isError: true };
          }
          break;
        }
        case 'resources/list':
          result = listResources();
          break;
        case 'resources/read':
          result = readResource(msg.params?.uri);
          break;
        default:
          if (isNotification) return null;
          return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } };
      }
      return isNotification ? null : { jsonrpc: '2.0', id: msg.id, result };
    } catch (err) {
      if (isNotification) return null;
      const code = err instanceof BenchError ? (err.code === 'NOT_FOUND' ? -32004 : -32602) : -32603;
      return { jsonrpc: '2.0', id: msg.id, error: { code, message: err instanceof BenchError ? err.message : 'Internal server error' } };
    }
  }

  return { handleMessage };
}

async function runStdio() {
  const { dbPath, studioPath, useDemo } = await resolvePaths();
  const store = openStore(dbPath);
  if (useDemo) await loadDemoIfEmpty(store);
  // Structural Authoring Boundary: MCP ALWAYS opens studio with human:false so SQLite triggers forbid draft/card writes.
  const studio = openStudio(studioPath, { human: false });
  const { handleMessage } = createMcpHandler({ store, studio });

  let buffer = Buffer.alloc(0);
  let framing = 'ndjson';

  function writeMessage(payload) {
    if (!payload) return;
    const body = JSON.stringify(payload);
    if (framing === 'lsp') {
      const len = Buffer.byteLength(body, 'utf8');
      process.stdout.write(`Content-Length: ${len}\r\n\r\n${body}`);
    } else {
      process.stdout.write(`${body}\n`);
    }
  }

  function dispatchRaw(rawText) {
    const trimmed = rawText.trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      writeMessage({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      return;
    }
    writeMessage(handleMessage(msg));
  }

  function pump() {
    while (buffer.length > 0) {
      const preview = buffer.subarray(0, 64).toString('utf8');
      if (/^Content-Length:/i.test(preview)) {
        framing = 'lsp';
        const sepIdx = buffer.indexOf('\r\n\r\n');
        if (sepIdx < 0) return;
        const header = buffer.subarray(0, sepIdx).toString('utf8');
        const match = /Content-Length:\s*(\d+)/i.exec(header);
        if (!match) {
          buffer = buffer.subarray(sepIdx + 4);
          continue;
        }
        const length = Number(match[1]);
        const bodyStart = sepIdx + 4;
        if (buffer.length < bodyStart + length) return;
        const body = buffer.subarray(bodyStart, bodyStart + length).toString('utf8');
        buffer = buffer.subarray(bodyStart + length);
        dispatchRaw(body);
      } else {
        const nlIdx = buffer.indexOf(0x0a);
        if (nlIdx < 0) return;
        const line = buffer.subarray(0, nlIdx).toString('utf8');
        buffer = buffer.subarray(nlIdx + 1);
        dispatchRaw(line);
      }
    }
  }

  process.stdin.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    pump();
  });

  const cleanup = () => {
    try { studio.close(); } catch {}
    try { store.close(); } catch {}
  };
  process.stdin.on('end', () => {
    if (buffer.length > 0) dispatchRaw(buffer.toString('utf8'));
    cleanup();
  });
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.once(sig, () => {
      cleanup();
      process.exit(0);
    });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runStdio();
}
