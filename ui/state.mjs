export const initialState = {
  view: 'docs', theme: 'light', selectedDoc: null, selectedRun: null,
  selectedSpan: null, queueId: null, queueFilter: 'all', density: 'full', history: [],
  compareIds: [], query: '', offset: 0, limit: 40,
  filters: { model: '', provider: '', status: '', date: '', minMs: '', maxMs: '', kind: '', hasRetry: '', failureCode: '' }
};

/** Pure UI transition. Network responses and DOM selections remain outside state. */
export function transition(state = initialState, event = {}) {
  switch (event.type) {
    case 'NAVIGATE': return ['docs', 'runs', 'compare', 'notes', 'search', 'board'].includes(event.view) ? { ...state, view: event.view } : state;
    case 'SET_THEME': return ['dark', 'light'].includes(event.theme) ? { ...state, theme: event.theme } : state;
    case 'SELECT_DOC': return { ...state, view: 'docs', selectedDoc: event.id, queueId: event.queueId ?? null };
    case 'QUEUE_FILTER': return ['all','unread','read','pinned','changed','decisions'].includes(event.filter) ? {...state,queueFilter:event.filter} : state;
    case 'DENSITY': return ['scan','full'].includes(event.density) ? {...state,density:event.density} : state;
    case 'PUSH_LOCATION': return {...state,history:[...state.history,event.location].slice(-40)};
    case 'BACK': {
      if (!state.history.length) return state;
      return {...state,...state.history.at(-1).state,history:state.history.slice(0,-1)};
    }
    case 'SELECT_RUN': return { ...state, view: 'runs', selectedRun: event.id, selectedSpan: event.spanId ?? null };
    case 'SELECT_SPAN': return { ...state, selectedSpan: event.id };
    case 'SET_QUERY': return { ...state, query: String(event.query ?? ''), view: 'search' };
    case 'SET_FILTER': return Object.hasOwn(state.filters, event.key) ? { ...state, offset: 0, filters: { ...state.filters, [event.key]: String(event.value ?? '') } } : state;
    case 'PAGE': return { ...state, offset: Math.max(0, state.offset + (event.direction === 'next' ? state.limit : -state.limit)) };
    case 'TOGGLE_COMPARE': {
      const ids = state.compareIds.includes(event.id) ? state.compareIds.filter(id => id !== event.id) : [...state.compareIds, event.id].slice(-2);
      return { ...state, compareIds: ids };
    }
    default: return state;
  }
}
