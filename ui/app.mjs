import { initialState, transition } from './state.mjs';
import { prepareReader, setDensity, moveBlock, activeBlock, locateHeading, restoreBlock } from './reader.mjs';
import { queueItems, queueShell } from './queue.mjs';
import './reader.css';
import './queue.css';
import { mountWriting } from './studio.mjs';
import { mountBoard } from './board.mjs';
import { formatDate, plural, shortcutLabel } from './format.mjs';
import './studio.css';
import './board.css';
import './studio-shell.css';

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ms = value => value === null || value === undefined || !Number.isFinite(Number(value)) ? 'Timing unavailable' : `${Number(value).toLocaleString(undefined, { maximumFractionDigits: 1 })} ms`;
const date = formatDate;
let savedDensities={};
try { savedDensities=JSON.parse(localStorage.getItem('tracebench.densities') ?? '{}') || {}; } catch { /* Optional. */ }
let state = { ...initialState, theme: document.documentElement.dataset.theme || 'light' };
let generation = 0;
let visibleQueue = [];
let currentDoc = null;
let activeQueue = null;
let queueBusy = false;
let currentRun = null;
let currentSpans = [];
let currentAnnotations = [];
let pendingNote = null;
let searchParent = null;
const workspace = $('#workspace');
const writing=$('#studio-writing');
const studioColumns=$('#studio-columns');
const desktop=matchMedia('(min-width:1280px)');
let writingPreference, writingController, pendingDraftId, studioMountKey, studioMountCount=0, queueExpanded=false, rambleMode=false;
try {writingPreference=localStorage.getItem('tracebench.writing');}catch{}
let studioCapability;
const studioGet=()=>api('studio');
const studioHistory=id=>api('studio/history',{id});
async function studioPost(endpoint, input) {
  studioCapability ??= (await api('studio/session')).capability;
  const url=new URL(endpoint,location.origin);
  const response=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json','X-Tracebench-Studio':studioCapability},body:JSON.stringify(input)});
  const payload=await response.json();
  if (!response.ok) {
    if(response.status===403) studioCapability=null;
    throw Error(payload.error?.message ?? payload.error ?? 'Could not save locally');
  }
  return payload;
}
const studioAct=input=>studioPost('/api/studio',input);
const studioElf=input=>studioPost('/api/studio/elf',input);
function syncThemeLabel() {
  const dark=state.theme==='dark';
  const name=$('#theme-name');
  if(name) name.textContent=dark?'Warm Charcoal':'Paper & Ink';
  const btn=$('#theme');
  if(btn) btn.textContent=dark?'Paper & Ink':'Warm Charcoal';
}
function setRamble(next) {
  rambleMode=Boolean(next);
  document.documentElement.dataset.ramble=rambleMode?'on':'off';
  if (rambleMode) {
    if (!['docs','runs','compare'].includes(state.view)) dispatch({type:'NAVIGATE',view:'docs'});
    setWriting(true);
    writingController?.focus?.();
  }
  writingController?.setRamble?.(rambleMode);
}
function studioSource() {
  if(state.view==='docs' && currentDoc) return {type:'doc',id:currentDoc.id,title:currentDoc.title};
  const span=state.view==='runs' && currentSpans.find(s=>s.id===state.selectedSpan);
  return span ? {type:'span',id:span.id,runId:currentRun.id,title:span.label ?? currentRun.title} : null;
}
function setWriting(open) {
  writingPreference=open?'open':'closed';
  try{localStorage.setItem('tracebench.writing',writingPreference);}catch{}
  syncStudio();
}
function applyQueueVisibility() {
  studioColumns.dataset.queue=queueExpanded?'open':'closed';
  $('#queue-toggle')?.setAttribute('aria-expanded',String(queueExpanded));
}
function syncStudio() {
  const usable=['docs','runs','compare'].includes(state.view);
  const open=usable && (writingPreference==='open' || (writingPreference!=='closed' && desktop.matches));
  writing.hidden=!open;
  studioColumns.dataset.writing=open?'open':'closed';
  applyQueueVisibility();
  const toggle=$('#studio-toggle');
  toggle.hidden=!usable;
  toggle.setAttribute('aria-expanded',String(open));
  if (!open) return;
  const next=studioSource();
  const key=next ? `${next.type}:${next.id}` : 'scratchpad';
  if (writingController?.setSource) {
    if (studioMountKey!==key) writingController.setSource(next);
    studioMountKey=key;
    if(pendingDraftId) {writingController.openDraft?.(pendingDraftId);pendingDraftId=null;}
    return;
  }
  if ((studioMountKey===key && !pendingDraftId)) return;
  const mount=++studioMountCount;
  studioMountKey=key;
  writingController?.dispose?.();
  writingController=null;
  const selected=pendingDraftId;pendingDraftId=null;
  Promise.resolve(mountWriting(writing,{source:next,draftId:selected,get:studioGet,history:studioHistory,act:studioAct,runElf:studioElf,ramble:rambleMode,onRamble:setRamble,onSource:openStudioSource})).then(controller=>{
    if(mount===studioMountCount) {writingController=controller; if(selected) controller?.openDraft?.(selected);}
  }).catch(()=>{if(mount===studioMountCount) writing.textContent='The local writing pane could not be loaded.';});
}
async function openStudioDraft(id) {
  pendingDraftId=id;
  if(state.view==='board') await dispatch({type:'NAVIGATE',view:'docs'});
  setWriting(true);
}
async function openStudioSource(ref) {
  if (ref?.type==='doc') {
    await dispatch({type:'SELECT_DOC',id:ref.id});
    const reader=$('#reader');
    const section=reader && $$('[data-section-key]',reader).find(el=>el.dataset.sectionKey===ref.sectionId);
    if(section) { setReadingDensity('full',false); section.scrollIntoView({block:'center'}); }
    else if(reader && ref.quote) {
      const target=$$('[data-review-block]',reader).find(el=>el.textContent.includes(ref.quote));
      if (target) {setReadingDensity('full',false); restoreBlock(reader,target.id);target.scrollIntoView({block:'center'});}
    }
  } else if(ref?.type==='span' && ref.runId) await dispatch({type:'SELECT_RUN',id:ref.runId,spanId:ref.id});
}
function makePinnedRef(root,base,selection) {
  let selected=selectionAnchor(root,selection);
  const node=selected && selection.rangeCount ? selection.getRangeAt(0).startContainer : null;
  const block=node?.parentElement?.closest('[data-review-block]') ?? activeBlock(root) ?? root.querySelector('[data-review-block]');
  if(!selected){
    const range=document.createRange();range.selectNodeContents(block ?? root);
    selected=quoteRange(root,range);
  }
  const sectionId=block?.closest('[data-reader-section]')?.dataset.sectionKey;
  return {...base,quote:selected?.quote ?? '',...(sectionId?{sectionId}:{}),createdAt:new Date().toISOString()};
}
async function savePinnedRef(ref) {
  if(!ref?.quote) return;
  try {
    await studioAct({action:'pin',kind:'quote',title:ref.title,body:ref.quote,sourceRef:ref,lane:'Inbox'});
    setWriting(true);
    if(writingController?.refresh) await writingController.refresh();
    else { studioMountKey=null;syncStudio(); }
    notice('Pinned with a source link.');
  } catch(error) {notice(error.message);}
}
function addPinButton(after,root,base){
  const button=document.createElement('button');
  button.type='button';button.className='quote-pin';button.draggable=true;button.textContent='Pin to Notes';button.dataset.testid='studio-pin-source';
  button.onpointerdown=e=>e.preventDefault();
  button.onclick=()=>savePinnedRef(makePinnedRef(root,base(),window.getSelection()));
  const drag=(event)=>{if(event.dataTransfer){
    const ref=makePinnedRef(root,base(),window.getSelection());
    if (ref.quote) {event.dataTransfer.setData('application/x-tracebench-quote',JSON.stringify(ref));event.dataTransfer.effectAllowed='copy';}
  }};
  button.ondragstart=drag;
  root.ondragstart=drag;
  after.after(button);
}

