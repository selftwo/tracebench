import assert from 'node:assert/strict';
import { test } from 'node:test';
import { initialState, transition } from '../ui/state.mjs';

test('transition resets only affected state and never mutates input',()=>{
  const input=Object.freeze({...initialState,offset:80,filters:Object.freeze({...initialState.filters})});
  const next=transition(input,{type:'SET_FILTER',key:'status',value:'error'});
  assert.equal(next.offset,0);
  assert.equal(next.filters.status,'error');
  assert.equal(input.offset,80);
  assert.equal(input.filters.status,'');
  assert.equal(transition(input,{type:'SET_FILTER',key:'unknown',value:'x'}),input);
});

test('comparison selection is limited to the latest two and can toggle off',()=>{
  const a=['a','b','c'].reduce((s,id)=>transition(s,{type:'TOGGLE_COMPARE',id}),initialState);
  assert.deepEqual(a.compareIds,['b','c']);
  assert.deepEqual(transition(a,{type:'TOGGLE_COMPARE',id:'b'}).compareIds,['c']);
  assert.deepEqual(initialState.compareIds,[]);
});
