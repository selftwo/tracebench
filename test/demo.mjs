import {resolve} from 'node:path';
import {openStore} from '../lib/store.mjs';
import {renderMarkdown} from '../lib/markdown.mjs';
import {demo} from './fixtures/demo.mjs';
process.umask(0o077);
const path=resolve('data','demo','tracebench.db');
const db=openStore(path);
try {db.ingest(demo,renderMarkdown);} finally {db.close();}
console.log('Synthetic archive prepared. Launch with:');
console.log('TRACEBENCH_DB=data/demo/tracebench.db ./bench start');