async function api(path, params, options) {
  const url = new URL(`/api/${path}`, location.origin);
  for (const [key, value] of Object.entries(params || {})) if (value !== '' && value !== null && value !== undefined) url.searchParams.set(key, value);
  const response = await fetch(url, options);
  if (!response.ok) throw new Error(`Local archive request failed (${response.status}).`);
  return response.json();
}
function notice(text = '') { $('#notice').textContent = text; }
function locationSnapshot() {
  const {history,theme,...place}=state;
  const reader=$('#reader');
  const block=reader && activeBlock(reader);
  return {state:place,x:window.scrollX,y:window.scrollY,readerTop:reader?.scrollTop ?? 0,blockId:block?.id ?? null,
    expanded:reader ? $$('[data-reader-section]',reader).filter(el=>el.dataset.expanded==='true').map(el=>el.dataset.readerSection):[]};
}
async function dispatch(event) {
  if (event.type==='NAVIGATE' && !['docs','runs','compare'].includes(event.view) && rambleMode) setRamble(false);
  const before=state, previous=event.type==='BACK' ? state.history.at(-1) : null;
  if (event.type==='BACK' && !previous) return;
  let next=transition(state,event);
  if (event.type==='SELECT_DOC' && next.selectedDoc!==before.selectedDoc) next=transition(next,{type:'DENSITY',density:savedDensities[next.selectedDoc]==='scan'?'scan':'full'});
  if (event.type!=='BACK' && (before.view!==next.view || before.selectedDoc!==next.selectedDoc || before.queueId!==next.queueId || before.selectedRun!==next.selectedRun)) {
    state={...next,history:transition(before,{type:'PUSH_LOCATION',location:locationSnapshot()}).history};
    window.scrollTo(0,0);
  } else state=next;
  const back=$('#reader-back');
  back.hidden=!state.history.length;
  if (!back.hidden) back.textContent='← '+({docs:'Briefings',runs:'Runs',notes:'Notes',search:'Search',compare:'Compare',board:'Board'})[state.history.at(-1).state.view];
  await render();
  if (previous) restoreLocation(previous);
}
function restoreLocation(place) {
  const reader=$('#reader');
  if (reader) {
    for (const section of $$('[data-reader-section]',reader)) {
      const open=place.expanded.includes(section.dataset.readerSection);
      if (open!==(section.dataset.expanded==='true')) section.querySelector('.reader-section-toggle')?.click();
    }
    if (place.blockId) restoreBlock(reader,place.blockId);
    reader.scrollTop=place.readerTop;
  }
  window.scrollTo(place.x,place.y);
}
function bind(selector, action, root = workspace) { $$(selector, root).forEach(el => el.addEventListener('click', () => action(el))); }
const empty = message => `<div class="empty">${esc(message)}</div>`;
function annotationHTML(items) {
  return items.length ? items.map(a => `<article class="annotation" data-testid="annotation-item"><span class="annotation-kind">${esc(a.kind ?? 'note')}</span><span class="badge">${esc(a.tag || 'untagged')}</span>${a.quote ? `<blockquote>${esc(a.quote)}</blockquote>` : ''}<p>${esc(a.note)}</p><div class="meta"><span>${esc(date(a.createdAt))}</span><button class="note-jump" data-target-type="${esc(a.targetType)}" data-target-id="${esc(a.targetId)}" data-parent-id="${esc(a.parentId)}" data-source-location="${esc(a.sourceLocation)}">Open ${a.targetType === 'doc' ? 'briefing' : 'span'}</button></div></article>`).join('') : '<p class="muted">No notes yet. Select text to keep a passage, or add a note to this item.</p>';
}
function bindNoteJumps(root = workspace) {
  bind('[data-target-type]', async el => {
    if (el.dataset.targetType === 'doc') {
      await dispatch({ type: 'SELECT_DOC', id: el.dataset.targetId });
      const block = el.dataset.sourceLocation && document.getElementById(el.dataset.sourceLocation);
      if (block) { setReadingDensity('full',false); block.scrollIntoView({block:'center'}); }
      return;
    }
    const parent = el.dataset.parentId || currentRun?.id;
    if (parent) return dispatch({ type: 'SELECT_RUN', id: parent, spanId: el.dataset.targetId });
    notice('This span is not available in the current archive.');
  }, root);
}
function openNote(targetType, targetId, quote = '', anchor = '', sourceLocation = '') {
  pendingNote = { targetType, targetId, quote, anchor, sourceLocation };
  $('#note-kind').value='note';
  $('#note-quote').textContent = quote || `Note on this ${targetType === 'doc' ? 'briefing' : 'span'}`;
  $('#note-text').value = '';
  $('#note-tag').value = '';
  $('#note-dialog').showModal();
  $('#note-text').focus();
}
function selectionAnchor(root, selection) {
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return null;
  return quoteRange(root,range);
}
function quoteRange(root, range) {
  const prefix = root.ownerDocument.createRange();
  prefix.selectNodeContents(root);
  prefix.setEnd(range.startContainer, range.startOffset);
  const raw=range.toString();
  const quote=raw.trimStart().slice(0,8000).trimEnd();
  if (!quote) return null;
  const start=prefix.toString().length + raw.length-raw.trimStart().length;
  return {quote,anchor:JSON.stringify({start,end:start+quote.length})};
}
function highlight(root, notes) {
  // Offsets refer to textContent, never HTML. Reverse order keeps offsets stable.
  const ranges = notes.map(a => {
    try {
      const anchor = JSON.parse(a.anchor);
      if (Number.isInteger(anchor.start) && Number.isInteger(anchor.end) && anchor.start >= 0 && anchor.end > anchor.start && root.textContent.slice(anchor.start, anchor.end) === a.quote) return { ...anchor, note: a };
    } catch { /* Older notes may have no offset anchor. */ }
    const start = a.quote ? root.textContent.indexOf(a.quote) : -1;
    return start >= 0 ? { start, end: start + a.quote.length, note: a } : null;
  }).filter(Boolean).sort((a, b) => b.start - a.start);
  for (const item of ranges) {
    const walker = root.ownerDocument.createTreeWalker(root, 4);
    const parts = [];
    let at = 0, node;
    while ((node = walker.nextNode())) { parts.push({ node, start: at, end: at + node.length }); at += node.length; }
    for (const part of parts) {
      const from = Math.max(part.start,item.start), to = Math.min(part.end,item.end);
      if (to <= from) continue;
      const range = root.ownerDocument.createRange();
      range.setStart(part.node,from-part.start);
      range.setEnd(part.node,to-part.start);
      const mark = root.ownerDocument.createElement('mark');
      mark.title = [item.note.tag, item.note.note].filter(Boolean).join(': ');
      mark.dataset.annotationId = item.note.id;
      range.surroundContents(mark);
    }
  }
}

