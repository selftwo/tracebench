import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { BenchError, exportNotes, formatHandoff } from './store.mjs';

const mime = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.ico':'image/x-icon','.png':'image/png','.woff2':'font/woff2'};
const csp = "default-src 'none'; script-src 'self' 'sha256-qBx59qKKvVtUSIsEMCU8ixUk9HVm+eWndKoyqFbFvxE='; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
const json = (res,status,value) => { res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(value)); };
const error = (res,status,message) => json(res,status,{ok:false,error:{message}});
const bad = message => { throw new BenchError('USAGE',message); };

async function body(req) {
  const chunks=[]; let n=0;
  for await (const chunk of req.iterator({destroyOnReturn:false})) {
    n+=chunk.length;
    if (n>65_536) { req.resume(); bad('Request body exceeds 64 KiB'); }
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString()); }
  catch { bad('Invalid JSON'); }
}

export function serve(store, dist, studio=null) {
  const root = resolve(dist);
  const studioCapability=randomBytes(32).toString('base64url');
  const server = createServer(async (req,res) => {
    res.setHeader('Content-Security-Policy',csp);
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('X-Frame-Options','DENY');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Cache-Control','no-store');
    const host = `127.0.0.1:${server.address().port}`;
    const origin = `http://${host}`;
    if (req.headers.host!==host) return error(res,421,'Use the Tracebench loopback address');
    if (req.headers['sec-fetch-site']==='cross-site' || (req.headers.origin && req.headers.origin!==origin)) return error(res,403,'Cross-origin access is blocked');
    try {
      const url = new URL(req.url,origin);
      if (url.origin!==origin) return error(res,421,'Invalid request target');
      const args = Object.fromEntries(url.searchParams);
      const path = url.pathname;
      if (path.startsWith('/api/studio') && studio) {
        if (req.method==='GET' && path==='/api/studio/session') return json(res,200,{capability:studioCapability});
        if (req.method==='GET' && path==='/api/studio') return json(res,200,studio.snapshot());
        if (req.method==='GET' && path==='/api/studio/history') return json(res,200,studio.history(args.id ?? ''));
        if (req.method==='POST' && path==='/api/studio') {
          if (req.headers.origin!==origin || req.headers['x-tracebench-studio']!==studioCapability || !/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) return error(res,403,'Use the writing interface to edit your draft');
          return json(res,200,studio.human(await body(req)));
        }
        if (req.method==='POST' && path==='/api/studio/elf') {
          if (req.headers.origin!==origin || req.headers['x-tracebench-studio']!==studioCapability || !/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) return error(res,403,'Same-origin studio session required');
          return json(res,200,studio.runElf(await body(req)));
        }
      }
      if (req.method==='POST' && ['/api/annotations','/api/queue','/api/sections','/api/handoff/checkpoint'].includes(path)) {
        if (req.headers.origin!==origin || !/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) return error(res,403,'Same-origin JSON required');
        const input=await body(req);
        if (path==='/api/queue') return json(res,200,{item:store.updateQueue(input)});
        if (path==='/api/sections') return json(res,200,{section:store.markSectionSeen(input)});
        if (path==='/api/handoff/checkpoint') {store.markHandoff(input?.watermark);return json(res,200,{ok:true});}
        return json(res,201,{annotation:store.annotate(input)});
      }
      if (req.method!=='GET' && req.method!=='HEAD') return error(res,405,'Method not allowed');
      if (path==='/api/health') return json(res,200,store.health());
      if (path==='/api/runs') return json(res,200,store.list(args));
      if (path==='/api/filters') return json(res,200,store.filters());
      if (path==='/api/run') return json(res,200,store.run(args.id ?? ''));
      if (path==='/api/docs') return json(res,200,store.docs());
      if (path==='/api/doc') return json(res,200,store.doc(args.id ?? ''));
      if (path==='/api/search') return json(res,200,store.search(args.q));
      if (path==='/api/compare') return json(res,200,store.compare(args.a ?? '',args.b ?? ''));
      if (path==='/api/annotations') return json(res,200,{items:store.notes()});
      if (path==='/api/queue') return json(res,200,store.queue());
      if (path==='/api/handoff') {
        const data=store.handoff({sinceLast:args.sinceLast==='1'});
        res.setHeader('X-Tracebench-Watermark',String(data.watermark));
        res.setHeader('X-Tracebench-Since',data.since==null?'none':String(data.since));
        if (args.format==='md') {
          res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8'});
          return res.end(formatHandoff(data,'md'));
        }
        if (args.format && args.format!=='json') bad('Unknown handoff format');
        return json(res,200,data);
      }
      if (path==='/api/export') {
        const format=args.format ?? 'md';
        const text=exportNotes(store.notes(),format);
        res.writeHead(200,{'Content-Type':format==='md'?'text/markdown; charset=utf-8':'application/json; charset=utf-8','Content-Disposition':`attachment; filename="tracebench-notes.${format}"`});
        return res.end(text);
      }
      if (path==='/favicon.ico') { res.writeHead(204);return res.end(); }
      if (path!=='/' && !/^\/assets\/[\w.-]+$/.test(path)) return error(res,404,'Not found');
      const file = resolve(root,path==='/'?'index.html':path.slice(1));
      if (!file.startsWith(root+sep) || !mime[extname(file)]) return error(res,404,'Not found');
      const content = await readFile(file);
      res.writeHead(200,{'Content-Type':mime[extname(file)],'Content-Length':content.length});
      res.end(req.method==='HEAD' ? undefined : content);
    } catch (e) {
      if (res.destroyed) return;
      if (e.code==='ENOENT') return error(res,404,'Build not found; run npm run build before going offline');
      if (e instanceof BenchError) return error(res,e.code==='NOT_FOUND'?404:e.code==='CONFLICT'?409:e.code==='FORBIDDEN'?403:400,e.message);
      console.error('Tracebench request failed:',e.code ?? e.name);
      return error(res,500,'Local request failed');
    }
  });
  server.requestTimeout=15000;
  server.headersTimeout=5000;
  return server;
}
