import MarkdownIt from 'markdown-it';

// No raw HTML, external links, media, or source-controlled attributes.
const md = new MarkdownIt({html:false, linkify:false, typographer:false});
md.renderer.rules.link_open = () => '';
md.renderer.rules.link_close = () => '';
md.renderer.rules.image = (tokens, i) => md.utils.escapeHtml(tokens[i].content);
export function renderMarkdown(text) { return md.render(text); }