async function render() {
  const token = ++generation;
  notice();
  const titles = { docs: 'Briefings', runs: 'Runs', compare: 'Compare', notes: 'Notes', search: 'Search', board:'Board' };
  $('#page-title').textContent = titles[state.view];
  document.title = 'Tracebench';
  $$('[data-view]').forEach(button => { button.classList.toggle('active', button.dataset.view === state.view); button.setAttribute('aria-current', button.dataset.view === state.view ? 'page' : 'false'); });
  $('#compare-count').textContent = `${state.compareIds.length} / 2`;
  workspace.setAttribute('aria-busy', 'true');
  try {
    if (state.view === 'docs') await renderDocs(token);
    if (state.view === 'runs') await renderRuns(token);
    if (state.view === 'compare') await renderCompare(token);
    if (state.view === 'notes') await renderNotes(token);
    if (state.view === 'search') await renderSearch(token);
    if (state.view === 'board') {
      const board=document.createElement('div');workspace.replaceChildren(board);
      await mountBoard(board,{get:studioGet,act:studioAct,onSource:openStudioSource,onDraft:openStudioDraft});
    }
    syncStudio();
  } catch (error) {
    if (token === generation) { notice(error.message); workspace.innerHTML = `${empty('The local archive could not be loaded. Make sure Tracebench is running.')}<button id="retry">Retry</button>`; $('#retry').onclick = render; }
  } finally { if (token === generation) workspace.setAttribute('aria-busy', 'false'); }
}

