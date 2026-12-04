import test from 'node:test';
import assert from 'node:assert/strict';
import {recoveryReader,selectRecoveryRecords,subjectRecovery} from '../lib/subject-recovery.js';
import {runtimeEvidence} from '../lib/runtime-identity.js';

test('active readers exclude immutable old state and allow explicit later revisions',()=>{
 const calls=[];
 const db={from:table=>({select:()=>({gt:(...args)=>{calls.push([table,'gt',...args]);return 'filtered';},or:value=>{calls.push([table,'or',value]);return 'revised';}})})};
 const reader=recoveryReader(db,{watermarks:{state_vectors:'12',core_nodes:'3'},activated_at:'2026-12-04T10:00:00Z'});
 assert.equal(reader.from('state_vectors').select('*'),'filtered');
 assert.equal(reader.from('core_nodes').select('*'),'revised');
 assert.deepEqual(calls[0],['state_vectors','gt','id','12']);
 assert.match(calls[1][2],/updated_at.gt.2026/);
 assert.equal(recoveryReader(db,null),db);
});

test('recovery selection uses event relevance and stays bounded',()=>{
 const rows=Array.from({length:36},(_,i)=>({id:i,record:{reference:{title:i<7?'memory provenance':'other'}}}));
 assert.equal(selectRecoveryRecords(rows,'memory provenance').length,5);
 assert.equal(selectRecoveryRecords(rows,'unmatched').length,0);
});

test('restoration seed is labelled, carries actual evidence IDs, and yields to a completed prior',()=>{
 const restoration={id:'restore',seed:{state_summary:'source state'},evidence:[{id:'archive:42',kind:'restored_source',data:{before:'a',after:'b'}}]};
 const first=runtimeEvidence({input:'hi',restoration});
 assert.equal(first.selected.find(x=>x.id==='restoration:restore').kind,'imported_state_not_a_delivered_exchange');
 assert.ok(first.selected.some(x=>x.id==='archive:42'));
 const next=runtimeEvidence({input:'next',restoration,previous:{id:'9',runtime:{state:{},exchange:{output:'new'}}}});
 assert.equal(next.selected.some(x=>x.id==='restoration:restore'),false);
 assert.ok(next.selected.some(x=>x.id==='exchange:9'));
});

test('archive access is denied before any database read when private context is unavailable',async()=>{
 const recovery=subjectRecovery({rpc(){throw new Error('unexpected read');}});
 assert.equal((await recovery.search('Nevan','love',false)).status,'scope-excluded');
 assert.equal((await recovery.context('Nevan','love',false)).prompt,'');
});
