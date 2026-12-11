// Maintainer-only: regenerate trusted example HTML for the package's offline launcher.
import { writeFile } from 'node:fs/promises';
import { renderMarkdown } from '../lib/markdown.mjs';
import { demo } from './demo.mjs';
const compiled=demo.docs.map(({markdown})=>[markdown,renderMarkdown(markdown)]);
await writeFile(new URL('./demo-html.json',import.meta.url),JSON.stringify(compiled,null,2)+'\n');