function setReadingDensity(next,remember=true) {
  state=transition(state,{type:'DENSITY',density:next});
  const reader=$('#reader');
  if(reader) setDensity(reader,next);
  for (const mode of ['scan','full']) $('#density-'+mode)?.setAttribute('aria-pressed',String(mode===next));
  if (remember && state.selectedDoc) try { savedDensities[state.selectedDoc]=next; localStorage.setItem('tracebench.densities',JSON.stringify(savedDensities)); } catch { /* Optional. */ }
}
function openQueueItem(item) { if (item) return dispatch({type:'SELECT_DOC',id:item.docId,queueId:item.id}); }
async function changeQueue(action,value) {
  if (!activeQueue || queueBusy) return;
  const place=locationSnapshot(), id=activeQueue.id;
  queueBusy=true;
  try {
    await api('queue',null,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id,action,value})});
    if (state.view==='docs' && activeQueue?.id===id) { await render();restoreLocation(place); }
  } catch (error) { notice(error.message); }
  finally { queueBusy=false; }
}
function markSeen() { if (activeQueue) return changeQueue(activeQueue.changed || activeQueue.status==='unread' ? 'seen' : 'unread'); }
function noteFromReader() {
  const reader=$('#reader');
  if (!reader || !currentDoc) return;
  const sel=window.getSelection();
  const selected=selectionAnchor(reader,sel);
  const node=selected && sel.rangeCount ? sel.getRangeAt(0).startContainer : null;
  const block=(node && node.parentElement?.closest('[data-review-block]')) || activeBlock(reader) || $$('[data-review-block]',reader).find(el=>el.getClientRects().length);
  let anchor=selected;
  if (!anchor && block && reader.contains(block)) {
    const range=document.createRange();
    range.selectNodeContents(block);
    anchor=quoteRange(reader,range);
  }
  const section=block?.closest('[data-reader-section]')?.dataset.sectionKey;
  if (section && anchor) { const offsets=JSON.parse(anchor.anchor); anchor={...anchor,anchor:JSON.stringify({...offsets,sectionId:section})}; }
  openNote('doc',currentDoc.id,anchor?.quote,anchor?.anchor,block?.id ?? '');
}
function applySectionReceipts(reader,docId,receipts) {
  const containers=$$(':scope > [data-reader-section]',reader);
  const labels={unread:'Mark section seen',seen:'Section seen',changed_since_seen:'Changed since seen · mark seen'};
  for (const entry of receipts) {
    const section=containers[entry.index];
    if (!section) continue;
    section.dataset.sectionKey=entry.id;
    const button=document.createElement('button');
    button.type='button'; button.className='section-receipt';
    function show(receipt) {
      button.dataset.sectionStatus=receipt.status;
      button.dataset.label=labels[receipt.status] ?? labels.unread;
      button.setAttribute('aria-label',button.dataset.label);
      button.title=receipt.seenAt ? `Last seen ${date(receipt.seenAt)}` : 'Not yet marked seen';
      button.disabled=receipt.status==='seen';
    }
    show(entry);
    const heading=section.querySelector(':scope > h1,:scope > h2,:scope > h3');
    if (heading) heading.after(button); else section.prepend(button);
    button.onclick=async()=>{
      button.disabled=true;
      try {
        const response=await api('sections',null,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({docId,sectionId:entry.id})});
        show(response.section);
      } catch(error) {button.disabled=false;notice(error.message);}
    };
  }
}
function openEvidence(citation) {
  const value=String(citation);
  const unbracketed=value.replace(/^\[|\]$/g,'');
  const reader=$('#reader');
  const row=reader && $$('tr',reader).find(el=>[...el.cells].some(cell=>[value,unbracketed].includes(cell.textContent.trim())));
  if (row) {
    if (!row.getClientRects().length) setReadingDensity('full');
    row.scrollIntoView({block:'center'});row.tabIndex=-1;row.focus({preventScroll:true});
  } else {
    notice('No exact local link for '+value+'. Search the archive for related evidence.');
  }
}
async function renderDocs(token) {
  const [listing, queue] = await Promise.all([api('docs'),api('queue')]);
  if (token !== generation) return;
  const docs=new Map(listing.items.map(d=>[d.id,d]));
  const items=queue.items;
  visibleQueue=queueItems(items,state.queueFilter);
  activeQueue=items.find(i=>i.id===state.queueId) ?? items.find(i=>i.docId===state.selectedDoc) ?? (!state.selectedDoc ? visibleQueue[0] ?? items[0] : null);
  const id=activeQueue?.docId ?? state.selectedDoc;
  if (activeQueue && state.queueId!==activeQueue.id) {
    if (state.selectedDoc!==activeQueue.docId) state=transition(state,{type:'DENSITY',density:savedDensities[activeQueue.docId]==='scan'?'scan':'full'});
    state=transition(state,{type:'SELECT_DOC',id:activeQueue.docId,queueId:activeQueue.id});
  }
  const result=docs.has(id) ? await api('doc',{id}) : null;
  if (token !== generation) return;
  currentDoc=result?.doc ?? null;
  const notes=result?.annotations ?? [];
  workspace.innerHTML=queueShell({items,signals:queue.signals,list:visibleQueue,active:activeQueue,docs,filter:state.queueFilter,doc:currentDoc,density:state.density,notes,showNotes:annotationHTML});
  bind('[data-queue-id]',el=>openQueueItem(items.find(i=>i.id.toLowerCase()===el.dataset.queueId)));
  bind('[data-queue-filter]',el=>{queueExpanded=true;dispatch({type:'QUEUE_FILTER',filter:el.dataset.queueFilter});});
  $('#queue-filter').onchange=e=>dispatch({type:'QUEUE_FILTER',filter:e.target.value});
  $('#queue-toggle').onclick=()=>{queueExpanded=!queueExpanded;applyQueueVisibility();};
  applyQueueVisibility();
  const i=visibleQueue.findIndex(item=>item.id===activeQueue?.id);
  $('#prev-doc').onclick=()=>openQueueItem(visibleQueue[i-1]);
  $('#next-doc').onclick=()=>openQueueItem(visibleQueue[i+1]);
  if (activeQueue) {
    $('#mark-seen').onclick=markSeen;
    $('#pin-item').onclick=()=>changeQueue('pin',!activeQueue.pinned);
    const choice=$('#review-decision'); if(choice) choice.onchange=e=>changeQueue('decision',e.target.value || null);
    const done=$('#mark-done'); if(done) done.onclick=()=>changeQueue(activeQueue.status==='done'?'seen':'done');
    $('#open-traces').onclick=()=>dispatch({type:'NAVIGATE',view:'runs'});
  }
  if (!currentDoc) return;
  const reader=$('#reader');
  reader.innerHTML=currentDoc.html;
  highlight(reader,notes);
  prepareReader(reader,{density:state.density,onEvidence:openEvidence});
  applySectionReceipts(reader, currentDoc.id, result.sections ?? []);
  const heading=activeQueue?.focusHeading ? locateHeading(reader,activeQueue.focusHeading) : null;
  if (heading && document.activeElement!==heading) heading.focus({preventScroll:true});
  if (searchParent?.type==='doc' && String(searchParent.id)===String(currentDoc.id)) {
    const term=state.query.trim().toLowerCase().split(/\s+/)[0];
    const walker=document.createTreeWalker(reader,4); let text;
    while ((text=walker.nextNode())) if (term && text.textContent.toLowerCase().includes(term)) {
      if (!text.parentElement.getClientRects().length) setReadingDensity('full',false);
      text.parentElement.scrollIntoView({block:'center'});break;
    }
    searchParent=null;
  }
  $('#density-scan').onclick=()=>setReadingDensity('scan');
  $('#density-full').onclick=()=>setReadingDensity('full');
  $('#doc-note').onpointerdown=e=>e.preventDefault();
  $('#doc-note').onclick=noteFromReader;
  addPinButton($('#doc-note'),reader,()=>({type:'doc',id:currentDoc.id,title:currentDoc.title}));
  bindNoteJumps();
}

async function renderRuns(token) {
  const params = { ...state.filters, limit: state.limit, offset: state.offset };
  const [listing,filters] = await Promise.all([api('runs',params),api('filters')]);
  const result = state.selectedRun ? await api('run', { id: state.selectedRun }) : null;
  if (token !== generation) return;
  currentRun = result?.run ?? null;
  currentSpans = result?.spans ?? [];
  currentAnnotations = result?.annotations ?? [];
  const filterLabels = { model: 'Model', provider: 'Provider', status: 'Status', date: 'Date', minMs: 'Min ms', maxMs: 'Max ms', kind: 'Kind' };
  workspace.innerHTML = `<div class="filters">${Object.entries(filterLabels).map(([key, label]) => `<label>${label}<input aria-label="${label}" data-filter="${key}" value="${esc(state.filters[key])}" type="${key === 'date' ? 'date' : key.endsWith('Ms') ? 'number' : 'text'}" ${key.endsWith('Ms') ? 'min="0"' : ''} placeholder="Any"></label>`).join('')}</div><div class="summary"><span class="muted">${plural(listing.total, 'run', 'runs')} · ${state.offset + (listing.items.length ? 1 : 0)}–${state.offset + listing.items.length} shown</span><button id="compare-open" ${state.compareIds.length !== 2 ? 'disabled' : ''}>Compare selected (${state.compareIds.length}/2)</button></div><div class="run-layout"><section class="panel"><div class="panel-heading"><h2>Recorded runs</h2><span class="meta">Compare two sessions or matching PDFs</span></div><div class="list">${listing.items.map(run => `<div class="run-row"><button class="list-row ${String(run.id) === String(state.selectedRun) ? 'selected' : ''}" data-testid="run-row" data-run="${esc(run.id)}"><strong>${esc(run.title || run.id)}</strong><div class="meta"><span>${esc(run.model || 'Model unknown')}</span><span>${esc(run.status || 'Status unknown')}</span><span>${ms(run.durationMs)}</span></div><div class="meta">${esc(date(run.startedAt))}</div></button><label class="check"><input type="checkbox" data-compare="${esc(run.id)}" aria-label="Compare ${esc(run.title || run.id)}" ${state.compareIds.includes(run.id) || state.compareIds.includes(String(run.id)) ? 'checked' : ''}></label></div>`).join('') || empty('No runs match these filters.')}</div><div class="pager"><button id="prev-page" ${state.offset <= 0 ? 'disabled' : ''}>Previous</button><span class="meta">Page ${Math.floor(state.offset / state.limit) + 1}</span><button id="next-page" ${state.offset + state.limit >= listing.total ? 'disabled' : ''}>Next</button></div></section><section class="panel" id="run-detail">${result ? runDetailHTML(result) : empty('Open a run to inspect its recorded steps. Missing times stay missing.')}</section></div>`;
  const chipBar=document.createElement('div');chipBar.className='failure-chips';
  chipBar.setAttribute('aria-label','Filter by recorded failure or review status');
  chipBar.innerHTML=(filters.failureCode ?? []).filter(code=>!['ok','recorded','verified','auto_accepted'].includes(code)).map(code=>`<button class="badge" data-failure="${esc(code)}" aria-pressed="${state.filters.failureCode===code}">${esc(code.replaceAll('_',' '))}</button>`).join(' ')+` <button class="badge" id="retry-filter" aria-pressed="${state.filters.hasRetry==='yes'}">Recorded retry</button>`;
  $('.filters').after(chipBar);
  bind('[data-failure]',el=>dispatch({type:'SET_FILTER',key:'failureCode',value:state.filters.failureCode===el.dataset.failure?'':el.dataset.failure}));
  $('#retry-filter').onclick=()=>dispatch({type:'SET_FILTER',key:'hasRetry',value:state.filters.hasRetry==='yes'?'':'yes'});
  $$('[data-filter]').forEach(input => input.addEventListener('change', () => dispatch({ type: 'SET_FILTER', key: input.dataset.filter, value: input.value })));
  bind('[data-run]', el => dispatch({ type: 'SELECT_RUN', id: el.dataset.run }));
  $$('[data-compare]').forEach(el => el.addEventListener('change', () => {
    state = transition(state, { type: 'TOGGLE_COMPARE', id: el.dataset.compare });
    $$('[data-compare]').forEach(box => { box.checked = state.compareIds.includes(box.dataset.compare); });
    $('#compare-count').textContent = `${state.compareIds.length} / 2`;
    $('#compare-open').textContent = `Compare selected (${state.compareIds.length}/2)`;
    $('#compare-open').disabled = state.compareIds.length !== 2;
  }));
  $('#compare-open').onclick = () => dispatch({ type: 'NAVIGATE', view: 'compare' });
  $('#prev-page').onclick = () => dispatch({ type: 'PAGE', direction: 'previous' });
  $('#next-page').onclick = () => dispatch({ type: 'PAGE', direction: 'next' });
  if (result) bindRunDetail();
}
function runDetailHTML({ run, spans, annotations }) {
  const start = run.startedAt ? Date.parse(run.startedAt) : NaN;
  const observed = spans.filter(s=>s.startedAt).map(s=>Date.parse(s.startedAt)+(s.durationMs ?? 0));
  const window = run.kind === 'session' && observed.length ? Math.max(...observed)-start : run.durationMs;
  const duration = Number.isFinite(window) && window > 0 ? window : null;
  const slow = new Set(spans.filter(s=>s.durationMs>0).sort((a,b)=>b.durationMs-a.durationMs).slice(0,3).map(s=>s.id));
  return `<div class="detail"><div class="eyebrow">RUN INSPECTOR</div><h2 class="detail-title">${esc(run.title || run.id)}</h2><div class="meta"><span>${esc(run.provider || 'Provider unknown')} / ${esc(run.model || 'Model unknown')}</span><span>${esc(run.status)}</span><span>${ms(run.durationMs)}</span></div><p class="meta">${esc(run.source)} · ${esc(date(run.startedAt))}</p></div><div class="panel-heading"><h3>Span waterfall</h3><span class="meta">${plural(spans.length, 'recorded step', 'recorded steps')}</span></div>${run.kind==='session' ? '<p class="timing-explainer muted">Bars show elapsed time from recorded call to result, not tool execution time. A dot marks a time with no recorded duration.</p>' : '<p class="timing-explainer muted">Saved field results have no step timing. The run total is shown above.</p>'}${spans.map(span => {
    const selected = String(span.id) === String(state.selectedSpan);
    const spanStart = span.startedAt ? Date.parse(span.startedAt) : NaN;
    const known = Number.isFinite(start) && Number.isFinite(spanStart) && duration !== null;
    const offset = known ? Math.max(0, Math.min(99.7, (spanStart - start) / duration * 100)) : 0;
    const width = known ? Math.max(0, Math.min(100 - offset, (span.durationMs ?? 0) / duration * 100)) : 0;
    return `<article class="span ${selected ? 'selected' : ''}" data-testid="span-row" data-span-id="${esc(span.id)}"><div class="span-head"><button data-span="${esc(span.id)}" aria-expanded="${selected}"><span class="muted">${esc(span.ordinal)} / </span>${esc(span.label || span.kind || 'Recorded step')}</button><span class="meta">${ms(span.durationMs)}</span></div><div class="meta">${esc(span.kind)} · ${esc(span.status || 'Status unavailable')}${slow.has(span.id) ? ' · slow call' : ''}</div>${known ? `<div class="waterfall" aria-label="Offset ${esc(ms(spanStart - start))}, duration ${esc(ms(span.durationMs))}"><i style="margin-left:${offset}%;width:${width}%"></i></div>` : '<div class="meta">Position unavailable · no timing inferred</div>'}${selected ? `<pre class="span-text" data-span-text="${esc(span.id)}">${esc(span.text || '')}</pre><div class="span-actions"><button class="primary" data-span-note="${esc(span.id)}">Add note / highlight</button></div><div>${annotationHTML(annotations.filter(a => String(a.targetId) === String(span.id)))}</div>` : ''}</article>`;
  }).join('') || empty('No recorded spans. No steps or timings inferred.')}`;
}
function bindRunDetail() {
  bind('[data-span]', el => {
    state = transition(state, { type: 'SELECT_SPAN', id: el.dataset.span });
    $('#run-detail').innerHTML = runDetailHTML({ run: currentRun, spans: currentSpans, annotations: currentAnnotations });
    bindRunDetail();syncStudio();
  }, $('#run-detail'));
  $$('[data-span-text]').forEach(root => highlight(root, currentAnnotations.filter(a => String(a.targetId) === root.dataset.spanText)));
  $$('[data-span-note]').forEach(el => { el.onpointerdown = e => e.preventDefault(); });
  bind('[data-span-note]', el => {
    const root = $$('[data-span-text]').find(p => p.dataset.spanText === el.dataset.spanNote);
    const selected = selectionAnchor(root, window.getSelection());
    const fallback=document.createRange();fallback.selectNodeContents(root);
    const anchor=selected ?? quoteRange(root,fallback);
    openNote('span',el.dataset.spanNote,anchor?.quote,anchor?.anchor,`run:${currentRun.id}/span:${el.dataset.spanNote}`);
  });
  for(const el of $$('[data-span-note]')) {
    const root=$$('[data-span-text]').find(target=>target.dataset.spanText===el.dataset.spanNote);
    const span=currentSpans.find(item=>item.id===el.dataset.spanNote);
    if(root) addPinButton(el,root,()=>({type:'span',id:span.id,runId:currentRun.id,title:span.label ?? currentRun.title}));
  }
  bindNoteJumps($('#run-detail'));
  const selected = $$('.span').find(el => el.dataset.spanId === String(state.selectedSpan));
  selected?.scrollIntoView({ block: 'nearest' });
}

function compareEvidence(text) {
  const raw=String(text ?? '');
  const marker=/(?:^|\n)Evidence excerpt: /u.exec(raw);
  if (!marker) return esc(raw);
  const offset=marker.index+marker[0].length;
  return `${esc(raw.slice(0,offset))}<mark class="compare-quote" title="Saved evidence excerpt, not independently verified">${esc(raw.slice(offset))}</mark>`;
}
async function renderCompare(token) {
  if (state.compareIds.length !== 2) { workspace.innerHTML = `<section class="panel">${empty('Select two sessions or two runs on the same document in Runs. Comparison shows recorded differences, not proof of root cause.')}<div class="detail"><button id="choose-runs" class="primary">Choose runs</button></div></section>`; $('#choose-runs').onclick = () => dispatch({ type: 'NAVIGATE', view: 'runs' }); return; }
  const [a, b] = state.compareIds;
  // Inspect groups before requesting the comparison so different documents cannot be conflated.
  const [left, right] = await Promise.all([api('run', { id: a }), api('run', { id: b })]);
  if (token !== generation) return;
  if ((left.run.kind === 'extraction' || right.run.kind === 'extraction') && (left.run.kind !== right.run.kind || !left.run.groupKey || left.run.groupKey !== right.run.groupKey)) {
    workspace.innerHTML = `<section class="panel">${empty('These runs do not have a matching document key. Choose two runs on the same document; unknown groups cannot be compared.')}<div class="detail"><button id="choose-runs">Choose other runs</button></div></section>`;
    $('#choose-runs').onclick = () => dispatch({ type: 'NAVIGATE', view: 'runs' }); return;
  }
  const comparison = await api('compare', { a, b });
  if (token !== generation) return;
  const hasDifference = comparison.firstDifference !== null && comparison.firstDifference !== undefined;
  workspace.innerHTML = `<div class="compare-intro"><div><h2>Recorded steps, side by side</h2><p class="muted">Aligned evidence, not a causal explanation. Missing steps and timings are not inferred.</p></div><button id="first-diff" class="primary" ${!hasDifference ? 'disabled' : ''}>${hasDifference ? `First difference · step ${comparison.firstDifference + 1}` : 'No recorded difference'}</button></div><section class="panel"><div class="compare-header">${[comparison.left, comparison.right].map(run => `<div><h3>${esc(run.title || run.id)}</h3><div class="meta">${esc(run.model)} · ${ms(run.durationMs)} · ${esc(run.status)}</div><div class="meta">${esc(run.id)}</div></div>`).join('')}</div>${comparison.rows.map((row, index) => `<div class="compare-row ${row.different ? 'different' : ''}" id="difference-${index}" tabindex="-1">${[row.left, row.right].map(span => `<div class="compare-cell">${span ? `<span class="badge">${index + 1} · ${esc(span.kind)}</span><h3>${esc(span.label)}</h3><div class="meta">${ms(span.durationMs)} · ${esc(span.status)}</div><pre>${compareEvidence(span.text)}</pre><button data-open-run="${esc(span.runId)}" data-open-span="${esc(span.id)}">Inspect / annotate</button>` : '<p class="muted">No recorded step on this side</p>'}</div>`).join('')}</div>`).join('') || empty('No recorded spans to compare.')}</section>`;
  const firstRow=hasDifference ? $(`#difference-${comparison.firstDifference}`) : null;
  $('#first-diff').onclick=()=>{firstRow?.scrollIntoView({block:'center'});firstRow?.focus({preventScroll:true});};
  if (comparison.firstDifference>0) firstRow?.scrollIntoView({block:'nearest'});
  bind('[data-open-run]', el => dispatch({ type: 'SELECT_RUN', id: el.dataset.openRun, spanId: el.dataset.openSpan }));
}
async function renderNotes(token) {
  const result = await api('annotations');
  if (token !== generation) return;
  workspace.innerHTML = `<div class="summary"><p class="muted">${plural(result.items.length, 'local note', 'local notes')} · open a note’s source to return to its evidence.</p><span class="badge">Review before sharing</span></div><section class="panel"><div class="detail">${annotationHTML(result.items)}</div></section>`;
  bindNoteJumps();
}
async function renderSearch(token) {
  workspace.innerHTML = `<form class="search-form" id="search-form"><input id="search-query" type="search" aria-label="Search archive" placeholder="Search briefings and recorded steps…" value="${esc(state.query)}"><button class="primary" type="submit">Search</button></form><p class="muted">Full-text search across the local archive. Results open in context.</p><section class="panel" id="search-results">${empty(state.query ? 'Searching…' : 'Enter a word or phrase to search.')}</section>`;
  $('#search-form').onsubmit = event => { event.preventDefault(); dispatch({ type: 'SET_QUERY', query: $('#search-query').value }); };
  $('#search-query').focus();
  if (!state.query.trim()) return;
  const result = await api('search', { q: state.query });
  if (token !== generation) return;
  $('#search-results').innerHTML = result.items.map((hit, i) => `<button class="list-row search-result" data-search-hit="${i}"><span class="badge">${hit.type === 'doc' ? 'Briefing' : 'Span'}</span><strong>${esc(hit.title)}</strong><p>${esc(hit.snippet)}</p></button>`).join('') || empty('No matches. Try a shorter word or a different phrase.');
  bind('[data-search-hit]', el => {
    const hit = result.items[Number(el.dataset.searchHit)]; searchParent = hit;
    dispatch(hit.type === 'doc' ? { type: 'SELECT_DOC', id: hit.id } : { type: 'SELECT_RUN', id: hit.parentId, spanId: hit.id });
  });
}

$$('[data-view]').forEach(button => button.onclick = () => dispatch({ type: 'NAVIGATE', view: button.dataset.view }));
$('.brand').onclick = event => { event.preventDefault(); dispatch({ type: 'NAVIGATE', view: 'docs' }); };
$('#theme').onclick = () => {
  state = transition(state, { type: 'SET_THEME', theme: state.theme === 'dark' ? 'light' : 'dark' });
  document.documentElement.dataset.theme = state.theme;
  syncThemeLabel();
  try { localStorage.setItem('tracebench.theme', state.theme); } catch { /* Reader still works without storage. */ }
  const place=locationSnapshot();
  render().then(()=>restoreLocation(place));
};
syncThemeLabel();
$('#reader-back').onclick=()=>dispatch({type:'BACK'});
$('#studio-toggle').onclick=()=>setWriting(writing.hidden);
desktop.addEventListener('change',syncStudio);
writing.ondragover=e=>{if(e.dataTransfer?.types.includes('application/x-tracebench-quote')) e.preventDefault();};
writing.ondrop=e=>{
  const packed=e.dataTransfer?.getData('application/x-tracebench-quote');
  if(!packed) return;
  e.preventDefault();
  try {const ref=JSON.parse(packed);if(['doc','span'].includes(ref?.type) && typeof ref.quote==='string') savePinnedRef(ref);}catch{}
};
const handoffDialog=$('#handoff-dialog');
const handoffContent=$('#handoff-content');
let handoffWatermark=null, handoffLoad=0;
async function loadHandoff() {
  const request=++handoffLoad;
  handoffWatermark=null;
  $('#agent-brief-copy').disabled=true;
  const format=$('#handoff-format').value;
  const response=await fetch(`/api/handoff?sinceLast=1&format=${format}`);
  if (!response.ok) throw new Error('Could not load the local agent brief');
  const text=format==='json' ? JSON.stringify(await response.json(),null,2) : await response.text();
  if (request!==handoffLoad) return;
  const watermark=Number(response.headers.get('X-Tracebench-Watermark'));
  handoffWatermark=Number.isSafeInteger(watermark)?watermark:null;
  const since=response.headers.get('X-Tracebench-Since');
  $('#handoff-range').textContent=since==='none' ? `First handoff · through checkpoint ${watermark}` : Number(since)===watermark ? 'Nothing new since the last handoff' : `New since checkpoint ${since} · through ${watermark}`;
  handoffContent.value=text;
  $('#agent-brief-copy').disabled=false;
}
$('#agent-brief').onclick=async()=>{
  $('#handoff-message').textContent='';
  $('#handoff-range').textContent='';
  handoffContent.value='';
  handoffDialog.showModal();
  try { await loadHandoff(); } catch(e) {$('#handoff-message').textContent=e.message;}
};
$('#handoff-format').onchange=()=>loadHandoff().catch(e=>{$('#handoff-message').textContent=e.message;});
$('#agent-brief-close').onclick=()=>handoffDialog.close();
$('#agent-brief-copy').onclick=async()=>{
  const watermark=handoffWatermark;
  const text=handoffContent.value;
  if (!text || watermark===null) return;
  try {await navigator.clipboard.writeText(text);}
  catch {handoffContent.focus();handoffContent.select();$('#handoff-message').textContent='Text selected for manual copy. The handoff checkpoint is unchanged.';return;}
  try {
    await api('handoff/checkpoint',null,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({watermark})});
    $('#handoff-message').textContent='Copied locally. The next handoff starts here.';
  } catch {$('#handoff-message').textContent='Copied locally. The handoff checkpoint could not be saved.';}
};
$('#cancel-note').onclick = () => $('#note-dialog').close();
$('#note-form').onsubmit = async event => {
  event.preventDefault();
  if (!pendingNote) return;
  const note = $('#note-text').value.trim();
  const tag = $('#note-tag').value.trim();
  const kind=$('#note-kind').value;
  const place=locationSnapshot();
  if (!note && !pendingNote.quote && !tag && kind==='note') { $('#note-text').setCustomValidity('Add a note, a tag, or select a passage.'); $('#note-text').reportValidity(); return; }
  $('#note-text').setCustomValidity('');
  const save = $('#note-form button[type="submit"]'); save.disabled = true;
  try {
    await api('annotations', null, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...pendingNote, kind, tag, note }) });
    $('#note-dialog').close(); pendingNote = null;
    await render(); restoreLocation(place); notice('Note saved locally.');
  } catch (error) { notice(error.message); } finally { save.disabled = false; }
};
$('#note-text').addEventListener('input', () => $('#note-text').setCustomValidity(''));
function keyboard(event) {
  if (event.defaultPrevented || event.isComposing || $('dialog[open]')) return;
  if ((event.key==='Escape' || (event.altKey && event.key==='ArrowLeft')) && state.history.length) {event.preventDefault();dispatch({type:'BACK'});return;}
  const chord=event.metaKey || event.ctrlKey;
  if (chord && event.key.toLowerCase()==='k') {event.preventDefault();dispatch({type:'NAVIGATE',view:'search'});return;}
  if (event.target?.closest('input,textarea,select,[contenteditable]') || chord) return;
  if (event.key==='/') {event.preventDefault();dispatch({type:'NAVIGATE',view:'search'});return;}
  if (event.key===']' && !$('#studio-toggle').hidden) {event.preventDefault();setWriting(writing.hidden);return;}
  if (!event.altKey && event.key.toLowerCase()==='r') {event.preventDefault();setRamble(!rambleMode);return;}
  if (state.view==='docs') {
    const reader=$('#reader'), key=event.key.toLowerCase();
    if (event.altKey && ['ArrowLeft','ArrowRight'].includes(event.key)) {event.preventDefault();$(event.key==='ArrowLeft'?'#prev-doc':'#next-doc')?.click();return;}
    if (event.altKey) return;
    if (key==='m') {event.preventDefault();markSeen();}
    if (['s','d'].includes(key) && reader) {event.preventDefault();setReadingDensity(state.density==='full'?'scan':'full');}
    if (key==='a' && reader) {event.preventDefault();noteFromReader();}
    if (['j','k'].includes(key)) {
      event.preventDefault();
      if (reader?.contains(document.activeElement)) moveBlock(reader,key==='j'?1:-1);
      else $(key==='j'?'#next-doc':'#prev-doc')?.click();
    }
  } else if (state.view==='compare' && event.key.toLowerCase()==='d') {
    const jump=$('#first-diff');if(jump && !jump.disabled){event.preventDefault();jump.click();}
  } else if (state.view==='runs' && event.key.toLowerCase()==='a') {
    const note=$('[data-span-note]');if(note){event.preventDefault();note.click();}
  }
}
document.addEventListener('keydown', keyboard);
const topbar = $('.topbar');
const syncScrollRule = () => {
  if (topbar) topbar.dataset.scrolled = window.scrollY > 2 ? 'true' : 'false';
};
window.addEventListener('scroll', syncScrollRule, { passive: true });
syncScrollRule();
const searchShortcut = $('#search-shortcut');
if (searchShortcut) searchShortcut.textContent = shortcutLabel('K');
api('health').then(health => {
  if (health.receipt?.kind==='synthetic-demo') $('.offline').lastChild.textContent=' Synthetic demo · no inference';
  $('#health').textContent = `${plural(health.counts.runs, 'run', 'runs')} · ${plural(health.counts.spans, 'span', 'spans')} · ${plural(health.counts.docs, 'briefing', 'briefings')} · ${plural(health.counts.annotations, 'note', 'notes')}`;
  $('#health').title = (health.sources || []).map(s => `${s.source}: ${s.n}`).join('\n');
}).catch(() => { $('#health').textContent = 'Local archive unavailable'; });
render();
